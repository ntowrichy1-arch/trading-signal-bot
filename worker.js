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
    return resampleCandles(candles, 4);
  }

  return candles;
}

function calculateRSI1(candles) {
  const values = [];

  if (!candles || candles.length < 2) {
    return values;
  }

  let previousRsi = 50;

  for (let i = 1; i < candles.length; i++) {
    const change = candles[i].close - candles[i - 1].close;

    if (change > 0) {
      previousRsi = 100;
    } else if (change < 0) {
      previousRsi = 0;
    }

    values.push(previousRsi);
  }

  return values;
}
function calculateSignal(candles, symbol, timeframe) {
  if (!candles || candles.length < 3) {
    return {
      symbol,
      timeframe,
      signal: "NO SIGNAL",
      rsi: null,
      previousRsi: null,
      price: candles?.at(-1)?.close ?? null
    };
  }

  const rsiValues = calculateRSI1(candles);

  const currentRsi = rsiValues.at(-1);
  const previousRsi = rsiValues.at(-2);
  const price = candles.at(-1).close;

  let signal = "NO SIGNAL";
  let message =
    "RSI(1) has not crossed an extreme level.";

  if (
    previousRsi < 90 &&
    currentRsi >= 90
  ) {
    signal = "RSI_90";
    message =
      "RSI(1) crossed UP through 90.";
  } else if (
    previousRsi > 10 &&
    currentRsi <= 10
  ) {
    signal = "RSI_10";
    message =
      "RSI(1) crossed DOWN through 10.";
  }

  return {
    symbol,
    timeframe,
    signal,
    rsi: currentRsi,
    previousRsi,
    price,
    message,
    candleTime: candles.at(-1).time
  };
}

async function ensureDatabase(env) {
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
  if (result.signal === "RSI_90") {
    return [
      "🔴 RSI 90 LEVEL REACHED",
      "",
      `Asset: ${result.symbol}`,
      `Timeframe: ${result.timeframe}`,
      `RSI(1): ${result.rsi}`,
      `Price: ${formatPrice(result.price)}`,
      "",
      "RSI(1) crossed UP through 90."
    ].join("\n");
  }

  return [
    "🟢 RSI 10 LEVEL REACHED",
    "",
    `Asset: ${result.symbol}`,
    `Timeframe: ${result.timeframe}`,
    `RSI(1): ${result.rsi}`,
    `Price: ${formatPrice(result.price)}`,
    "",
    "RSI(1) crossed DOWN through 10."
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
  const command = (parts[0] || "").toLowerCase();

  await ensureDatabase(env);

  if (
    command === "/start" ||
    command === "/help"
  ) {
    await sendTelegram(
      env,
      chatId,
      [
        "📊 RSI ALERT BOT",
        "",
        "RSI(1) alerts:",
        "• Cross UP through 90",
        "• Cross DOWN through 10",
        "",
        "Commands:",
        "/watch GBPUSD 1H",
        "/watchlist",
        "/stop GBPUSD 1H",
        "/stop",
        "/signal GBPUSD 1H"
      ].join("\n")
    );

    return;
  }

  if (command === "/watch") {
    const symbol = normalizeSymbol(parts[1]);
    const tf = String(parts[2] || "").toUpperCase();

    if (
      !symbol ||
      !VALID_TIMEFRAMES.has(tf)
    ) {
      await sendTelegram(
        env,
        chatId,
        "Usage: /watch GBPUSD 1H\n\nTimeframes: 5M 15M 30M 1H 2H 4H 1D"
      );

      return;
    }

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
      ON CONFLICT(chat_id, symbol, timeframe)
      DO NOTHING
    `).bind(
      String(chatId),
      symbol,
      tf,
      Math.floor(Date.now() / 1000)
    ).run();

    await sendTelegram(
      env,
      chatId,
      [
        "👁️ MONITORING STARTED",
        "",
        `Asset: ${symbol}`,
        `Timeframe: ${tf}`,
        "",
        "Watching RSI(1):",
        "• Cross UP through 90",
        "• Cross DOWN through 10",
        "",
        "You will only receive a message when a new level crossing occurs."
      ].join("\n")
    );

    return;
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
          "📊 RSI(1) STATUS",
          "",
          `Asset: ${symbol}`,
          `Timeframe: ${tf}`,
          `RSI(1): ${result.rsi}`,
          `Previous RSI(1): ${result.previousRsi}`,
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
        signal.signal !== "RSI_90" &&
        signal.signal !== "RSI_10"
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

    if (url.pathname === "/") {
      return new Response(
        "RSI Alert Bot is running."
      );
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
