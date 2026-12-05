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
      const symbol = normalizeSymbol(
        url.searchParams.get("symbol") || "BTCUSD"
      );

      const tf = (
        url.searchParams.get("tf") || "1H"
      ).toUpperCase();

      try {
        const candles = await getCandles(symbol, tf);
        const result = calculateSignal(candles, symbol, tf);

        return Response.json(result);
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

function calculateSignal(candles, symbol, timeframe) {
  if (candles.length < 220) {
    throw new Error(
      `Not enough candles for ${symbol} ${timeframe}. ` +
      `Need at least 220, received ${candles.length}.`
    );
  }

  const closes = candles.map(c => c.close);

  const ema20 = ema(closes, 20);
  const ema50 = ema(closes, 50);
  const ema200 = ema(closes, 200);
  const rsiValues = rsi(closes, 14);
  const atrValues = atr(candles, 14);

  const i = candles.length - 1;

  const price = closes[i];
  const e20 = ema20[i];
  const e50 = ema50[i];
  const e200 = ema200[i];
  const currentRsi = rsiValues[i];
  const currentAtr = atrValues[i];

  const structure = detectStructure(candles);

  let trend = "NEUTRAL";

  if (
    price > e20 &&
    e20 > e50 &&
    e50 > e200 &&
    structure.direction === "BULLISH"
  ) {
    trend = "BULLISH";
  }

  if (
    price < e20 &&
    e20 < e50 &&
    e50 < e200 &&
    structure.direction === "BEARISH"
  ) {
    trend = "BEARISH";
  }

  const pullback = detectPullback(
    candles,
    trend,
    e20,
    e50
  );

  const confirmation = confirmPullbackEnd(
    candles,
    trend,
    pullback,
    currentRsi,
    currentAtr
  );

  let signal = "NO SIGNAL";
  let entry = null;
  let stopLoss = null;
  let takeProfit = null;
  let riskReward = null;

  if (confirmation.confirmed) {
    entry = price;

    if (trend === "BULLISH") {
      stopLoss =
        pullback.swingLow -
        currentAtr * 0.25;

      const resistance =
        findResistance(candles, price);

      takeProfit =
        resistance !== null
          ? resistance
          : price + currentAtr * 3;

      if (takeProfit > entry) {
        riskReward =
          (takeProfit - entry) /
          (entry - stopLoss);

        if (riskReward >= 1.5) {
          signal = "BUY";
        } else {
          entry = null;
          stopLoss = null;
          takeProfit = null;
          riskReward = null;
        }
      }
    }

    if (trend === "BEARISH") {
      stopLoss =
        pullback.swingHigh +
        currentAtr * 0.25;

      const support =
        findSupport(candles, price);

      takeProfit =
        support !== null
          ? support
          : price - currentAtr * 3;

      if (takeProfit < entry) {
        riskReward =
          (entry - takeProfit) /
          (stopLoss - entry);

        if (riskReward >= 1.5) {
          signal = "SELL";
        } else {
          entry = null;
          stopLoss = null;
          takeProfit = null;
          riskReward = null;
        }
      }
    }
  }

  return {
    symbol,
    timeframe,
    signal,
    price,
    trend,
    pullback: pullback.status,
    pullbackDirection: pullback.direction,
    confirmation: confirmation.reason,
    rsi: round(currentRsi),
    atr: round(currentAtr),
    entry: round(entry),
    stopLoss: round(stopLoss),
    takeProfit: round(takeProfit),
    riskReward: riskReward
      ? round(riskReward)
      : null,
    structure: structure.direction
  };
}

function detectStructure(candles) {
  const i = candles.length - 1;

  const highs = candles.map(c => c.high);
  const lows = candles.map(c => c.low);

  const recentHigh = Math.max(
    ...highs.slice(Math.max(0, i - 20), i)
  );

  const previousHigh = Math.max(
    ...highs.slice(Math.max(0, i - 40), i - 20)
  );

  const recentLow = Math.min(
    ...lows.slice(Math.max(0, i - 20), i)
  );

  const previousLow = Math.min(
    ...lows.slice(Math.max(0, i - 40), i - 20)
  );

  if (
    recentHigh > previousHigh &&
    recentLow > previousLow
  ) {
    return { direction: "BULLISH" };
  }

  if (
    recentHigh < previousHigh &&
    recentLow < previousLow
  ) {
    return { direction: "BEARISH" };
  }

  return { direction: "NEUTRAL" };
}

function detectPullback(candles, trend, e20, e50) {
  const i = candles.length - 1;

  if (trend === "BULLISH") {
    let touched = false;

    for (
      let x = Math.max(0, i - 8);
      x < i;
      x++
    ) {
      if (
        candles[x].low <= e20 ||
        candles[x].low <= e50
      ) {
        touched = true;
        break;
      }
    }

    if (touched) {
      const swingLow = Math.min(
        ...candles
          .slice(Math.max(0, i - 10), i)
          .map(c => c.low)
      );

      return {
        status: "ACTIVE",
        direction: "BULLISH",
        swingLow
      };
    }
  }

  if (trend === "BEARISH") {
    let touched = false;

    for (
      let x = Math.max(0, i - 8);
      x < i;
      x++
    ) {
      if (
        candles[x].high >= e20 ||
        candles[x].high >= e50
      ) {
        touched = true;
        break;
      }
    }

    if (touched) {
      const swingHigh = Math.max(
        ...candles
          .slice(Math.max(0, i - 10), i)
          .map(c => c.high)
      );

      return {
        status: "ACTIVE",
        direction: "BEARISH",
        swingHigh
      };
    }
  }

  return {
    status: "NO CLEAR PULLBACK",
    direction: trend
  };
}

function confirmPullbackEnd(
  candles,
  trend,
  pullback,
  currentRsi,
  currentAtr
) {
  if (pullback.status !== "ACTIVE") {
    return {
      confirmed: false,
      reason: "No active pullback."
    };
  }

  const i = candles.length - 1;
  const current = candles[i];
  const previous = candles[i - 1];

  const body = Math.abs(
    current.close - current.open
  );

  if (body < currentAtr * 0.15) {
    return {
      confirmed: false,
      reason: "Current candle lacks momentum."
    };
  }

  if (trend === "BULLISH") {
    const bullishClose =
      current.close > current.open;

    const breaksPreviousHigh =
      current.close > previous.high;

    if (
      bullishClose &&
      breaksPreviousHigh &&
      currentRsi > 50
    ) {
      return {
        confirmed: true,
        reason:
          "Bullish rejection + break of previous high + RSI confirmation."
      };
    }
  }

  if (trend === "BEARISH") {
    const bearishClose =
      current.close < current.open;

    const breaksPreviousLow =
      current.close < previous.low;

    if (
      bearishClose &&
      breaksPreviousLow &&
      currentRsi < 50
    ) {
      return {
        confirmed: true,
        reason:
          "Bearish rejection + break of previous low + RSI confirmation."
      };
    }
  }

  return {
    confirmed: false,
    reason: "Pullback has not confirmed its end."
  };
}

function findResistance(candles, price) {
  const levels = [];

  for (let i = 2; i < candles.length - 2; i++) {
    if (
      candles[i].high > candles[i - 1].high &&
      candles[i].high > candles[i + 1].high &&
      candles[i].high > price
    ) {
      levels.push(candles[i].high);
    }
  }

  if (!levels.length) return null;

  return Math.min(...levels);
}

function findSupport(candles, price) {
  const levels = [];

  for (let i = 2; i < candles.length - 2; i++) {
    if (
      candles[i].low < candles[i - 1].low &&
      candles[i].low < candles[i + 1].low &&
      candles[i].low < price
    ) {
      levels.push(candles[i].low);
    }
  }

  if (!levels.length) return null;

  return Math.max(...levels);
}

function ema(values, period) {
  const result = new Array(values.length).fill(null);

  if (values.length < period) return result;

  let sum = 0;

  for (let i = 0; i < period; i++) {
    sum += values[i];
  }

  let previous = sum / period;
  result[period - 1] = previous;

  const multiplier = 2 / (period + 1);

  for (let i = period; i < values.length; i++) {
    previous =
      (values[i] - previous) * multiplier +
      previous;

    result[i] = previous;
  }

  return result;
}

function rsi(values, period) {
  const result = new Array(values.length).fill(null);

  if (values.length <= period) return result;

  let gain = 0;
  let loss = 0;

  for (let i = 1; i <= period; i++) {
    const change = values[i] - values[i - 1];

    if (change >= 0) {
      gain += change;
    } else {
      loss -= change;
    }
  }

  gain /= period;
  loss /= period;

  result[period] =
    loss === 0
      ? 100
      : 100 - 100 / (1 + gain / loss);

  for (let i = period + 1; i < values.length; i++) {
    const change = values[i] - values[i - 1];

    const currentGain =
      change > 0 ? change : 0;

    const currentLoss =
      change < 0 ? -change : 0;

    gain =
      (gain * (period - 1) + currentGain) /
      period;

    loss =
      (loss * (period - 1) + currentLoss) /
      period;

    result[i] =
      loss === 0
        ? 100
        : 100 - 100 / (1 + gain / loss);
  }

  return result;
}

function atr(candles, period) {
  const tr = new Array(candles.length).fill(null);
  const result = new Array(candles.length).fill(null);

  for (let i = 1; i < candles.length; i++) {
    const high = candles[i].high;
    const low = candles[i].low;
    const previousClose = candles[i - 1].close;

    tr[i] = Math.max(
      high - low,
      Math.abs(high - previousClose),
      Math.abs(low - previousClose)
    );
  }

  if (candles.length <= period) return result;

  let sum = 0;

  for (let i = 1; i <= period; i++) {
    sum += tr[i];
  }

  let value = sum / period;
  result[period] = value;

  for (let i = period + 1; i < candles.length; i++) {
    value =
      (value * (period - 1) + tr[i]) /
      period;

    result[i] = value;
  }

  return result;
}

function round(value) {
  if (value === null || value === undefined) {
    return null;
  }

  return Number(value.toFixed(6));
}

function toYahooSymbol(symbol) {
  const s = normalizeSymbol(symbol);

  if (/^[A-Z]{3,5}USD$/.test(s)) {
    const base = s.replace("USD", "");

    if (CRYPTO.has(base)) {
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
