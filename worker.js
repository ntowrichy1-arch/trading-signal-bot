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
          Math.max(Number(url.searchParams.get("bars") || 300), 230),
          500
        );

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

        const bars = Math.min(
          Math.max(Number(url.searchParams.get("bars") || 300), 230),
          500
        );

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
