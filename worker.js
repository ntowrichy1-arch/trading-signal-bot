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



async function diagnoseBacktest(candles, tf, maxBars = 300) {
  const data = candles.slice(-maxBars);

  const stats = {
    candlesTested: data.length,
    trendBullish: 0,
    trendBearish: 0,
    pullbackActive: 0,
    confirmations: 0,
    buySignals: 0,
    sellSignals: 0,
    rrRejected: 0,
    noSignal: 0
  };

  if (data.length < 230) {
    return {
      error: "Not enough historical candles",
      candles: data.length,
      required: 230
    };
  }

  for (let i = 220; i < data.length; i++) {
    const history = data.slice(0, i + 1);
    const r = calculateSignal(history, tf);

    if (!r) continue;

    if (r.trend === "BULLISH") stats.trendBullish++;
    if (r.trend === "BEARISH") stats.trendBearish++;

    if (r.pullback === "ACTIVE") {
      stats.pullbackActive++;
    }

    if (
      r.confirmation &&
      !r.confirmation.toLowerCase().includes("not confirmed")
    ) {
      stats.confirmations++;
    }

    if (r.signal === "BUY") stats.buySignals++;
    else if (r.signal === "SELL") stats.sellSignals++;
    else stats.noSignal++;

    if (
      r.entry &&
      r.stopLoss &&
      r.takeProfit &&
      r.riskReward !== null &&
      r.riskReward < 1.5
    ) {
      stats.rrRejected++;
    }
  }

  return stats;
}

async function runBacktest(candles, tf, maxBars = 300) {
  const data = candles.slice(-maxBars);
  const trades = [];

  if (data.length < 230) {
    return {
      error: "Not enough historical candles",
      candles: data.length,
      required: 230
    };
  }

  let lastSignal = null;
  let inTrade = false;
  let trade = null;

  for (let i = 220; i < data.length - 2; i++) {
    if (inTrade) continue;

    const history = data.slice(0, i + 1);
    const result = calculateSignal(history, tf);

    if (!result || !["BUY", "SELL"].includes(result.signal)) {
      lastSignal = null;
      continue;
    }

    // Prevent repeated signals from the same continuous setup.
    if (lastSignal === result.signal) continue;

    const entry = result.entry;
    const sl = result.stopLoss;
    const tp = result.takeProfit;

    if (
      !Number.isFinite(entry) ||
      !Number.isFinite(sl) ||
      !Number.isFinite(tp)
    ) continue;

    const risk = Math.abs(entry - sl);
    if (!risk) continue;

    lastSignal = result.signal;
    inTrade = true;

    let outcome = "OPEN";
    let exitPrice = null;
    let rMultiple = null;
    let exitTime = null;

    for (let j = i + 1; j < data.length; j++) {
      const c = data[j];

      if (result.signal === "BUY") {
        const hitSL = c.low <= sl;
        const hitTP = c.high >= tp;

        // Conservative assumption if both are touched in one candle.
        if (hitSL) {
          outcome = "LOSS";
          exitPrice = sl;
          rMultiple = -1;
          exitTime = c.time;
          break;
        }

        if (hitTP) {
          outcome = "WIN";
          exitPrice = tp;
          rMultiple = Math.abs(tp - entry) / risk;
          exitTime = c.time;
          break;
        }
      } else {
        const hitSL = c.high >= sl;
        const hitTP = c.low <= tp;

        if (hitSL) {
          outcome = "LOSS";
          exitPrice = sl;
          rMultiple = -1;
          exitTime = c.time;
          break;
        }

        if (hitTP) {
          outcome = "WIN";
          exitPrice = tp;
          rMultiple = Math.abs(entry - tp) / risk;
          exitTime = c.time;
          break;
        }
      }
    }

    if (outcome === "OPEN") {
      inTrade = false;
      continue;
    }

    trades.push({
      signal: result.signal,
      entry,
      stopLoss: sl,
      takeProfit: tp,
      outcome,
      rMultiple: Number(rMultiple.toFixed(2)),
      signalTime: data[i].time,
      exitTime
    });

    inTrade = false;
  }

  const wins = trades.filter(t => t.outcome === "WIN").length;
  const losses = trades.filter(t => t.outcome === "LOSS").length;
  const totalR = trades.reduce((sum, t) => sum + t.rMultiple, 0);
  const winRate = trades.length
    ? (wins / trades.length) * 100
    : 0;

  let equity = 0;
  let peak = 0;
  let maxDrawdown = 0;

  for (const t of trades) {
    equity += t.rMultiple;
    peak = Math.max(peak, equity);
    maxDrawdown = Math.max(maxDrawdown, peak - equity);
  }

  return {
    candlesTested: data.length,
    trades: trades.length,
    wins,
    losses,
    winRate: Number(winRate.toFixed(2)),
    totalR: Number(totalR.toFixed(2)),
    averageR: trades.length
      ? Number((totalR / trades.length).toFixed(2))
      : 0,
    maxDrawdownR: Number(maxDrawdown.toFixed(2)),
    trades
  };
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);


    
    if (url.pathname === "/diagnose") {
      try {
        const symbol = url.searchParams.get("symbol");
        const tf = url.searchParams.get("tf") || "1H";
        const bars = Math.min(
          Math.max(
            Number(url.searchParams.get("bars") || 300),
            230
          ),
          500
        );

        if (!symbol) {
          return new Response(
            JSON.stringify({
              error: "Missing symbol"
            }),
            {
              status: 400,
              headers: { "Content-Type": "application/json" }
            }
          );
        }

        const candles = await getCandles(symbol, tf);
        const result = await diagnoseBacktest(candles, tf, bars);

        return new Response(
          JSON.stringify({
            symbol: symbol.toUpperCase(),
            timeframe: tf,
            ...result
          }),
          {
            headers: { "Content-Type": "application/json" }
          }
        );
      } catch (err) {
        return new Response(
          JSON.stringify({
            error: err.message
          }),
          {
            status: 500,
            headers: { "Content-Type": "application/json" }
          }
        );
      }
    }

if (url.pathname === "/backtest") {
      try {
        const symbol = url.searchParams.get("symbol");
        const tf = url.searchParams.get("tf") || "1H";
        const bars = Math.min(
          Math.max(
            Number(url.searchParams.get("bars") || 300),
            230
          ),
          500
        );

        if (!symbol) {
          return new Response(
            JSON.stringify({
              error: "Missing symbol. Example: /backtest?symbol=BTCUSD&tf=1H"
            }),
            {
              status: 400,
              headers: { "Content-Type": "application/json" }
            }
          );
        }

        const candles = await getCandles(symbol, tf);

        const result = await runBacktest(candles, tf, bars);

        return new Response(
          JSON.stringify({
            symbol: symbol.toUpperCase(),
            timeframe: tf,
            ...result
          }),
          {
            headers: { "Content-Type": "application/json" }
          }
        );
      } catch (err) {
        return new Response(
          JSON.stringify({
            error: err.message
          }),
          {
            status: 500,
            headers: { "Content-Type": "application/json" }
          }
        );
      }
    }


    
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

    if (url.pathname === "/signal") {
      try {
        const symbol = normalizeSymbol(
          url.searchParams.get("symbol") || "BTCUSD"
        );

        const tf = (
          url.searchParams.get("tf") || "1H"
        ).toUpperCase();

        const candles = await getCandles(symbol, tf);

        if (!candles || candles.length < 220) {
          return new Response(
            JSON.stringify({
              stage: "candles",
              symbol,
              timeframe: tf,
              candles: candles?.length || 0
            }),
            {
              headers: {
                "Content-Type": "application/json"
              }
            }
          );
        }

        return new Response(
          JSON.stringify({
            stage: "ready",
            symbol,
            timeframe: tf,
            candles: candles.length,
            first: candles[0],
            last: candles[candles.length - 1]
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
            stage: "getCandles",
            error: error?.message || String(error),
            stack: error?.stack || null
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

    return new Response("Not found", { status: 404 });
  },

  async scheduled(event, env, ctx) {
    // Automatic monitoring will be added after signal testing.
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
    /^signal\s+([A-Za-z0-9._/-]+)\s+(5M|15M|30M|1H|2H|4H|1D)$/i
  );

  if (signalMatch) {
    const symbol = normalizeSymbol(signalMatch[1]);
    const timeframe = signalMatch[2].toUpperCase();

    try {
      const candles = await getCandles(symbol, timeframe);
      const result = calculateSignal(
        candles,
        symbol,
        timeframe
      );

      await sendTelegram(
        chatId,
        formatSignal(result),
        env
      );
    } catch (error) {
      await sendTelegram(
        chatId,
        `❌ SIGNAL ERROR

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

Automatic monitoring will be enabled after the signal engine has been fully tested.`,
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

function normalizeSymbol(symbol) {
  return String(symbol || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

function toYahooSymbol(symbol) {
  const s = symbol
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");

  const cryptoBases = [
    "BTC", "ETH", "SOL", "XRP", "DOGE",
    "ADA", "BNB", "LTC", "BCH", "AVAX",
    "LINK", "DOT", "TRX", "MATIC", "SHIB"
  ];

  if (s.endsWith("USD")) {
    const base = s.slice(0, -3);

    if (cryptoBases.includes(base)) {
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

  let cleaned = candles;

  if (timeframe === "2H") {
    cleaned = aggregateCandles(candles, 2);
  }

  if (timeframe === "4H") {
    cleaned = aggregateCandles(candles, 4);
  }

  // Never use the newest candle for a signal.
  if (cleaned.length > 2) {
    cleaned = cleaned.slice(0, -1);
  }

  return cleaned;
}

function aggregateCandles(candles, hours) {
  const bucket = hours * 60 * 60;

  const groups = new Map();

  for (const candle of candles) {
    const key =
      Math.floor(candle.time / bucket) * bucket;

    if (!groups.has(key)) {
      groups.set(key, []);
    }

    groups.get(key).push(candle);
  }

  const result = [];

  for (const [time, group] of groups) {
    result.push({
      time,
      open: group[0].open,
      high: Math.max(...group.map(x => x.high)),
      low: Math.min(...group.map(x => x.low)),
      close: group[group.length - 1].close,
      volume: group.reduce(
        (sum, x) => sum + (x.volume || 0),
        0
      )
    });
  }

  return result.sort((a, b) => a.time - b.time);
}



function ema(candles, period) {
  const result = [];
  if (candles.length < period) return result;

  let sum = 0;

  for (let i = 0; i < period; i++) {
    sum += candles[i].close;
  }

  let previous = sum / period;
  result[period - 1] = previous;

  const multiplier = 2 / (period + 1);

  for (let i = period; i < candles.length; i++) {
    previous =
      (candles[i].close - previous) * multiplier + previous;

    result[i] = previous;
  }

  return result;
}

function rsi(candles, period = 14) {
  const result = [];
  if (candles.length <= period) return result;

  let gains = 0;
  let losses = 0;

  for (let i = 1; i <= period; i++) {
    const change = candles[i].close - candles[i - 1].close;

    if (change >= 0) {
      gains += change;
    } else {
      losses += Math.abs(change);
    }
  }

  let avgGain = gains / period;
  let avgLoss = losses / period;

  result[period] =
    avgLoss === 0 ? 100 : 100 - (100 / (1 + avgGain / avgLoss));

  for (let i = period + 1; i < candles.length; i++) {
    const change = candles[i].close - candles[i - 1].close;

    const gain = change > 0 ? change : 0;
    const loss = change < 0 ? Math.abs(change) : 0;

    avgGain = ((avgGain * (period - 1)) + gain) / period;
    avgLoss = ((avgLoss * (period - 1)) + loss) / period;

    if (avgLoss === 0) {
      result[i] = 100;
    } else {
      const rs = avgGain / avgLoss;
      result[i] = 100 - (100 / (1 + rs));
    }
  }

  return result;
}

function atr(candles, period = 14) {
  const result = [];
  if (candles.length <= period) return result;

  const tr = [];

  for (let i = 0; i < candles.length; i++) {
    if (i === 0) {
      tr.push(candles[i].high - candles[i].low);
    } else {
      const previousClose = candles[i - 1].close;

      tr.push(
        Math.max(
          candles[i].high - candles[i].low,
          Math.abs(candles[i].high - previousClose),
          Math.abs(candles[i].low - previousClose)
        )
      );
    }
  }

  let sum = 0;

  for (let i = 0; i < period; i++) {
    sum += tr[i];
  }

  let previous = sum / period;
  result[period - 1] = previous;

  for (let i = period; i < candles.length; i++) {
    previous =
      ((previous * (period - 1)) + tr[i]) / period;

    result[i] = previous;
  }

  return result;
}


function detectStructure(candles) {
  if (!candles || candles.length < 40) {
    return "NEUTRAL";
  }

  const recent = candles.slice(-20);
  const previous = candles.slice(-40, -20);

  const recentHigh = Math.max(...recent.map(c => c.high));
  const recentLow = Math.min(...recent.map(c => c.low));

  const previousHigh = Math.max(...previous.map(c => c.high));
  const previousLow = Math.min(...previous.map(c => c.low));

  if (
    recentHigh > previousHigh &&
    recentLow > previousLow
  ) {
    return "BULLISH";
  }

  if (
    recentHigh < previousHigh &&
    recentLow < previousLow
  ) {
    return "BEARISH";
  }

  return "NEUTRAL";
}


function findSupport(candles, price) {
  const levels = [];

  for (let i = 2; i < candles.length - 2; i++) {
    const c = candles[i];

    if (
      c.low < candles[i - 1].low &&
      c.low < candles[i - 2].low &&
      c.low < candles[i + 1].low &&
      c.low < candles[i + 2].low &&
      c.low < price
    ) {
      levels.push(c.low);
    }
  }

  if (!levels.length) return null;

  return Math.max(...levels);
}

function findResistance(candles, price) {
  const levels = [];

  for (let i = 2; i < candles.length - 2; i++) {
    const c = candles[i];

    if (
      c.high > candles[i - 1].high &&
      c.high > candles[i - 2].high &&
      c.high > candles[i + 1].high &&
      c.high > candles[i + 2].high &&
      c.high > price
    ) {
      levels.push(c.high);
    }
  }

  if (!levels.length) return null;

  return Math.min(...levels);
}

function calculateSignal(candles, symbol, timeframe) {
  if (!candles || candles.length < 220) {
    return {
      symbol,
      timeframe,
      signal: "NO SIGNAL",
      confirmation: "Not enough data."
    };
  }

  const price = candles[candles.length - 1].close;

  const ema20Values = ema(candles, 20);
  const ema50Values = ema(candles, 50);
  const ema200Values = ema(candles, 200);
  const rsiValues = rsi(candles, 14);
  const atrValues = atr(candles, 14);

  const e20 = ema20Values[ema20Values.length - 1];
  const e50 = ema50Values[ema50Values.length - 1];
  const e200 = ema200Values[ema200Values.length - 1];

  const currentRsi = rsiValues[rsiValues.length - 1];
  const currentAtr = atrValues[atrValues.length - 1];

  const structure = detectStructure(candles);

  let trend = "NEUTRAL";

  if (
    price > e20 &&
    e20 > e50 &&
    e50 > e200 &&
    structure === "BULLISH"
  ) {
    trend = "BULLISH";
  }

  if (
    price < e20 &&
    e20 < e50 &&
    e50 < e200 &&
    structure === "BEARISH"
  ) {
    trend = "BEARISH";
  }

  const recent = candles.slice(-8);

  const bullishPullback = recent.some(
    c => c.low <= e20 || c.low <= e50
  );

  const bearishPullback = recent.some(
    c => c.high >= e20 || c.high >= e50
  );

  let pullback = "NONE";
  let pullbackDirection = null;

  if (trend === "BULLISH" && bullishPullback) {
    pullback = "ACTIVE";
    pullbackDirection = "BULLISH";
  }

  if (trend === "BEARISH" && bearishPullback) {
    pullback = "ACTIVE";
    pullbackDirection = "BEARISH";
  }

  const current = candles[candles.length - 1];
  const previous = candles[candles.length - 2];

  const body = Math.abs(current.close - current.open);
  const range = Math.max(current.high - current.low, 0.00000001);
  const bodyRatio = body / range;

  let signal = "NO SIGNAL";
  let confirmation = "Pullback has not confirmed its end.";

  if (trend === "BULLISH" && pullback === "ACTIVE") {
    const breakout = current.close > previous.high;

    const momentum =
      current.close > current.open &&
      currentRsi > 50 &&
      bodyRatio >= 0.45;

    if (breakout && momentum) {
      signal = "BUY";
      confirmation =
        "Bullish pullback ended with structure break and momentum confirmation.";
    }
  }

  if (trend === "BEARISH" && pullback === "ACTIVE") {
    const breakout = current.close < previous.low;

    const momentum =
      current.close < current.open &&
      currentRsi < 50 &&
      bodyRatio >= 0.45;

    if (breakout && momentum) {
      signal = "SELL";
      confirmation =
        "Bearish pullback ended with structure break and momentum confirmation.";
    }
  }

  if (signal === "NO SIGNAL") {
    return {
      symbol,
      timeframe,
      signal,
      price,
      trend,
      pullback,
      pullbackDirection,
      confirmation,
      rsi: currentRsi,
      atr: currentAtr,
      entry: null,
      stopLoss: null,
      takeProfit: null,
      riskReward: null,
      structure
    };
  }

  const entry = price;

  let swingLow = Infinity;
  let swingHigh = -Infinity;

  for (const c of recent) {
    swingLow = Math.min(swingLow, c.low);
    swingHigh = Math.max(swingHigh, c.high);
  }

  let stopLoss;
  let takeProfit;

  if (signal === "BUY") {
    stopLoss = swingLow - currentAtr * 0.25;

    takeProfit = findResistance(candles, entry);

    if (!takeProfit || takeProfit <= entry) {
      takeProfit = entry + currentAtr * 3;
    }
  } else {
    stopLoss = swingHigh + currentAtr * 0.25;

    takeProfit = findSupport(candles, entry);

    if (!takeProfit || takeProfit >= entry) {
      takeProfit = entry - currentAtr * 3;
    }
  }

  const risk = Math.abs(entry - stopLoss);
  const reward = Math.abs(takeProfit - entry);
  const riskReward = risk > 0 ? reward / risk : 0;

  if (riskReward < 1.5) {
    return {
      symbol,
      timeframe,
      signal: "NO SIGNAL",
      price,
      trend,
      pullback,
      pullbackDirection,
      confirmation:
        confirmation + " Risk/reward below 1.5.",
      rsi: currentRsi,
      atr: currentAtr,
      entry: null,
      stopLoss: null,
      takeProfit: null,
      riskReward: Number(riskReward.toFixed(2)),
      structure
    };
  }

  return {
    symbol,
    timeframe,
    signal,
    price,
    trend,
    pullback,
    pullbackDirection,
    confirmation,
    rsi: currentRsi,
    atr: currentAtr,
    entry,
    stopLoss,
    takeProfit,
    riskReward: Number(riskReward.toFixed(2)),
    structure
  };
}

function formatSignal(result) {
  const rr =
    result.riskReward !== null
      ? `1:${result.riskReward}`
      : "N/A";

  return `📊 ${result.symbol} ${result.timeframe}

SIGNAL: ${result.signal}

Trend: ${result.trend}
Pullback: ${result.pullback}
Structure: ${result.structure}
RSI: ${result.rsi}

${result.signal !== "NO SIGNAL"
  ? `ENTRY: ${result.entry}
STOP LOSS: ${result.stopLoss}
TAKE PROFIT: ${result.takeProfit}
RISK/REWARD: ${rr}`
  : `Reason:
${result.confirmation}`}

Confirmation:
${result.confirmation}`;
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
