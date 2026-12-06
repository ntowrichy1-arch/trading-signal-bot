const TELEGRAM_API = "https://api.telegram.org";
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
    noSignal: 0,
    confirmationDetails: [],
    aoDetails: [],
    breakoutPassed: 0,
    candleStrengthPassed: 0,
    aoMomentumPassed: 0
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
    const r = calculateSignal(history, "BACKTEST", tf);

    if (!r) continue;

    if (r.trend === "BULLISH") stats.trendBullish++;
    if (r.trend === "BEARISH") stats.trendBearish++;

    if (r.pullback === "ACTIVE") {
      stats.pullbackActive++;
    }

    if (r.signal === "BUY" || r.signal === "SELL") {
      stats.confirmations++;
    }

    if (
      r.trend === "BULLISH" &&
      r.pullback === "ACTIVE"
    ) {
      const current = history[history.length - 1];
      const previousCandles = history.slice(-8, -1);

      const pullbackHigh = Math.max(
        ...previousCandles.map(c => c.high)
      );

      const breakout = current.close > pullbackHigh;

      const body = Math.abs(
        current.close - current.open
      );

      const range = Math.max(
        current.high - current.low,
        0.00000001
      );

      const bodyRatio = body / range;

      if (breakout) stats.breakoutPassed++;
      if (breakout && bodyRatio >= 0.45) {
        stats.candleStrengthPassed++;
      }

      const aoValues = awesomeOscillator(history);
      const currentAo = aoValues[aoValues.length - 1];
      const previousAo = aoValues[aoValues.length - 2];
      const beforePreviousAo = aoValues[aoValues.length - 3];

      const aoMomentum =
        Number.isFinite(currentAo) &&
        Number.isFinite(previousAo) &&
        Number.isFinite(beforePreviousAo) &&
        previousAo <= beforePreviousAo &&
        currentAo > previousAo;

      if (breakout && bodyRatio >= 0.45) {
        stats.aoMomentumPassed++;

        if (!stats.aoDetails) {
          stats.aoDetails = [];
        }

        stats.aoDetails.push({
          candleTime: current.time,
          currentAo,
          previousAo,
          beforePreviousAo,
          aoMomentum
        });
      }
    }

    if (
      r.trend === "BEARISH" &&
      r.pullback === "ACTIVE"
    ) {
      const current = history[history.length - 1];
      const previousCandles = history.slice(-8, -1);

      const pullbackLow = Math.min(
        ...previousCandles.map(c => c.low)
      );

      const breakout = current.close < pullbackLow;

      const body = Math.abs(
        current.close - current.open
      );

      const range = Math.max(
        current.high - current.low,
        0.00000001
      );

      const bodyRatio = body / range;

      if (breakout) stats.breakoutPassed++;
      if (breakout && bodyRatio >= 0.45) {
        stats.candleStrengthPassed++;
      }

      const aoValues = awesomeOscillator(history);
      const currentAo = aoValues[aoValues.length - 1];
      const previousAo = aoValues[aoValues.length - 2];
      const beforePreviousAo = aoValues[aoValues.length - 3];

      const aoMomentum =
        Number.isFinite(currentAo) &&
        Number.isFinite(previousAo) &&
        Number.isFinite(beforePreviousAo) &&
        previousAo >= beforePreviousAo &&
        currentAo < previousAo;

      if (breakout && bodyRatio >= 0.45) {
        if (!stats.aoDetails) {
          stats.aoDetails = [];
        }

        stats.aoDetails.push({
          candleTime: current.time,
          currentAo,
          previousAo,
          beforePreviousAo,
          aoMomentum
        });

        if (aoMomentum) {
          stats.aoMomentumPassed++;
        }
      }
    }

    if (r.signal === "BUY") stats.buySignals++;
    else if (r.signal === "SELL") stats.sellSignals++;
    else stats.noSignal++;

    if (r.signal === "BUY" || r.signal === "SELL") {
      stats.confirmationDetails.push({
        candleTime: history[history.length - 1].time,
        signal: r.signal,
        price: r.price,
        trend: r.trend,
        pullback: r.pullback,
        pullbackDirection: r.pullbackDirection,
        rsi: r.rsi,
        atr: r.atr,
        entry: r.entry,
        stopLoss: r.stopLoss,
        structure: r.structure,
        confirmation: r.confirmation
      });
    }

    if (
      r.confirmation &&
      r.confirmation.includes("Risk/reward below 1.25.")
    ) {
      stats.rrRejected++;
    }
  }

  return stats;
}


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

    if (change >= 0) gains += change;
    else losses += Math.abs(change);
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

    if (avgLoss === 0) result[i] = 100;
    else {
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

function awesomeOscillator(candles) {
  const medianPrices = candles.map(
    c => (c.high + c.low) / 2
  );

  const fast = [];
  const slow = [];
  const ao = [];

  for (let i = 0; i < medianPrices.length; i++) {
    if (i >= 4) {
      let sum = 0;
      for (let j = i - 4; j <= i; j++) {
        sum += medianPrices[j];
      }
      fast[i] = sum / 5;
    }

    if (i >= 33) {
      let sum = 0;
      for (let j = i - 33; j <= i; j++) {
        sum += medianPrices[j];
      }
      slow[i] = sum / 34;
    }

    if (Number.isFinite(fast[i]) && Number.isFinite(slow[i])) {
      ao[i] = fast[i] - slow[i];
    }
  }

  return ao;
}

function fibonacciRetracement(candles, lookback = 20) {
  const recent = candles.slice(-lookback);

  if (recent.length < 2) {
    return null;
  }

  let high = -Infinity;
  let low = Infinity;
  let highIndex = -1;
  let lowIndex = -1;

  for (let i = 0; i < recent.length; i++) {
    const c = recent[i];

    if (c.high > high) {
      high = c.high;
      highIndex = i;
    }

    if (c.low < low) {
      low = c.low;
      lowIndex = i;
    }
  }

  const range = high - low;

  if (
    !Number.isFinite(range) ||
    range <= 0 ||
    highIndex === lowIndex
  ) {
    return null;
  }

  if (lowIndex < highIndex) {
    return {
      direction: "BULLISH",
      high,
      low,
      level382: high - range * 0.382,
      level500: high - range * 0.500,
      level618: high - range * 0.618
    };
  }

  return {
    direction: "BEARISH",
    high,
    low,
    level382: low + range * 0.382,
    level500: low + range * 0.500,
    level618: low + range * 0.618
  };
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

function detectPullbackStructure(candles, trend, lookback = 8) {
  const windowSize = Math.max(lookback, 24);

  if (!candles || candles.length < windowSize + 5) {
    return {
      active: false,
      direction: null,
      high: null,
      low: null
    };
  }

  // Exclude the current candle so the breakout candle
  // cannot redefine the pullback structure.
  const history = candles.slice(-(windowSize + 1), -1);

  const atrValues = atr(candles.slice(0, -1), 14);
  const currentAtr = atrValues[atrValues.length - 1];

  if (!Number.isFinite(currentAtr) || currentAtr <= 0) {
    return {
      active: false,
      direction: null,
      high: null,
      low: null
    };
  }

  const pivotStrength = 2;

  function isPivotHigh(i) {
    if (i < pivotStrength || i >= history.length - pivotStrength) {
      return false;
    }

    for (let j = 1; j <= pivotStrength; j++) {
      if (
        history[i].high <= history[i - j].high ||
        history[i].high <= history[i + j].high
      ) {
        return false;
      }
    }

    return true;
  }

  function isPivotLow(i) {
    if (i < pivotStrength || i >= history.length - pivotStrength) {
      return false;
    }

    for (let j = 1; j <= pivotStrength; j++) {
      if (
        history[i].low >= history[i - j].low ||
        history[i].low >= history[i + j].low
      ) {
        return false;
      }
    }

    return true;
  }

  if (trend === "BEARISH") {
    // Bearish pullback:
    // swing high -> higher low -> bearish break.
    for (
      let lowIndex = history.length - pivotStrength - 1;
      lowIndex >= pivotStrength;
      lowIndex--
    ) {
      if (!isPivotLow(lowIndex)) continue;

      let highIndex = -1;

      for (let i = lowIndex - 1; i >= pivotStrength; i--) {
        if (isPivotHigh(i)) {
          highIndex = i;
          break;
        }
      }

      if (highIndex === -1) continue;

      const pullbackHigh = history[highIndex].high;
      const pullbackLow = history[lowIndex].low;

      if (pullbackHigh - pullbackLow < currentAtr * 0.5) {
        continue;
      }

      const priorWindowStart = Math.max(0, highIndex - 5);

      const priorLow = Math.min(
        ...history
          .slice(priorWindowStart, highIndex)
          .map(c => c.low)
      );

      if (pullbackLow <= priorLow) continue;

      return {
        active: true,
        direction: "BEARISH",
        high: pullbackHigh,
        low: pullbackLow
      };
    }
  }

  if (trend === "BULLISH") {
    // Bullish pullback:
    // swing low -> lower high -> bullish break.
    for (
      let highIndex = history.length - pivotStrength - 1;
      highIndex >= pivotStrength;
      highIndex--
    ) {
      if (!isPivotHigh(highIndex)) continue;

      let lowIndex = -1;

      for (let i = highIndex - 1; i >= pivotStrength; i--) {
        if (isPivotLow(i)) {
          lowIndex = i;
          break;
        }
      }

      if (lowIndex === -1) continue;

      const pullbackHigh = history[highIndex].high;
      const pullbackLow = history[lowIndex].low;

      if (pullbackHigh - pullbackLow < currentAtr * 0.5) {
        continue;
      }

      const priorWindowStart = Math.max(0, lowIndex - 5);

      const priorHigh = Math.max(
        ...history
          .slice(priorWindowStart, lowIndex)
          .map(c => c.high)
      );

      if (pullbackHigh >= priorHigh) continue;

      return {
        active: true,
        direction: "BULLISH",
        high: pullbackHigh,
        low: pullbackLow
      };
    }
  }

  return {
    active: false,
    direction: null,
    high: null,
    low: null
  };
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

  const e13Values = ema(candles, 13);
  const e13 = e13Values[e13Values.length - 1];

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
  const pullbackStructure = detectPullbackStructure(
    candles,
    trend,
    8
  );

  const pullbackLow =
    pullbackStructure?.low ??
    Math.min(...recent.slice(0, -1).map(c => c.low));

  const pullbackHigh =
    pullbackStructure?.high ??
    Math.max(...recent.slice(0, -1).map(c => c.high));

  let pullback = "NONE";
  let pullbackDirection = null;

  if (pullbackStructure?.active) {
    pullback = "ACTIVE";
    pullbackDirection = pullbackStructure.direction;
  }

  const current = candles[candles.length - 1];
  const previous = candles[candles.length - 2];

  const body = Math.abs(current.close - current.open);
  const range = Math.max(
    current.high - current.low,
    0.00000001
  );

  const bodyRatio = body / range;

  const aoValues = awesomeOscillator(candles);
  const currentAo = aoValues[aoValues.length - 1];
  const previousAo = aoValues[aoValues.length - 2];
  const beforePreviousAo = aoValues[aoValues.length - 3];

  let signal = "NO SIGNAL";
  let confirmation = "Pullback has not confirmed its end.";

  if (trend === "BULLISH" && pullback === "ACTIVE") {
    const breakout = current.close > pullbackHigh;
    const ema13Confirmation = current.close > e13;

    const momentum =
      current.close > current.open &&
      bodyRatio >= 0.45;

    if (breakout && ema13Confirmation && momentum) {
      signal = "BUY";
      confirmation =
        "Bullish pullback ended with structure break and momentum confirmation.";
    }
  }

  if (trend === "BEARISH" && pullback === "ACTIVE") {
    const breakout = current.close < pullbackLow;
    const ema13Confirmation = current.close < e13;

    const momentum =
      current.close < current.open &&
      bodyRatio >= 0.45;

    if (breakout && ema13Confirmation && momentum) {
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
      pullbackHigh,
      pullbackLow,
      structure
    };
  }

  const entry = price;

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
    pullbackHigh,
    pullbackLow,
    structure
  };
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

  let setupLocked = false;
  let lockedPullbackHigh = null;
  let lockedPullbackLow = null;

  for (let i = 220; i < data.length - 10; i++) {
    const history = data.slice(0, i + 1);
    const result = calculateSignal(history, "BACKTEST", tf);

    if (!result) continue;

    if (setupLocked && result.pullback === "NONE") {
      setupLocked = false;
      lockedPullbackHigh = null;
      lockedPullbackLow = null;
    }

    if (
      setupLocked &&
      result.pullback === "ACTIVE" &&
      Number.isFinite(result.pullbackHigh) &&
      Number.isFinite(result.pullbackLow)
    ) {
      const samePullback =
        Number.isFinite(lockedPullbackHigh) &&
        Number.isFinite(lockedPullbackLow) &&
        Math.abs(result.pullbackHigh - lockedPullbackHigh) < result.atr * 0.25 &&
        Math.abs(result.pullbackLow - lockedPullbackLow) < result.atr * 0.25;

      if (!samePullback) {
        setupLocked = false;
      }
    }

    if (!["BUY", "SELL"].includes(result.signal)) {
      continue;
    }

    if (setupLocked) continue;

    const entry = result.entry;

    if (!Number.isFinite(entry)) {
      continue;
    }

    setupLocked = true;
    lockedPullbackHigh = result.pullbackHigh;
    lockedPullbackLow = result.pullbackLow;

    const movement = {};

    for (const barsAhead of [1, 3, 5, 10]) {
      const candle = data[i + barsAhead];

      if (!candle) continue;

      const favorable =
        result.signal === "BUY"
          ? candle.close - entry
          : entry - candle.close;

      const adverse =
        result.signal === "BUY"
          ? entry - candle.close
          : candle.close - entry;

      movement[`bars${barsAhead}`] = {
        price: candle.close,
        favorableMove: favorable,
        adverseMove: adverse,
        favorablePercent: Number(
          ((favorable / entry) * 100).toFixed(4)
        ),
        adversePercent: Number(
          ((adverse / entry) * 100).toFixed(4)
        )
      };
    }

    let maxFavorable = 0;
    let maxAdverse = 0;

    for (let j = i + 1; j < data.length; j++) {
      const c = data[j];

      const favorable =
        result.signal === "BUY"
          ? c.high - entry
          : entry - c.low;

      const adverse =
        result.signal === "BUY"
          ? entry - c.low
          : c.high - entry;

      maxFavorable = Math.max(maxFavorable, favorable);
      maxAdverse = Math.max(maxAdverse, adverse);

      if (j >= i + 10) break;
    }

    trades.push({
      signal: result.signal,
      entry,
      signalTime: data[i].time,
      movement,
      maxFavorable,
      maxAdverse,
      maxFavorablePercent: Number(
        ((maxFavorable / entry) * 100).toFixed(4)
      ),
      maxAdversePercent: Number(
        ((maxAdverse / entry) * 100).toFixed(4)
      )
    });
  }

  const buys = trades.filter(t => t.signal === "BUY").length;
  const sells = trades.filter(t => t.signal === "SELL").length;

  return {
    candlesTested: data.length,
    trades: trades.length,
    buys,
    sells,
    trades
  };
}

export default {
  async scheduled(event, env, ctx) {
    await runAutomaticScan(env);
  },

  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === "/diagnose") {
      try {
        const symbol = url.searchParams.get("symbol");
        const tf = url.searchParams.get("tf") || "1H";
        const bars = Math.max(Number(url.searchParams.get("bars") || 300), 230);

        if (!symbol) {
          return new Response(
            JSON.stringify({ error: "Missing symbol" }),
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
          JSON.stringify({ error: err.message }),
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

        const tf = (
          url.searchParams.get("tf") || "1H"
        ).toUpperCase();

        const bars = Math.max(Number(url.searchParams.get("bars") || 300), 230);

        if (!symbol) {
          return new Response(
            JSON.stringify({
              error:
                "Missing symbol. Example: /backtest?symbol=BTCUSD&tf=1H"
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
          JSON.stringify({ error: err.message }),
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

        return new Response(
          JSON.stringify({
            symbol,
            timeframe: tf,
            candles: candles.length,
            latest: candles[candles.length - 1]
          }),
          {
            headers: { "Content-Type": "application/json" }
          }
        );
      } catch (error) {
        return new Response(
          JSON.stringify({ error: error.message }),
          {
            status: 500,
            headers: { "Content-Type": "application/json" }
          }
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

        const result = calculateSignal(
          candles,
          symbol,
          tf
        );

        return new Response(
          JSON.stringify(result),
          {
            headers: {
              "Content-Type": "application/json"
            }
          }
        );
      } catch (error) {
        return new Response(
          JSON.stringify({
            stage: "calculateSignal",
            error: error.message,
            stack: error.stack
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

    return new Response("Not Found", { status: 404 });
  }
};


async function getActiveWatches(env) {
  const result = await env.DB
    .prepare(
      `SELECT id, chat_id, symbol, timeframe, mode,
              last_signal, last_signal_candle
       FROM watches
       WHERE active = 1
       ORDER BY id`
    )
    .all();

  return result.results || [];
}

async function saveWatch(env, chatId, symbol, timeframe, mode) {
  const existing = await env.DB
    .prepare(
      `SELECT id
       FROM watches
       WHERE chat_id = ? AND symbol = ? AND timeframe = ?
       LIMIT 1`
    )
    .bind(String(chatId), symbol, timeframe)
    .first();

  if (existing?.id) {
    await env.DB
      .prepare(
        `UPDATE watches
         SET active = 1, mode = ?
         WHERE id = ?`
      )
      .bind(mode, existing.id)
      .run();

    return;
  }

  await env.DB
    .prepare(
      `INSERT INTO watches
       (chat_id, symbol, timeframe, mode, active, created_at)
       VALUES (?, ?, ?, ?, 1, ?)`
    )
    .bind(
      String(chatId),
      symbol,
      timeframe,
      mode,
      Math.floor(Date.now() / 1000)
    )
    .run();
}

async function stopWatch(env, chatId, symbol) {
  const result = await env.DB
    .prepare(
      `UPDATE watches
       SET active = 0
       WHERE chat_id = ? AND symbol = ? AND active = 1`
    )
    .bind(String(chatId), symbol)
    .run();

  return result.meta?.changes || 0;
}

async function getWatchList(env, chatId) {
  const result = await env.DB
    .prepare(
      `SELECT symbol, timeframe, mode
       FROM watches
       WHERE chat_id = ? AND active = 1
       ORDER BY symbol, timeframe`
    )
    .bind(String(chatId))
    .all();

  return result.results || [];
}

async function runAutomaticScan(env) {
  const watches = await getActiveWatches(env);

  for (const watch of watches) {
    const symbol = watch.symbol;
    const timeframe = watch.timeframe;
    const chatId = watch.chat_id;

    try {
      const candles = await getCandles(symbol, timeframe);
      const result = calculateSignal(candles, symbol, timeframe);

      if (!result) {
        continue;
      }

      // A pullback ending creates the opportunity to unlock
      // a future signal from a new setup.
      if (
        watch.last_signal &&
        result.pullback === "NONE"
      ) {
        await env.DB
          .prepare(
            `UPDATE watches
             SET last_signal = NULL,
                 last_signal_candle = NULL
             WHERE id = ?`
          )
          .bind(watch.id)
          .run();

        continue;
      }

      if (!["BUY", "SELL"].includes(result.signal)) {
        continue;
      }

      const signalCandle =
        candles[candles.length - 1]?.time ?? null;

      // Prevent the same setup from generating repeated alerts.
      if (
        watch.last_signal === result.signal &&
        watch.last_signal_candle === signalCandle
      ) {
        continue;
      }

      if (watch.last_signal === result.signal) {
        continue;
      }

      const text =
        `🚨 TRADING SIGNAL\n\n` +
        `Asset: ${symbol}\n` +
        `Timeframe: ${timeframe}\n` +
        `Signal: ${result.signal}\n` +
        `Price: ${result.price}\n` +
        `Entry: ${result.entry}\n` +
        `Trend: ${result.trend}\n` +
        `Pullback: ${result.pullback}\n` +
        `Confirmation: ${result.confirmation}\n` +
        `Structure: ${result.structure}`;

      await sendTelegram(chatId, text, env);

      await env.DB
        .prepare(
          `UPDATE watches
           SET last_signal = ?,
               last_signal_candle = ?
           WHERE id = ?`
        )
        .bind(result.signal, signalCandle, watch.id)
        .run();
    } catch (error) {
      console.error(
        `Automatic scan failed for ${symbol} ${timeframe}: ${error.message}`
      );
    }
  }
}
async function handleTelegram(update, env) {
  const msg = update.message;

  if (!msg?.chat?.id || !msg.text) return;

  const chatId = msg.chat.id;
  const text = msg.text.trim();

  if (text === "/start" || text === "/help") {
    await sendTelegram(chatId, `🤖 TRADING SIGNAL BOT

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

The bot will only issue a BUY or SELL when the strategy conditions are confirmed.`, env);
    return;
  }

  const watchMatch = text.match(
    /^watch\s+([A-Za-z0-9._/-]+)(?:\s+(5M|15M|30M|1H|2H|4H|1D))?$/i
  );

  if (watchMatch) {
    const symbol = normalizeSymbol(watchMatch[1]);
    const timeframe = (watchMatch[2] || "1H").toUpperCase();

    try {
      await saveWatch(env, chatId, symbol, timeframe, "WATCH");

      await sendTelegram(
        chatId,
        `👁️ WATCH STARTED

Asset: ${symbol}
Timeframe: ${timeframe}

The bot will monitor for a confirmed BUY or SELL setup and alert you automatically.`,
        env
      );
    } catch (error) {
      await sendTelegram(
        chatId,
        `❌ Watch error:
${error.message}`,
        env
      );
    }

    return;
  }

  const stopMatch = text.match(
    /^stop\s+([A-Za-z0-9._/-]+)$/i
  );

  if (stopMatch) {
    const symbol = normalizeSymbol(stopMatch[1]);

    try {
      const changes = await stopWatch(env, chatId, symbol);

      await sendTelegram(
        chatId,
        changes
          ? `🛑 WATCH STOPPED\n\nAsset: ${symbol}`
          : `ℹ️ No active watch found for ${symbol}.`,
        env
      );
    } catch (error) {
      await sendTelegram(
        chatId,
        `❌ Stop error:
${error.message}`,
        env
      );
    }

    return;
  }

  if (/^watchlist$/i.test(text)) {
    try {
      const watches = await getWatchList(env, chatId);

      if (!watches.length) {
        await sendTelegram(
          chatId,
          "📋 WATCHLIST\n\nNo active watches.",
          env
        );
        return;
      }

      const lines = watches.map(
        (watch, index) =>
          `${index + 1}. ${watch.symbol} — ${watch.timeframe}`
      );

      await sendTelegram(
        chatId,
        `📋 WATCHLIST\n\n${lines.join("\n")}`,
        env
      );
    } catch (error) {
      await sendTelegram(
        chatId,
        `❌ Watchlist error:
${error.message}`,
        env
      );
    }

    return;
  }

  const signalMatch = text.match(
    /^signal\s+([A-Za-z0-9._/-]+)\s+(5M|15M|30M|1H|2H|4H|1D)$/i
  );

  if (signalMatch) {
    const symbol = normalizeSymbol(signalMatch[1]);
    const timeframe = signalMatch[2].toUpperCase();

    try {
      await saveWatch(env, chatId, symbol, timeframe, "SIGNAL");
      const candles = await getCandles(symbol, timeframe);
      const result = calculateSignal(candles, symbol, timeframe);

      let reply = `📊 ${symbol} — ${timeframe}

Signal: ${result.signal}
Price: ${result.price}
Trend: ${result.trend}
Pullback: ${result.pullback}
Pullback Direction: ${result.pullbackDirection ?? "N/A"}
Confirmation: ${result.confirmation}
RSI: ${Number.isFinite(result.rsi) ? result.rsi.toFixed(2) : "N/A"}
ATR: ${Number.isFinite(result.atr) ? result.atr : "N/A"}
Structure: ${result.structure}`;

      if (result.signal === "BUY" || result.signal === "SELL") {
        reply += `

Entry: ${result.entry}
Entry: ${result.entry}`;
      }

      await sendTelegram(chatId, reply, env);
    } catch (error) {
      await sendTelegram(
        chatId,
        `❌ Analysis error:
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
