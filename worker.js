const YAHOO = "https://query1.finance.yahoo.com/v8/finance/chart";

const TIMEFRAMES = {
  "5M":  { interval: "5m",  range: "5d" },
  "15M": { interval: "15m", range: "10d" },
  "30M": { interval: "30m", range: "10d" },
  "1H":  { interval: "1h",  range: "1mo" },
  "2H":  { interval: "1h",  range: "1mo" },
  "4H":  { interval: "1h",  range: "3mo" },
  "1D":  { interval: "1d",  range: "1y" }
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === "/") {
      return new Response("Trading Signal Bot is running.");
    }

    if (url.pathname === "/telegram" && request.method === "POST") {
      const update = await request.json();
      ctx.waitUntil(handleTelegram(update, env));
      return new Response("OK");
    }

    if (url.pathname === "/test-data") {
      const symbol = url.searchParams.get("symbol") || "GBPUSD";
      const tf = url.searchParams.get("tf") || "1H";

      try {
        const candles = await getCandles(symbol, tf);

        return Response.json({
          symbol,
          timeframe: tf,
          candles: candles.length,
          latest: candles[candles.length - 1]
        });
      } catch (error) {
        return Response.json(
          { error: error.message },
          { status: 500 }
        );
      }
    }

    return new Response("Not found", { status: 404 });
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(monitorSignals(env));
  }
};

async function handleTelegram(update, env) {
  const msg = update.message;

  if (!msg?.chat?.id || !msg.text) return;

  const chatId = msg.chat.id;
  const text = msg.text.trim();

  if (text === "/start" || text === "/help") {
    await sendTelegram(
      chatId,
      `🤖 TRADING SIGNAL BOT

AUTOMATIC:
Send an asset only:

GBPUSD
BTCUSD
AAPL

The bot monitors it automatically.

ON-DEMAND:
Signal GBPUSD 5M
Signal EURUSD 15M
Signal BTCUSD 1H
Signal AAPL 4H

Timeframes:
5M • 15M • 30M • 1H • 2H • 4H • 1D`,
      env
    );
    return;
  }

  const signalMatch = text.match(
    /^signal\\s+([A-Za-z0-9._/-]+)\\s+(5M|15M|30M|1H|2H|4H|1D)$/i
  );

  if (signalMatch) {
    const symbol = normalizeSymbol(signalMatch[1]);
    const timeframe = signalMatch[2].toUpperCase();

    try {
      const candles = await getCandles(symbol, timeframe);

      await sendTelegram(
        chatId,
        `📊 DATA RECEIVED

${symbol} — ${timeframe}

Candles: ${candles.length}
Latest price: ${candles[candles.length - 1].close}

The strategy engine will use this data for the signal calculation.`,
        env
      );
    } catch (error) {
      await sendTelegram(
        chatId,
        `❌ DATA ERROR

${symbol} ${timeframe}

${error.message}`,
        env
      );
    }

    return;
  }

  const symbol = normalizeSymbol(text);

  if (isAssetSymbol(symbol)) {
    await sendTelegram(
      chatId,
      `👁️ MONITORING REQUESTED

Asset: ${symbol}

The automatic strategy will monitor this asset and wait for a confirmed setup.`,
      env
    );
    return;
  }

  await sendTelegram(
    chatId,
    `Use:

GBPUSD
BTCUSD
AAPL

or:

Signal GBPUSD 5M
Signal EURUSD 1H
Signal BTCUSD 4H`,
    env
  );
}

async function getCandles(symbol, timeframe) {
  const config = TIMEFRAMES[timeframe];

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
    throw new Error(
      `Yahoo Finance error: ${response.status}`
    );
  }

  const data = await response.json();
  const result = data.chart?.result?.[0];

  if (!result?.timestamp?.length) {
    throw new Error(
      `No market data returned for ${symbol} ${timeframe}`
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

  return candles;
}

function toYahooSymbol(symbol) {
  const s = normalizeSymbol(symbol);

  const cryptoBases = new Set([
    "BTC", "ETH", "SOL", "XRP", "DOGE",
    "ADA", "BNB", "LTC", "BCH", "AVAX",
    "LINK", "DOT", "TRX", "MATIC", "SHIB"
  ]);

  if (/^[A-Z]{3,5}USD$/.test(s)) {
    const base = s.replace("USD", "");

    if (cryptoBases.has(base)) {
      return `${base}-USD`;
    }
  }

  if (/^[A-Z]{6}$/.test(s)) {
    return `${s}=X`;
  }

  return s;
}

function normalizeSymbol(symbol) {
  return symbol
    .trim()
    .toUpperCase()
    .replace("/", "");
}

function isAssetSymbol(symbol) {
  return /^[A-Z0-9._-]{3,15}$/.test(symbol);
}

async function monitorSignals(env) {
  // Strategy scanner will be added after market-data testing.
}

async function sendTelegram(chatId, text, env) {
  const response = await fetch(
    `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json"
      },
      body: JSON.stringify({
        chat_id: chatId,
        text
      })
    }
  );

  if (!response.ok) {
    throw new Error(`Telegram ${response.status}`);
  }
}
