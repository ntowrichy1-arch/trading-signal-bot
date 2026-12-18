const YAHOO = "https://query1.finance.yahoo.com/v8/finance/chart";

const TIMEFRAMES = {
  "5M":  { interval: "5m", range: "5d" },
  "15M": { interval: "15m", range: "10d" },
  "30M": { interval: "30m", range: "10d" },
  "1H":  { interval: "1h", range: "1mo" },
  "2H":  { interval: "1h", range: "1mo" },
  "4H":  { interval: "1h", range: "3mo" },
  "1D":  { interval: "1d", range: "1y" }
};

const VALID_TIMEFRAMES = new Set(Object.keys(TIMEFRAMES));

const CRYPTO = new Set([
  "BTC", "ETH", "SOL", "XRP", "DOGE",
  "ADA", "BNB", "LTC", "BCH", "AVAX",
  "LINK", "DOT", "TRX", "MATIC", "SHIB"
]);

function normalizeSymbol(symbol) {
  return String(symbol || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

function toYahooSymbol(symbol) {
  const s = normalizeSymbol(symbol);

  if (s.endsWith("USD")) {
    const base = s.slice(0, -3);

    if (CRYPTO.has(base)) {
      return `${base}-USD`;
    }

    if (base.length === 3) {
      return `${s}=X`;
    }
  }

  if (s.length === 6) {
    return `${s}=X`;
  }

  return s;
}

function formatPrice(price) {
  if (!Number.isFinite(Number(price))) {
    return "N/A";
  }

  return Number(price)
    .toFixed(6)
    .replace(/0+$/, "")
    .replace(/\.$/, "");
}

function resampleCandles(candles, hours) {
  const seconds = hours * 60 * 60;
  const buckets = new Map();

  for (const candle of candles) {
    const bucket = Math.floor(candle.time / seconds) * seconds;

    if (!buckets.has(bucket)) {
      buckets.set(bucket, {
        time: bucket,
        open: candle.open,
        high: candle.high,
        low: candle.low,
        close: candle.close,
        volume: candle.volume || 0
      });
    } else {
      const c = buckets.get(bucket);

      c.high = Math.max(c.high, candle.high);
      c.low = Math.min(c.low, candle.low);
      c.close = candle.close;
      c.volume += candle.volume || 0;
    }
  }

  return [...buckets.values()].sort((a, b) => a.time - b.time);
}

async function getCandles(symbol, timeframe) {
  const config = TIMEFRAMES[timeframe];

  if (!config) {
    throw new Error(`Unsupported timeframe: ${timeframe}`);
  }

  const yahooSymbol = toYahooSymbol(symbol);

  const url =
    `${YAHOO}/${encodeURIComponent(yahooSymbol)}` +
    `?interval=${config.interval}` +
    `&range=${config.range}` +
    `&includePrePost=false` +
    `&events=div%2Csplits`;

  let response = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0",
      "Accept": "application/json,text/plain,*/*"
    }
  });

  if (response.status === 429) {
    await new Promise(resolve => setTimeout(resolve, 1500));

    response = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0",
        "Accept": "application/json,text/plain,*/*"
      }
    });
  }

  if (!response.ok) {
    throw new Error(`Yahoo HTTP ${response.status} for ${yahooSymbol}`);
  }

  const data = await response.json();

  const result = data?.chart?.result?.[0];

  if (!result) {
    throw new Error(`No Yahoo data for ${yahooSymbol}`);
  }

  const timestamps = result.timestamp || [];
  const quote = result.indicators?.quote?.[0] || {};

  const candles = [];

  for (let i = 0; i < timestamps.length; i++) {
    const open = quote.open?.[i];
    const high = quote.high?.[i];
    const low = quote.low?.[i];
    const close = quote.close?.[i];

    if (
      open == null ||
      high == null ||
      low == null ||
      close == null
    ) {
      continue;
    }

    candles.push({
      time: timestamps[i],
      open,
      high,
      low,
      close,
      volume: quote.volume?.[i] ?? 0
    });
  }

  if (timeframe === "2H" || timeframe === "4H") {
    return resampleCandles(
      candles,
      timeframe === "2H" ? 2 : 4
    );
  }

  const intervalSeconds = {
    "5M": 300,
    "15M": 900,
    "30M": 1800,
    "1H": 3600,
    "1D": 86400
  }[timeframe];

  if (intervalSeconds && candles.length) {
    const now = Math.floor(Date.now() / 1000);
    const last = candles[candles.length - 1];

    if (now - last.time < intervalSeconds) {
      candles.pop();
    }
  }

  return candles;
}

function emaSeries(values, period) {
  const result = new Array(values.length).fill(null);
  const alpha = 2 / (period + 1);

  let seed = [];
  let ema = null;

  for (let i = 0; i < values.length; i++) {
    const value = Number(values[i]);

    if (!Number.isFinite(value)) {
      continue;
    }

    if (ema === null) {
      seed.push(value);

      if (seed.length === period) {
        ema = seed.reduce((a, b) => a + b, 0) / period;
        result[i] = ema;
      }
    } else {
      ema = alpha * value + (1 - alpha) * ema;
      result[i] = ema;
    }
  }

  return result;
}

/*
  SMIO 23 / 6 / 6

  Long Length  = 23
  Short Length = 6
  Signal       = 6

  BUY  = SMIO crosses UP through zero
  SELL = SMIO crosses DOWN through zero
*/
function calculateSignal(candles, symbol, timeframe) {
  if (!Array.isArray(candles) || candles.length < 60) {
    return {
      symbol,
      timeframe,
      signal: "NO SIGNAL",
      price: candles?.at(-1)?.close ?? null,
      smio: null,
      previousSmio: null,
      candleTime: candles?.at(-1)?.time ?? null,
      message: "Not enough candles for SMIO 23/6/6."
    };
  }

  const closes = candles.map(c => Number(c.close));

  const longLength = 23;
  const shortLength = 6;
  const signalLength = 6;

  const change = new Array(closes.length).fill(null);
  const absChange = new Array(closes.length).fill(null);

  for (let i = 1; i < closes.length; i++) {
    change[i] = closes[i] - closes[i - 1];
    absChange[i] = Math.abs(change[i]);
  }

  const shortChange = emaSeries(change, shortLength);
  const shortAbsChange = emaSeries(absChange, shortLength);

  const doubleChange = emaSeries(shortChange, longLength);
  const doubleAbsChange = emaSeries(shortAbsChange, longLength);

  const smi = new Array(closes.length).fill(null);

  for (let i = 0; i < closes.length; i++) {
    if (
      doubleChange[i] !== null &&
      doubleAbsChange[i] !== null &&
      Math.abs(doubleAbsChange[i]) > 1e-15
    ) {
      smi[i] =
        100 *
        doubleChange[i] /
        doubleAbsChange[i];
    }
  }

  const signalLine = emaSeries(smi, signalLength);

  const smio = new Array(closes.length).fill(null);

  for (let i = 0; i < closes.length; i++) {
    if (
      smi[i] !== null &&
      signalLine[i] !== null
    ) {
      smio[i] =
        smi[i] -
        signalLine[i];
    }
  }

  const currentSMIO = smio.at(-1);
  const previousSMIO = smio.at(-2);
  const price = closes.at(-1);
  const candleTime = candles.at(-1)?.time ?? null;

  if (
    !Number.isFinite(currentSMIO) ||
    !Number.isFinite(previousSMIO)
  ) {
    return {
      symbol,
      timeframe,
      signal: "NO SIGNAL",
      price,
      smio: currentSMIO,
      previousSmio: previousSMIO,
      candleTime,
      message: "SMIO is not ready."
    };
  }

  let signal = "NO SIGNAL";

  if (
    previousSMIO <= 0 &&
    currentSMIO > 0
  ) {
    signal = "BUY";
  } else if (
    previousSMIO >= 0 &&
    currentSMIO < 0
  ) {
    signal = "SELL";
  }

  return {
    symbol,
    timeframe,
    signal,
    price,
    smio: currentSMIO,
    previousSmio: previousSMIO,
    candleTime,
    message:
      signal === "BUY"
        ? "SMIO 23/6/6 crossed UP through zero."
        : signal === "SELL"
          ? "SMIO 23/6/6 crossed DOWN through zero."
          : "No SMIO zero-line crossover."
  };
}

function alertText(result) {
  if (result.signal === "BUY") {
    return [
      "🟢 BUY SIGNAL",
      "",
      `Asset: ${result.symbol}`,
      `Timeframe: ${result.timeframe}`,
      `Price: ${formatPrice(result.price)}`,
      `SMIO 23/6/6: ${Number(result.smio).toFixed(4)}`,
      "",
      "SMIO crossed UP through zero.",
      "",
      "Entry: current price",
      "No stop loss / take profit."
    ].join("\n");
  }

  return [
    "🔴 SELL SIGNAL",
    "",
    `Asset: ${result.symbol}`,
    `Timeframe: ${result.timeframe}`,
    `Price: ${formatPrice(result.price)}`,
    `SMIO 23/6/6: ${Number(result.smio).toFixed(4)}`,
    "",
    "SMIO crossed DOWN through zero.",
    "",
    "Entry: current price",
    "No stop loss / take profit."
  ].join("\n");
}

async function sendTelegram(env, chatId, text) {
  const token = env.TELEGRAM_BOT_TOKEN;

  if (!token) {
    throw new Error("TELEGRAM_BOT_TOKEN is not configured");
  }

  const response = await fetch(
    `https://api.telegram.org/bot${token}/sendMessage`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        chat_id: chatId,
        text
      })
    }
  );

  if (!response.ok) {
    throw new Error(
      `Telegram HTTP ${response.status}`
    );
  }
}

async function ensureDatabase(env) {
  const info = await env.DB.prepare(
    "PRAGMA table_info(watches)"
  ).all();

  const columns = (info.results || []).map(row => row.name);

  if (columns.length && columns.includes("mode")) {
    await env.DB.prepare(
      "DROP TABLE IF EXISTS watches"
    ).run();
  }

  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS watches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_id TEXT NOT NULL,
      symbol TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      last_alert_candle INTEGER,
      last_signal TEXT,
      created_at INTEGER NOT NULL,
      UNIQUE(chat_id, symbol, timeframe)
    )
  `).run();
}
async function scanWatches(env) {
  const result = await env.DB.prepare(
    `SELECT
       id,
       chat_id,
       symbol,
       timeframe,
       last_alert_candle,
       last_signal
     FROM watches
     ORDER BY id`
  ).all();

  for (const watch of result.results || []) {
    try {
      const candles = await getCandles(
        watch.symbol,
        watch.timeframe
      );

      const signal = calculateSignal(
        candles,
        watch.symbol,
        watch.timeframe
      );

      if (
        signal.signal !== "BUY" &&
        signal.signal !== "SELL"
      ) {
        continue;
      }

      if (
        watch.last_alert_candle ===
          signal.candleTime &&
        watch.last_signal ===
          signal.signal
      ) {
        continue;
      }

      await sendTelegram(
        env,
        watch.chat_id,
        alertText(signal)
      );

      await env.DB.prepare(`
        UPDATE watches
        SET
          last_alert_candle = ?,
          last_signal = ?
        WHERE id = ?
      `).bind(
        signal.candleTime,
        signal.signal,
        watch.id
      ).run();

    } catch (error) {
      console.error(
        `Watch error ${watch.symbol} ${watch.timeframe}: ${error.message}`
      );
    }
  }
}

async function handleTelegram(update, env) {
  const message = update?.message;

  if (!message?.chat?.id) {
    return;
  }

  const chatId = message.chat.id;
  const text = String(message.text || "").trim();

  if (!text) {
    return;
  }

  const parts = text.split(/\s+/);
  const command =
    (parts[0] || "")
      .toLowerCase()
      .split("@")[0];

  await ensureDatabase(env);

  if (
    command === "/start" ||
    command === "/help"
  ) {
    await sendTelegram(
      env,
      chatId,
      [
        "📊 SMIO ZERO-CROSS SIGNAL BOT",
        "",
        "Strategy:",
        "• SMIO 23 / 6 / 6",
        "• BUY = SMIO crosses UP through zero",
        "• SELL = SMIO crosses DOWN through zero",
        "• Completed candles only",
        "",
        "No EMA",
        "No RSI",
        "No Envelopes",
        "No AO",
        "No candle patterns",
        "No stop loss",
        "No take profit",
        "",
        "Commands:",
        "/watch EURUSD 15M",
        "/watchlist",
        "/stop EURUSD 15M",
        "/stop",
        "/signal EURUSD 15M"
      ].join("\n")
    );

    return;
  }

  if (command === "/watch") {
    const symbol = normalizeSymbol(parts[1]);
    const timeframe =
      String(parts[2] || "").toUpperCase();

    if (
      !symbol ||
      !VALID_TIMEFRAMES.has(timeframe)
    ) {
      await sendTelegram(
        env,
        chatId,
        "Usage: /watch EURUSD 15M\n\nTimeframes: 5M 15M 30M 1H 2H 4H 1D"
      );

      return;
    }

    await env.DB.prepare(`
      INSERT OR IGNORE INTO watches
        (
          chat_id,
          symbol,
          timeframe,
          last_alert_candle,
          last_signal,
          created_at
        )
      VALUES (?, ?, ?, NULL, NULL, ?)
    `).bind(
      String(chatId),
      symbol,
      timeframe,
      Math.floor(Date.now() / 1000)
    ).run();

    await sendTelegram(
      env,
      chatId,
      [
        "👁️ MONITORING STARTED",
        "",
        `Asset: ${symbol}`,
        `Timeframe: ${timeframe}`,
        "",
        "Strategy:",
        "SMIO 23 / 6 / 6",
        "",
        "BUY = SMIO crosses UP through zero",
        "SELL = SMIO crosses DOWN through zero",
        "",
        "Completed candles only.",
        "Only BUY/SELL alerts will be sent."
      ].join("\n")
    );

    return;
  }

  if (command === "/watchlist") {
    const result = await env.DB.prepare(`
      SELECT symbol, timeframe
      FROM watches
      WHERE chat_id = ?
      ORDER BY symbol, timeframe
    `).bind(String(chatId)).all();

    if (!result.results?.length) {
      await sendTelegram(
        env,
        chatId,
        "No active watches."
      );

      return;
    }

    const lines = [
      "👁️ ACTIVE WATCHES",
      ""
    ];

    result.results.forEach((watch, index) => {
      lines.push(
        `${index + 1}. ${watch.symbol} — ${watch.timeframe}`
      );
    });

    await sendTelegram(
      env,
      chatId,
      lines.join("\n")
    );

    return;
  }

  if (command === "/stop") {
    const symbol = normalizeSymbol(parts[1]);
    const timeframe =
      String(parts[2] || "").toUpperCase();

    if (symbol && timeframe) {
      await env.DB.prepare(`
        DELETE FROM watches
        WHERE chat_id = ?
          AND symbol = ?
          AND timeframe = ?
      `).bind(
        String(chatId),
        symbol,
        timeframe
      ).run();

      await sendTelegram(
        env,
        chatId,
        `🛑 STOPPED\n\n${symbol} — ${timeframe}`
      );

      return;
    }

    await env.DB.prepare(
      "DELETE FROM watches WHERE chat_id = ?"
    ).bind(String(chatId)).run();

    await sendTelegram(
      env,
      chatId,
      "🛑 All monitoring stopped."
    );

    return;
  }

  if (command === "/signal") {
    const symbol = normalizeSymbol(parts[1]);
    const timeframe =
      String(parts[2] || "").toUpperCase();

    if (
      !symbol ||
      !VALID_TIMEFRAMES.has(timeframe)
    ) {
      await sendTelegram(
        env,
        chatId,
        "Usage: /signal EURUSD 15M\n\nTimeframes: 5M 15M 30M 1H 2H 4H 1D"
      );

      return;
    }

    try {
      const candles = await getCandles(
        symbol,
        timeframe
      );

      const result = calculateSignal(
        candles,
        symbol,
        timeframe
      );

      await env.DB.prepare(`
        INSERT OR IGNORE INTO watches
          (
            chat_id,
            symbol,
            timeframe,
            last_alert_candle,
            last_signal,
            created_at
          )
        VALUES (?, ?, ?, NULL, NULL, ?)
      `).bind(
        String(chatId),
        symbol,
        timeframe,
        Math.floor(Date.now() / 1000)
      ).run();

      if (
        result.signal === "BUY" ||
        result.signal === "SELL"
      ) {
        await sendTelegram(
          env,
          chatId,
          alertText(result)
        );
      } else {
        await sendTelegram(
          env,
          chatId,
          [
            "⚪ NO SIGNAL",
            "",
            `Asset: ${symbol}`,
            `Timeframe: ${timeframe}`,
            `Price: ${formatPrice(result.price)}`,
            `SMIO 23/6/6: ${
              Number.isFinite(Number(result.smio))
                ? Number(result.smio).toFixed(4)
                : "N/A"
            }`,
            "",
            "No SMIO zero-line crossover."
          ].join("\n")
        );
      }

    } catch (error) {
      await sendTelegram(
        env,
        chatId,
        `Signal error: ${error.message}`
      );
    }

    return;
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (
      url.pathname === "/telegram" &&
      request.method === "POST"
    ) {
      const update = await request.json();

      ctx.waitUntil(
        handleTelegram(update, env)
      );

      return new Response("OK");
    }

    if (url.pathname === "/") {
      return new Response(
        "SMIO 23/6/6 Signal Bot is running."
      );
    }

    if (url.pathname === "/signal") {
      const symbol = normalizeSymbol(
        url.searchParams.get("symbol")
      );

      const timeframe =
        String(
          url.searchParams.get("tf") || ""
        ).toUpperCase();

      if (
        !symbol ||
        !VALID_TIMEFRAMES.has(timeframe)
      ) {
        return Response.json({
          error: "Use ?symbol=EURUSD&tf=15M"
        }, { status: 400 });
      }

      try {
        const candles = await getCandles(
          symbol,
          timeframe
        );

        return Response.json(
          calculateSignal(
            candles,
            symbol,
            timeframe
          )
        );

      } catch (error) {
        return Response.json({
          error: error.message
        }, { status: 500 });
      }
    }

    return new Response("Not found", {
      status: 404
    });
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(
      (async () => {
        try {
          await ensureDatabase(env);
          await scanWatches(env);
        } catch (error) {
          console.error(
            `Scheduled scan error: ${error.message}`
          );
        }
      })()
    );
  }
};
