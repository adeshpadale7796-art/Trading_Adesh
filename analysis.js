const SWING_DEPTH = 2;
const SWEEP_LOOKBACK = 8;
const PIVOT_LOOKBACK = 48;
const MIN_REWARD_RISK = 2;

function isCandle(value) {
  return value &&
    Number.isFinite(value.time) &&
    Number.isFinite(value.open) &&
    Number.isFinite(value.high) &&
    Number.isFinite(value.low) &&
    Number.isFinite(value.close) &&
    value.high >= value.low &&
    value.high >= Math.max(value.open, value.close) &&
    value.low <= Math.min(value.open, value.close);
}

function pivots(candles, field) {
  const result = [];
  for (let index = SWING_DEPTH; index < candles.length - SWING_DEPTH; index += 1) {
    const point = candles[index][field];
    let isPivot = true;
    for (let offset = 1; offset <= SWING_DEPTH; offset += 1) {
      const before = candles[index - offset][field];
      const after = candles[index + offset][field];
      if (field === "high" ? point < before || point <= after : point > before || point >= after) {
        isPivot = false;
        break;
      }
    }
    if (isPivot) result.push({ index, price: point });
  }
  return result;
}

function latestBefore(points, index) {
  for (let pointIndex = points.length - 1; pointIndex >= 0; pointIndex -= 1) {
    if (points[pointIndex].index < index) return points[pointIndex];
  }
  return null;
}

function averageRange(candles, count) {
  const sample = candles.slice(-count);
  return sample.reduce((total, candle) => total + candle.high - candle.low, 0) / sample.length;
}

function detectSweep(candles, swingLows, swingHighs, direction) {
  const lastIndex = candles.length - 1;
  const firstIndex = Math.max(SWING_DEPTH * 2, lastIndex - SWEEP_LOOKBACK);
  for (let index = lastIndex - 1; index >= firstIndex; index -= 1) {
    const candle = candles[index];
    const swing = latestBefore(direction === "BUY" ? swingLows : swingHighs, index - SWING_DEPTH);
    if (!swing || index - swing.index > PIVOT_LOOKBACK) continue;
    const swept = direction === "BUY"
      ? candle.low < swing.price && candle.close > swing.price
      : candle.high > swing.price && candle.close < swing.price;
    if (swept) return { candle, swing };
  }
  return null;
}

function hasFairValueGap(candles, direction) {
  if (candles.length < 3) return false;
  const older = candles[candles.length - 3];
  const latest = candles[candles.length - 1];
  return direction === "BUY" ? latest.low > older.high : latest.high < older.low;
}

function waitResult(reasons) {
  return {
    action: "WAIT",
    summary: "No confirmed sweep-and-break setup on the latest closed candle.",
    entry: null,
    stop: null,
    target: null,
    rewardRisk: null,
    reasons,
  };
}

export function analyzeCandles(candles) {
  if (!Array.isArray(candles)) throw new TypeError("Candles must be an array.");
  if (!candles.every(isCandle)) throw new TypeError("Candles must contain valid OHLC prices and timestamps.");
  if (candles.length < 12) {
    return waitResult(["At least 12 closed candles are needed to assess market structure."]);
  }

  const highPivots = pivots(candles, "high");
  const lowPivots = pivots(candles, "low");
  const lastIndex = candles.length - 1;
  const previous = candles[lastIndex - 1];
  const latest = candles[lastIndex];
  const recentHighs = highPivots.filter((pivot) => lastIndex - pivot.index <= PIVOT_LOOKBACK);
  const recentLows = lowPivots.filter((pivot) => lastIndex - pivot.index <= PIVOT_LOOKBACK);
  const latestHigh = latestBefore(recentHighs, lastIndex);
  const latestLow = latestBefore(recentLows, lastIndex);

  const bullishBreak = latestHigh && previous.close <= latestHigh.price && latest.close > latestHigh.price;
  const bearishBreak = latestLow && previous.close >= latestLow.price && latest.close < latestLow.price;
  if (!bullishBreak && !bearishBreak) {
    return waitResult(["Waiting for a closed candle to break a confirmed swing high or low."]);
  }

  const action = bullishBreak ? "BUY" : "SELL";
  const sweep = detectSweep(candles, recentLows, recentHighs, action);
  if (!sweep) {
    return waitResult([
      `${action === "BUY" ? "Bullish" : "Bearish"} structure break detected; waiting for a recent liquidity sweep.`,
    ]);
  }

  const entry = latest.close;
  const buffer = averageRange(candles.slice(-14, -1), 13) * 0.1;
  const stop = action === "BUY" ? sweep.candle.low - buffer : sweep.candle.high + buffer;
  const risk = Math.abs(entry - stop);
  if (risk <= 0 || !Number.isFinite(risk)) {
    return waitResult(["The setup's risk distance is too small to calculate reference levels."]);
  }
  const opposingTargets = action === "BUY"
    ? recentHighs.filter((pivot) => pivot.price > entry).map((pivot) => pivot.price)
    : recentLows.filter((pivot) => pivot.price < entry).map((pivot) => pivot.price);
  const liquidityTarget = opposingTargets.length > 0
    ? action === "BUY" ? Math.min(...opposingTargets) : Math.max(...opposingTargets)
    : null;
  if (liquidityTarget !== null && Math.abs(liquidityTarget - entry) / risk < MIN_REWARD_RISK) {
    return waitResult(["The nearest opposing liquidity is closer than the minimum 1:2 reward-to-risk; setup skipped."]);
  }
  const target = liquidityTarget ?? (action === "BUY" ? entry + risk * MIN_REWARD_RISK : entry - risk * MIN_REWARD_RISK);
  const rewardRisk = Math.abs(target - entry) / risk;
  if (!Number.isFinite(rewardRisk) || rewardRisk < MIN_REWARD_RISK) {
    return waitResult(["The calculated target does not meet the minimum 1:2 reward-to-risk; setup skipped."]);
  }
  const fvg = hasFairValueGap(candles, action);
  const reasons = [
    `${action === "BUY" ? "Sell-side" : "Buy-side"} liquidity was swept; the candle closed back through the swing.`,
    `${action === "BUY" ? "Bullish" : "Bearish"} break of structure confirmed on a closed candle.`,
    `Target provides ${rewardRisk.toFixed(2)} units of reward per unit of risk (risk:reward 1:${rewardRisk.toFixed(2)}).`,
    fvg
      ? `A ${action === "BUY" ? "bullish" : "bearish"} three-candle fair value gap is present.`
      : "No matching three-candle fair value gap on the latest bar.",
  ];
  return {
    action,
    summary: `${action === "BUY" ? "Bullish" : "Bearish"} sweep-and-break setup confirmed on closed candles.`,
    entry,
    stop,
    target,
    rewardRisk,
    reasons,
  };
}

export function findSignalMarkers(candles) {
  if (!Array.isArray(candles)) throw new TypeError("Candles must be an array.");
  const markers = [];
  for (let end = 12; end <= candles.length; end += 1) {
    const signal = analyzeCandles(candles.slice(0, end));
    if (signal.action !== "WAIT") {
      const candle = candles[end - 1];
      markers.push({
        action: signal.action,
        time: candle.time,
        price: signal.entry,
      });
    }
  }
  return markers;
}

export function formatPrice(value) {
  if (!Number.isFinite(value)) return "—";
  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}
