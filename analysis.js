const SWING_DEPTH = 2;
const SWEEP_LOOKBACK = 8;
const PIVOT_LOOKBACK = 48;
export const MIN_REWARD_RISK_OPTIONS = Object.freeze([1, 1.5, 2]);
export const DEFAULT_MIN_REWARD_RISK = 2;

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
    if (swept) return { candle, swing, index };
  }
  return null;
}

function hasFairValueGap(candles, direction) {
  return findFairValueGap(candles, direction) !== null;
}

function latestFairValueGap(candles) {
  const bullish = findFairValueGap(candles, "BUY");
  const bearish = findFairValueGap(candles, "SELL");
  if (!bullish) return bearish;
  if (!bearish) return bullish;
  return bullish.time > bearish.time ? bullish : bearish;
}

function findFairValueGap(candles, direction) {
  if (candles.length < 3) return null;
  const firstMiddle = Math.max(1, candles.length - 24);
  for (let middleIndex = candles.length - 2; middleIndex >= firstMiddle; middleIndex -= 1) {
    const older = candles[middleIndex - 1];
    const latest = candles[middleIndex + 1];
    const bullishGap = direction === "BUY" && latest.low > older.high;
    const bearishGap = direction === "SELL" && latest.high < older.low;
    if (!bullishGap && !bearishGap) continue;
    const zone = bullishGap
      ? { low: older.high, high: latest.low, direction: "bullish" }
      : { low: latest.high, high: older.low, direction: "bearish" };
    const laterCandles = candles.slice(middleIndex + 2);
    const filled = laterCandles.some((candle) =>
      bullishGap ? candle.low <= zone.low : candle.high >= zone.high,
    );
    if (!filled) return { ...zone, time: latest.time };
  }
  return null;
}

function orderBlock(candles, direction, endIndex) {
  if (!direction) return null;
  const firstIndex = Math.max(0, endIndex - 20);
  for (let index = endIndex - 1; index >= firstIndex; index -= 1) {
    const candle = candles[index];
    const opposingCandle = direction === "BUY"
      ? candle.close < candle.open
      : candle.close > candle.open;
    if (!opposingCandle) continue;
    return {
      low: direction === "BUY" ? candle.low : Math.min(candle.open, candle.close),
      high: direction === "BUY" ? Math.max(candle.open, candle.close) : candle.high,
      direction: direction === "BUY" ? "bullish" : "bearish",
      time: candle.time,
    };
  }
  return null;
}

function pivotZone(candles, pivot, type) {
  if (!pivot) return null;
  const candle = candles[pivot.index];
  return type === "supply"
    ? { low: Math.min(candle.open, candle.close), high: candle.high }
    : { low: candle.low, high: Math.max(candle.open, candle.close) };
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

function validateMinimumRewardRisk(value) {
  if (!MIN_REWARD_RISK_OPTIONS.includes(value)) {
    throw new RangeError(`Minimum reward-to-risk must be one of ${MIN_REWARD_RISK_OPTIONS.map((ratio) => `1:${ratio}`).join(", ")}.`);
  }
}

export function analyzeMarketStructure(candles) {
  if (!Array.isArray(candles)) throw new TypeError("Candles must be an array.");
  if (!candles.every(isCandle)) throw new TypeError("Candles must contain valid OHLC prices and timestamps.");
  const empty = {
    trend: "Insufficient data",
    trendDirection: null,
    breakout: "Not confirmed",
    reversal: "Not confirmed",
    liquidity: "No recent swing sweep",
    liquidityEvent: null,
    orderBlock: null,
    fvg: null,
    supply: null,
    demand: null,
  };
  if (candles.length < 12) return empty;

  const lastIndex = candles.length - 1;
  const highPivots = pivots(candles, "high").filter((pivot) => lastIndex - pivot.index <= PIVOT_LOOKBACK);
  const lowPivots = pivots(candles, "low").filter((pivot) => lastIndex - pivot.index <= PIVOT_LOOKBACK);
  const latestHigh = latestBefore(highPivots, lastIndex);
  const latestLow = latestBefore(lowPivots, lastIndex);
  const previousHighs = highPivots.slice(0, -1);
  const previousLows = lowPivots.slice(0, -1);
  let trend = "Range / mixed";
  let trendDirection = null;
  if (previousHighs.length > 0 && previousLows.length > 0 && latestHigh && latestLow) {
    const higherHigh = latestHigh.price > previousHighs[previousHighs.length - 1].price;
    const higherLow = latestLow.price > previousLows[previousLows.length - 1].price;
    const lowerHigh = latestHigh.price < previousHighs[previousHighs.length - 1].price;
    const lowerLow = latestLow.price < previousLows[previousLows.length - 1].price;
    if (higherHigh && higherLow) {
      trend = "Bullish · HH / HL";
      trendDirection = "BUY";
    } else if (lowerHigh && lowerLow) {
      trend = "Bearish · LH / LL";
      trendDirection = "SELL";
    }
  }

  const latest = candles[lastIndex];
  const previous = candles[lastIndex - 1];
  const bullishBreak = latestHigh && previous.close <= latestHigh.price && latest.close > latestHigh.price;
  const bearishBreak = latestLow && previous.close >= latestLow.price && latest.close < latestLow.price;
  const breakoutDirection = bullishBreak ? "BUY" : bearishBreak ? "SELL" : null;
  const breakout = bullishBreak ? "Bullish structure break" : bearishBreak ? "Bearish structure break" : "Not confirmed";
  const reversal = breakoutDirection && trendDirection && breakoutDirection !== trendDirection
    ? `${breakoutDirection === "BUY" ? "Bullish" : "Bearish"} reversal · CHoCH`
    : "Not confirmed";
  const buySweep = detectSweep(candles, lowPivots, highPivots, "BUY");
  const sellSweep = detectSweep(candles, lowPivots, highPivots, "SELL");
  const liquiditySweep = !buySweep ? sellSweep : !sellSweep ? buySweep : buySweep.index > sellSweep.index ? buySweep : sellSweep;
  const liquidity = !liquiditySweep
    ? "No recent swing sweep"
    : `${liquiditySweep === buySweep ? "Sell-side" : "Buy-side"} liquidity swept`;
  return {
    trend,
    trendDirection,
    breakout,
    reversal,
    liquidity,
    liquidityEvent: liquiditySweep
      ? {
          time: liquiditySweep.candle.time,
          price: liquiditySweep.swing.price,
          label: liquiditySweep === buySweep ? "SSL swept" : "BSL swept",
        }
      : null,
    orderBlock: orderBlock(candles, breakoutDirection, lastIndex),
    fvg: latestFairValueGap(candles),
    supply: pivotZone(candles, latestHigh, "supply"),
    demand: pivotZone(candles, latestLow, "demand"),
  };
}

export function analyzeCandles(candles, minimumRewardRisk = DEFAULT_MIN_REWARD_RISK) {
  if (!Array.isArray(candles)) throw new TypeError("Candles must be an array.");
  if (!candles.every(isCandle)) throw new TypeError("Candles must contain valid OHLC prices and timestamps.");
  validateMinimumRewardRisk(minimumRewardRisk);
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
  if (liquidityTarget !== null && Math.abs(liquidityTarget - entry) / risk < minimumRewardRisk) {
    return waitResult([`The nearest opposing liquidity is closer than the minimum 1:${minimumRewardRisk} reward-to-risk; setup skipped.`]);
  }
  const target = liquidityTarget ?? (action === "BUY" ? entry + risk * minimumRewardRisk : entry - risk * minimumRewardRisk);
  const rewardRisk = Math.abs(target - entry) / risk;
  if (!Number.isFinite(rewardRisk) || rewardRisk < minimumRewardRisk) {
    return waitResult([`The calculated target does not meet the minimum 1:${minimumRewardRisk} reward-to-risk; setup skipped.`]);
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

export function findSignalMarkers(candles, minimumRewardRisk = DEFAULT_MIN_REWARD_RISK) {
  if (!Array.isArray(candles)) throw new TypeError("Candles must be an array.");
  validateMinimumRewardRisk(minimumRewardRisk);
  const markers = [];
  for (let end = 12; end <= candles.length; end += 1) {
    const signal = analyzeCandles(candles.slice(0, end), minimumRewardRisk);
    if (signal.action !== "WAIT") {
      const candle = candles[end - 1];
      markers.push({
        action: signal.action,
        time: candle.time,
        price: signal.entry,
        stop: signal.stop,
        target: signal.target,
        rewardRisk: signal.rewardRisk,
      });
    }
  }
  return markers;
}

export function findConceptMarkers(candles) {
  if (!Array.isArray(candles)) throw new TypeError("Candles must be an array.");
  if (!candles.every(isCandle)) throw new TypeError("Candles must contain valid OHLC prices and timestamps.");
  const markers = new Map();
  const priorities = { FVG: 1, DEMAND: 1, SUPPLY: 1, "SSL SWEEP": 2, "BSL SWEEP": 2, BOS: 3 };

  const addMarker = (index, action, condition) => {
    const candle = candles[index];
    const priority = priorities[condition];
    const existing = markers.get(candle.time);
    if (existing && existing.priority >= priority) return;

    const entry = candle.close;
    const buffer = averageRange(candles.slice(Math.max(0, index - 13), index), 13) * 0.1;
    const stop = action === "BUY" ? candle.low - buffer : candle.high + buffer;
    const risk = Math.abs(entry - stop);
    if (risk <= 0 || !Number.isFinite(risk)) return;

    const history = candles.slice(0, index + 1);
    const targetPivots = pivots(history, action === "BUY" ? "high" : "low")
      .filter((pivot) => action === "BUY" ? pivot.price > entry : pivot.price < entry)
      .map((pivot) => pivot.price);
    const target = targetPivots.length > 0
      ? action === "BUY" ? Math.min(...targetPivots) : Math.max(...targetPivots)
      : action === "BUY" ? entry + risk * 2 : entry - risk * 2;

    markers.set(candle.time, {
      priority,
      marker: {
        action,
        condition,
        time: candle.time,
        price: entry,
        stop,
        target,
        rewardRisk: Math.abs(target - entry) / risk,
      },
    });
  };

  for (let end = 12; end <= candles.length; end += 1) {
    const history = candles.slice(0, end);
    const index = end - 1;
    const latest = history[index];
    const previous = history[index - 1];
    const analysis = analyzeMarketStructure(history);

    if (analysis.breakout.startsWith("Bullish")) addMarker(index, "BUY", "BOS");
    else if (analysis.breakout.startsWith("Bearish")) addMarker(index, "SELL", "BOS");

    if (analysis.liquidityEvent) {
      const sweepIndex = history.findIndex((candle) => candle.time === analysis.liquidityEvent.time);
      if (sweepIndex >= 0) {
        const isSellSide = analysis.liquidityEvent.label === "SSL swept";
        addMarker(sweepIndex, isSellSide ? "BUY" : "SELL", isSellSide ? "SSL SWEEP" : "BSL SWEEP");
      }
    }

    if (analysis.fvg?.time === latest.time) {
      addMarker(index, analysis.fvg.direction === "bullish" ? "BUY" : "SELL", "FVG");
    }

    if (analysis.demand &&
      latest.low <= analysis.demand.high &&
      latest.close >= analysis.demand.low &&
      previous.low > analysis.demand.high) {
      addMarker(index, "BUY", "DEMAND");
    }
    if (analysis.supply &&
      latest.high >= analysis.supply.low &&
      latest.close <= analysis.supply.high &&
      previous.high < analysis.supply.low) {
      addMarker(index, "SELL", "SUPPLY");
    }
  }

  return Array.from(markers.values(), ({ marker }) => marker)
    .sort((left, right) => left.time - right.time);
}

export function findNearestLiquidityTarget(candles, entry, action) {
  if (!Array.isArray(candles)) throw new TypeError("Candles must be an array.");
  if (!candles.every(isCandle)) throw new TypeError("Candles must contain valid OHLC prices and timestamps.");
  if (!Number.isFinite(entry)) throw new TypeError("Entry must be a finite price.");
  if (action !== "BUY" && action !== "SELL") throw new RangeError("Action must be BUY or SELL.");

  const lastIndex = candles.length - 1;
  const candidates = pivots(candles, action === "BUY" ? "high" : "low")
    .filter((pivot) =>
      lastIndex - pivot.index <= PIVOT_LOOKBACK &&
      (action === "BUY" ? pivot.price > entry : pivot.price < entry),
    )
    .map((pivot) => pivot.price);
  if (candidates.length === 0) return null;
  return action === "BUY" ? Math.min(...candidates) : Math.max(...candidates);
}

export function selectActiveConceptMarker(candles, markers, contextDirection = null, maxAgeBars = 3) {
  if (!Array.isArray(candles) || !candles.every(isCandle)) {
    throw new TypeError("Candles must contain valid OHLC prices and timestamps.");
  }
  if (!Array.isArray(markers)) throw new TypeError("Markers must be an array.");
  if (contextDirection !== null && contextDirection !== "BUY" && contextDirection !== "SELL") {
    throw new RangeError("Context direction must be BUY, SELL, or null.");
  }
  if (!Number.isInteger(maxAgeBars) || maxAgeBars < 0) {
    throw new RangeError("Maximum marker age must be a non-negative integer.");
  }
  if (candles.length === 0 || markers.length === 0) return null;

  const marker = markers[markers.length - 1];
  const markerIndex = candles.findIndex((candle) => candle.time === marker.time);
  const age = candles.length - 1 - markerIndex;
  if (markerIndex < 0 || age < 0 || age > maxAgeBars) return null;
  if (contextDirection && marker.action !== contextDirection) return null;

  const resolved = candles.slice(markerIndex + 1).some((candle) =>
    marker.action === "BUY"
      ? candle.low <= marker.stop || candle.high >= marker.target
      : candle.high >= marker.stop || candle.low <= marker.target,
  );
  return resolved ? null : marker;
}

export function formatPrice(value) {
  if (!Number.isFinite(value)) return "—";
  return new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}
