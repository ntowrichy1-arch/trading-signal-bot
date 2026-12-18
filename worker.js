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

const CRYPTO = new Set([
  "BTC", "ETH", "SOL", "XRP", "DOGE",
  "ADA", "BNB", "LTC", "BCH", "AVAX",
  "LINK", "DOT", "TRX", "MATIC", "SHIB"
]);

const VALID_TIMEFRAMES = new Set(Object.keys(TIMEFRAMES));

function normalizeSymbol(symbol) {
  return String(symbol || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

function toYahooSymbol(symbol) {
  const s = normalizeSymbol(symbol);

  if (s.endsWith("USD")) {
    const base = s.slice(0, -3);

    if (CRYPTO.has(base)) return `${base}-USD`;
    if (base.length === 3) return `${s}=X`;
  }

  if (s.length === 6) return `${s}=X`;

  return s;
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
      const b = buckets.get(bucket);
      b.high = Math.max(b.high, candle.high);
      b.low = Math.min(b.low, candle.low);
      b.close = candle.close;
      b.volume += candle.volume || 0;
    }
  }

  return [...buckets.values()].sort((a, b) => a.time - b.time);
}

async function getCandles(symbol, timeframe) {
  const tf = String(timeframe || "").toUpperCase();
  const config = TIMEFRAMES[tf];

  if (!config) {
    throw new Error("Unsupported timeframe.");
  }

  const yahooSymbol = toYahooSymbol(symbol);

  const url =
    `${YAHOO}/${encodeURIComponent(yahooSymbol)}` +
    `?interval=${config.interval}` +
    `&range=${config.range}` +
    `&includePrePost=false` +
    `&events=div%2Csplits`;

  const response = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0"
    }
  });

  if (!response.ok) {
    throw new Error(`Yahoo Finance error: ${response.status}`);
  }

  const data = await response.json();
  const result = data.chart?.result?.[0];

  if (!result?.timestamp?.length) {
    throw new Error(
      `No market data returned for ${symbol} ${tf}`
    );
  }

  const quote = result.indicators.quote[0];
  const candles = [];

  for (let i = 0; i < result.timestamp.length; i++) {
    if (
      quote.open[i] == null ||
      quote.high[i] == null ||
      quote.low[i] == null ||
      quote.close[i] == null
    ) {
      continue;
    }

    candles.push({
      time: result.timestamp[i],
      open: quote.open[i],
      high: quote.high[i],
      low: quote.low[i],
      close: quote.close[i],
      volume: quote.volume?.[i] ?? 0
    });
  }

  if (tf === "2H") {
    return resampleCandles(candles, 2);
  }

  if (tf === "4H") {
    const completed = resampleCandles(candles, 4);
    return completed.slice(0, -1);
  }

  // Ignore the currently forming candle.
  // Strategy calculations use completed candles only.
  return candles.slice(0, -1);
}

function calculateEMA(candles, period = 10) {
  if (!candles || candles.length < period) return null;

  const closes = candles.map(c => c.close);
  let ema = closes
    .slice(0, period)
    .reduce((sum, value) => sum + value, 0) / period;

  const multiplier = 2 / (period + 1);

  for (let i = period; i < closes.length; i++) {
    ema =
      ((closes[i] - ema) * multiplier) +
      ema;
  }

  return ema;
}

function calculateEnvelope(candles, period = 70, deviation = 0.900) {
  if (!candles || candles.length < period) {
    return null;
  }

  const closes = candles
    .slice(-period)
    .map(c => c.close);

  const middle =
    closes.reduce((sum, value) => sum + value, 0) /
    period;

  const percentage = deviation / 100;

  return {
    middle,
    upper: middle * (1 + percentage),
    lower: middle * (1 - percentage)
  };
}

function calculateRSI1(candles) {
  if (!candles || candles.length < 3) {
    return {
      current: null,
      previous: null
    };
  }

  function rsiAt(index) {
    const change =
      candles[index].close -
      candles[index - 1].close;

    if (change > 0) return 100;
    if (change < 0) return 0;

    return 50;
  }

  return {
    current: rsiAt(candles.length - 1),
    previous: rsiAt(candles.length - 2)
  };
}


function calculateSignal(candles, symbol, timeframe) {
  if (!Array.isArray(candles) || candles.length < 50) {
    return {
      symbol,
      timeframe,
      signal: "NO SIGNAL",
      price: candles?.at(-1)?.close ?? null,
      smio: null,
      previousSmio: null,
      smi: null,
      signalLine: null,
      candleTime: candles?.at(-1)?.time ?? null,
      message: "Not enough candles for SMIO 23/6/6."
    };
  }

  const closes = candles.map(c => Number(c.close));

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

  // SMIO 23 / 6 / 6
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
      smi[i] = 100 * doubleChange[i] / doubleAbsChange[i];
    }
  }

  const signalLine = emaSeries(smi, signalLength);

  const smio = new Array(closes.length).fill(null);

  for (let i = 0; i < closes.length; i++) {
    if (smi[i] !== null && signalLine[i] !== null) {
      smio[i] = smi[i] - signalLine[i];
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
      smi: smi.at(-1),
      signalLine: signalLine.at(-1),
      candleTime,
      message: "SMIO is not ready."
    };
  }

  let signal = "NO SIGNAL";

  // BUY: SMIO crosses UP through zero
  if (previousSMIO <= 0 && currentSMIO > 0) {
    signal = "BUY";
  }

  // SELL: SMIO crosses DOWN through zero
  else if (previousSMIO >= 0 && currentSMIO < 0) {
    signal = "SELL";
  }

  return {
    symbol,
    timeframe,
    signal,
    price,
    smio: currentSMIO,
    previousSmio: previousSMIO,
    smi: smi.at(-1),
    signalLine: signalLine.at(-1),
    candleTime,
    message:
      signal === "BUY"
        ? "SMIO 23/6/6 crossed UP through zero."
        : signal === "SELL"
          ? "SMIO 23/6/6 crossed DOWN through zero."
          : "No SMIO zero-line crossover."
  };
}

async function ensureDatabase(env) {
  await env.DB.prepare(`
    CREATE TABLE IF NOT EXISTS market_data (
      symbol TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      candles TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY(symbol, timeframe)
    )
  `).run();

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

async function saveMT5Candles(env, symbol, timeframe, candles) {
  if (
    !symbol ||
    !timeframe ||
    !Array.isArray(candles) ||
    candles.length < 70
  ) {
    throw new Error("Invalid MT5 candle data.");
  }

  await env.DB.prepare(`
    INSERT INTO market_data
      (symbol, timeframe, candles, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(symbol, timeframe)
    DO UPDATE SET
      candles = excluded.candles,
      updated_at = excluded.updated_at
  `).bind(
    symbol,
    timeframe,
    JSON.stringify(candles),
    Math.floor(Date.now() / 1000)
  ).run();
}

async function getMT5Candles(env, symbol, timeframe) {
  const row = await env.DB.prepare(
    "SELECT candles FROM market_data WHERE symbol = ? AND timeframe = ?"
  ).bind(symbol, timeframe).first();

  if (!row?.candles) {
    return null;
  }

  try {
    return JSON.parse(row.candles);
  } catch {
    return null;
  }
}

async function sendTelegram(env, chatId, text) {
  if (!env.TELEGRAM_BOT_TOKEN) {
    throw new Error(
      "TELEGRAM_BOT_TOKEN secret is not configured."
    );
  }

  const response = await fetch(
    `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`,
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
    const body = await response.text();

    throw new Error(
      `Telegram error: ${response.status} ${body}`
    );
  }
}

function formatPrice(price) {
  if (price == null) {
    return "N/A";
  }

  return Number(price)
    .toFixed(5)
    .replace(/0+$/, "")
    .replace(/\.$/, "");
}

function alertText(result) {
  if (result.signal === "SELL") {
    return [
      "🔴 SELL SIGNAL",
      "",
      `Asset: ${result.symbol}`,
      `Timeframe: ${result.timeframe}`,
      `Price: ${formatPrice(result.price)}`,
      `EMA 10: ${formatPrice(result.ema10)}`,
      `Envelope Upper: ${formatPrice(result.envelopeUpper)}`,
      `RSI(1): ${result.rsi}`,
      "",
      "RSI(1) crossed UP through 90.",
      "Price is above the upper Envelope.",
      "Price is above EMA 10."
    ].join("\n");
  }

  return [
    "🟢 BUY SIGNAL",
    "",
    `Asset: ${result.symbol}`,
    `Timeframe: ${result.timeframe}`,
    `Price: ${formatPrice(result.price)}`,
    `EMA 10: ${formatPrice(result.ema10)}`,
    `Envelope Lower: ${formatPrice(result.envelopeLower)}`,
    `RSI(1): ${result.rsi}`,
    "",
    "RSI(1) crossed DOWN through 10.",
    "Price is below the lower Envelope.",
    "Price is below EMA 10."
  ].join("\n");
}

async function handleTelegram(update, env) {
  const message = update?.message;
  const chatId = message?.chat?.id;

  if (!chatId) {
    return;
  }

  const text = String(message.text || "").trim();
  const parts = text.split(/\s+/);
  const command = (parts[0] || "").toLowerCase().split("@")[0];

  if (command === "/watch") {
    try {
      const symbol = normalizeSymbol(parts[1]);
      const tf = String(parts[2] || "").toUpperCase();

      if (
        !symbol ||
        !VALID_TIMEFRAMES.has(tf)
      ) {
        await sendTelegram(
          env,
          chatId,
          `DEBUG VALIDATION: symbol=${JSON.stringify(symbol)} | tf=${JSON.stringify(tf)} | valid=${VALID_TIMEFRAMES.has(tf)} | keys=${JSON.stringify([...VALID_TIMEFRAMES])}`
        );
        return;
      }

      const existingWatch = await env.DB.prepare(
        "SELECT id FROM watches WHERE chat_id = ? AND symbol = ? AND timeframe = ? LIMIT 1"
      ).bind(
        String(chatId),
        symbol,
        tf
      ).first();

      if (!existingWatch) {
        await env.DB.prepare(`
          INSERT INTO watches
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
          tf,
          Math.floor(Date.now() / 1000)
        ).run();
      }

      await sendTelegram(
        env,
        chatId,
        [
          "👁️ MONITORING STARTED",
          "",
          `Asset: ${symbol}`,
          `Timeframe: ${tf}`,
          "",
          "Watching:",
          "• SMIO 23 / 6 / 6",
          "• Zero-line crossover",
          "• Completed candles only",
          "",
          "BUY when SMIO crosses UP through zero.",
          "SELL when SMIO crosses DOWN through zero.",
          "",
          "You will only receive alerts for valid BUY/SELL signals."
        ].join("\\n")
      );

      return;
    } catch (error) {
      console.error("WATCH ERROR:", error);

      await sendTelegram(
        env,
        chatId,
        `WATCH ERROR: ${error.message}`
      );

      return;
    }
  }

  if (command === "/watchlist") {
    const result = await env.DB.prepare(
      "SELECT symbol, timeframe FROM watches WHERE chat_id = ? ORDER BY symbol, timeframe"
    ).bind(String(chatId)).all();

    if (!result.results?.length) {
      await sendTelegram(
        env,
        chatId,
        "No active watches."
      );

      return;
    }

    const lines = result.results.map(
      (w, i) =>
        `${i + 1}. ${w.symbol} — ${w.timeframe}`
    );

    await sendTelegram(
      env,
      chatId,
      "👁️ ACTIVE WATCHES\n\n" +
      lines.join("\n")
    );

    return;
  }

  if (command === "/stop") {
    if (!parts[1]) {
      await env.DB.prepare(
        "DELETE FROM watches WHERE chat_id = ?"
      ).bind(String(chatId)).run();

      await sendTelegram(
        env,
        chatId,
        "🛑 ALL MONITORING STOPPED."
      );

      return;
    }

    const symbol = normalizeSymbol(parts[1]);
    const tf = String(parts[2] || "").toUpperCase();

    if (
      tf &&
      VALID_TIMEFRAMES.has(tf)
    ) {
      await env.DB.prepare(
        "DELETE FROM watches WHERE chat_id = ? AND symbol = ? AND timeframe = ?"
      ).bind(
        String(chatId),
        symbol,
        tf
      ).run();

      await sendTelegram(
        env,
        chatId,
        [
          "🛑 MONITORING STOPPED",
          "",
          `Asset: ${symbol}`,
          `Timeframe: ${tf}`
        ].join("\n")
      );
    } else {
      await env.DB.prepare(
        "DELETE FROM watches WHERE chat_id = ? AND symbol = ?"
      ).bind(
        String(chatId),
        symbol
      ).run();

      await sendTelegram(
        env,
        chatId,
        [
          "🛑 MONITORING STOPPED",
          "",
          `Asset: ${symbol}`
        ].join("\n")
      );
    }

    return;
  }

  if (command === "/signal") {
    const symbol = normalizeSymbol(
      parts[1] || "BTCUSD"
    );

    const tf = String(
      parts[2] || "1H"
    ).toUpperCase();

    if (!VALID_TIMEFRAMES.has(tf)) {
      await sendTelegram(
        env,
        chatId,
        "Unsupported timeframe."
      );

      return;
    }

    try {
      const candles = await getCandles(
        symbol,
        tf
      );

      const result = calculateSignal(
        candles,
        symbol,
        tf
      );

      await sendTelegram(
        env,
        chatId,
        [
          "📊 STRATEGY STATUS",
          "",
          `Asset: ${symbol}`,
          `Timeframe: ${tf}`,
          `RSI(1): ${result.rsi}`,
          `Previous RSI(1): ${result.previousRsi}`,
          `EMA 10: ${formatPrice(result.ema10)}`,
          `Envelope Upper: ${formatPrice(result.envelopeUpper)}`,
          `Envelope Lower: ${formatPrice(result.envelopeLower)}`,
          `Price: ${formatPrice(result.price)}`,
          `Status: ${result.signal}`,
          "",
          result.message
        ].join("\n")
      );
    } catch (error) {
      await sendTelegram(
        env,
        chatId,
        `❌ Error: ${error.message}`
      );
    }

    return;
  }

  await sendTelegram(
    env,
    chatId,
    "Unknown command. Use /start to see available commands."
  );
}

async function scanWatches(env) {
  await ensureDatabase(env);

  const result = await env.DB.prepare(
    "SELECT id, chat_id, symbol, timeframe, last_alert_candle, last_signal FROM watches"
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

      const candleTime = signal.candleTime;

      if (
        watch.last_alert_candle === candleTime &&
        watch.last_signal === signal.signal
      ) {
        continue;
      }

      await sendTelegram(
        env,
        watch.chat_id,
        alertText(signal)
      );

      await env.DB.prepare(
        "UPDATE watches SET last_alert_candle = ?, last_signal = ? WHERE id = ?"
      ).bind(
        candleTime,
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

    if (url.pathname === "/admin-watch-schema") {
      const result = await env.DB.prepare(
        "SELECT * FROM watches LIMIT 10"
      ).all();

      return new Response(
        JSON.stringify(result),
        { headers: { "Content-Type": "application/json" } }
      );
    }

    if (url.pathname === "/admin-db-fix") {
      const results = [];

      for (const sql of [
        "ALTER TABLE watches ADD COLUMN last_alert_candle INTEGER",
        "ALTER TABLE watches ADD COLUMN last_signal TEXT"
      ]) {
        try {
          await env.DB.prepare(sql).run();
          results.push({ sql, status: "added" });
        } catch (error) {
          if (error.message.includes("duplicate column name")) {
            results.push({ sql, status: "already exists" });
          } else {
            results.push({ sql, status: "error", error: error.message });
          }
        }
      }

      return new Response(
        JSON.stringify({ ok: true, results }),
        { headers: { "Content-Type": "application/json" } }
      );
    }

    if (url.pathname === "/") {
      return new Response(
        "RSI Alert Bot is running."
      );
    }

    if (
      url.pathname === "/mt5" &&
      request.method === "POST"
    ) {
      try {
        const body = await request.json();

        const symbol = normalizeSymbol(body.symbol);
        const timeframe = String(
          body.timeframe || ""
        ).toUpperCase();

        await saveMT5Candles(
          env,
          symbol,
          timeframe,
          body.candles
        );

        return new Response(
          JSON.stringify({
            ok: true,
            symbol,
            timeframe,
            candles: body.candles.length
          }),
          {
            headers: {
              "Content-Type": "application/json"
            }
          }
        );
      } catch (error) {
        return new Response(
          JSON.stringify({
            ok: false,
            error: error.message
          }),
          {
            status: 400,
            headers: {
              "Content-Type": "application/json"
            }
          }
        );
      }
    }

    if (url.pathname === "/debug") {
      try {
        const symbol = normalizeSymbol(
          url.searchParams.get("symbol") || "GBPUSD"
        );

        const tf = (
          url.searchParams.get("tf") || "1H"
        ).toUpperCase();

        const candles = await getCandles(symbol, tf);
        const last = candles.slice(-5);

        return new Response(
          JSON.stringify(last),
          {
            headers: {
              "Content-Type": "application/json"
            }
          }
        );
      } catch (error) {
        return new Response(
          JSON.stringify({ error: error.message }),
          {
            status: 500,
            headers: {
              "Content-Type": "application/json"
            }
          }
        );
      }
    }

    if (url.pathname === "/signal") {
      try {
        const symbol = normalizeSymbol(
          url.searchParams.get("symbol") ||
          "BTCUSD"
        );

        const tf = (
          url.searchParams.get("tf") ||
          "1H"
        ).toUpperCase();

        const candles = await getCandles(
          symbol,
          tf
        );

        const result = calculateSignal(
          candles,
          symbol,
          tf
        );

        return new Response(
          JSON.stringify({
            symbol,
            timeframe: tf,
            ...result
          }),
          {
            headers: {
              "Content-Type": "application/json"
            }
          }
        );
      } catch (error) {
        return new Response(
          JSON.stringify({
            error: error.message
          }),
          {
            status: 500,
            headers: {
              "Content-Type": "application/json"
            }
          }
        );
      }
    }

    return new Response(
      "Not Found",
      { status: 404 }
    );
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(
      scanWatches(env)
    );
  }
};
