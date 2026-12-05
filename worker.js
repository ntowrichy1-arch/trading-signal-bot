const TELEGRAM_API = "https://api.telegram.org";

const TIMEFRAMES = [
  "5M",
  "15M",
  "30M",
  "1H",
  "2H",
  "4H",
  "1D"
];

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

Two modes:

1️⃣ Automatic monitoring
Send:
GBPUSD
BTCUSD
AAPL

2️⃣ On-demand signal
Signal GBPUSD 5M
Signal EURUSD 1H
Signal BTCUSD 4H

Timeframes:
5M • 15M • 30M • 1H • 2H • 4H • 1D

The bot will only issue a BUY or SELL when the strategy conditions are confirmed.`,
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

    await sendTelegram(
      chatId,
      `🔎 ANALYZING ${symbol}

Timeframe: ${timeframe}

⏳ Signal engine is being prepared.

No BUY/SELL signal will be issued until all strategy conditions are confirmed.`,
      env
    );
    return;
  }

  const symbol = normalizeSymbol(text);

  if (isAssetSymbol(symbol)) {
    await sendTelegram(
      chatId,
      `👁️ MONITORING STARTED

Asset: ${symbol}

The bot will watch for:
• Trend confirmation
• Pullback
• Pullback completion
• Momentum confirmation
• Entry trigger

You will only receive a message when a valid BUY or SELL setup is triggered.`,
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

async function monitorSignals(env) {
  // Automatic strategy engine will be added here.
  // It will scan monitored assets and only alert
  // when a complete setup is confirmed.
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

async function sendTelegram(chatId, text, env) {
  const response = await fetch(
    `${TELEGRAM_API}/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`,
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
