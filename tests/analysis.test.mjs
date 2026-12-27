import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzeCandles, analyzeMarketStructure, findConceptMarkers, findNearestLiquidityTarget, findSignalMarkers, formatPrice, selectActiveConceptMarker } from "../analysis.js";

function makeCandles(count) {
  return Array.from({ length: count }, (_, index) => {
    const close = 100 + (index % 2 === 0 ? 0.5 : -0.5);
    return {
      time: index * 60_000,
      open: 100,
      high: close > 100 ? 101 : 100.5,
      low: close < 100 ? 99 : 99.5,
      close,
      volume: 1,
    };
  });
}

function makeBullishStructure() {
  const candles = Array.from({ length: 24 }, (_, index) => ({
    time: index * 60_000,
    open: 100,
    high: 101,
    low: 99,
    close: 100,
    volume: 1,
  }));
  candles[7] = { ...candles[7], high: 105 };
  candles[10] = { ...candles[10], low: 95 };
  candles[15] = { ...candles[15], high: 110 };
  candles[18] = { ...candles[18], low: 98 };
  candles[21] = { ...candles[21], open: 99.5, high: 100, low: 97, close: 99 };
  candles[22] = { ...candles[22], open: 99, high: 101, low: 96, close: 97 };
  candles[23] = { ...candles[23], open: 100, high: 112, low: 100, close: 111 };
  return candles;
}

function makeBullishSignal() {
  const candles = makeCandles(35);
  candles[20] = { ...candles[20], low: 95, close: 99, open: 100, high: 101 };
  candles[25] = { ...candles[25], high: 105, close: 100, open: 100 };
  candles[30] = { ...candles[30], low: 94, close: 98, open: 100, high: 101 };
  candles[33] = { ...candles[33], close: 100, open: 99, high: 101, low: 98 };
  candles[34] = { ...candles[34], close: 106, open: 100, high: 107, low: 99 };
  return candles;
}

test("waits when there are not enough closed candles", () => {
  assert.equal(analyzeCandles(makeCandles(11)).action, "WAIT");
});

test("analyzes higher-timeframe trend, BOS, liquidity sweeps, and zones", () => {
  const candles = makeBullishStructure();
  const analysis = analyzeMarketStructure(candles);

  assert.equal(analysis.trend, "Bullish · HH / HL");
  assert.equal(analysis.trendDirection, "BUY");
  assert.equal(analysis.breakout, "Bullish structure break");
  assert.equal(analysis.liquidity, "Sell-side liquidity swept");
  assert.deepEqual(analysis.liquidityEvent, {
    time: candles[21].time,
    price: 98,
    label: "SSL swept",
  });
  assert.ok(analysis.orderBlock);
  assert.deepEqual(analysis.supply, { low: 100, high: 110 });
  assert.deepEqual(analysis.demand, { low: 98, high: 100 });
});

test("finds the latest unfilled fair-value gap", () => {
  const candles = makeCandles(20);
  candles[17] = { ...candles[17], high: 101 };
  candles[19] = { ...candles[19], open: 104, high: 105, low: 102, close: 103 };

  const analysis = analyzeMarketStructure(candles);

  assert.deepEqual(analysis.fvg, {
    low: 101,
    high: 102,
    direction: "bullish",
    time: candles[19].time,
  });
});

test("creates labeled chart markers from a single SMC condition", () => {
  const breakoutCandles = makeBullishStructure();
  const breakoutMarker = findConceptMarkers(breakoutCandles)
    .find((marker) => marker.time === breakoutCandles[23].time);
  assert.equal(breakoutMarker.action, "BUY");
  assert.equal(breakoutMarker.condition, "BOS");

  const gapCandles = makeCandles(20);
  gapCandles[17] = { ...gapCandles[17], high: 101 };
  gapCandles[19] = { ...gapCandles[19], open: 104, high: 105, low: 102, close: 103 };
  assert.equal(analyzeCandles(gapCandles).action, "WAIT");
  const gapMarker = findConceptMarkers(gapCandles)
    .find((marker) => marker.time === gapCandles[19].time);
  assert.equal(gapMarker.action, "BUY");
  assert.equal(gapMarker.condition, "FVG");
  assert.ok(gapMarker.stop < gapMarker.price);
  assert.ok(gapMarker.target > gapMarker.price);
});

test("uses higher-timeframe swing liquidity as the nearest target", () => {
  const candles = makeBullishStructure();

  assert.equal(findNearestLiquidityTarget(candles, 100, "BUY"), 105);
  assert.equal(findNearestLiquidityTarget(candles, 100, "SELL"), 98);
  assert.equal(findNearestLiquidityTarget([], 100, "BUY"), null);
});

test("keeps only aligned, unresolved markers within the three-candle window", () => {
  const candles = makeCandles(5);
  const marker = {
    action: "BUY",
    time: candles[1].time,
    stop: 90,
    target: 110,
  };

  assert.equal(selectActiveConceptMarker(candles, [marker], "BUY"), marker);
  assert.equal(selectActiveConceptMarker(candles, [marker], "SELL"), null);
  assert.equal(selectActiveConceptMarker(makeCandles(6), [marker], "BUY"), null);

  const reachedTarget = candles.slice(0, 4);
  reachedTarget[3] = { ...reachedTarget[3], high: 111 };
  assert.equal(selectActiveConceptMarker(reachedTarget, [marker], "BUY"), null);
});

test("flags a bullish liquidity sweep followed by a confirmed structure break", () => {
  const candles = makeBullishSignal();

  const signal = analyzeCandles(candles);

  assert.equal(signal.action, "BUY");
  assert.ok(signal.entry > signal.stop);
  assert.ok(signal.target > signal.entry);
  assert.ok(signal.rewardRisk >= 2);
  assert.ok((signal.target - signal.entry) / (signal.entry - signal.stop) >= 2);
  assert.match(signal.reasons[0], /Sell-side liquidity/);
  assert.deepEqual(findSignalMarkers(candles).at(-1), {
    action: "BUY",
    time: candles[34].time,
    price: signal.entry,
    stop: signal.stop,
    target: signal.target,
    rewardRisk: signal.rewardRisk,
  });
});

test("flags a bearish liquidity sweep followed by a confirmed structure break", () => {
  const candles = makeCandles(35);
  candles[20] = { ...candles[20], high: 105, close: 101, open: 100, low: 99 };
  candles[25] = { ...candles[25], low: 95, close: 100, open: 100, high: 101 };
  candles[30] = { ...candles[30], high: 106, close: 102, open: 100, low: 99 };
  candles[33] = { ...candles[33], close: 100, open: 101, high: 102, low: 99 };
  candles[34] = { ...candles[34], close: 94, open: 100, high: 101, low: 93 };

  const signal = analyzeCandles(candles);

  assert.equal(signal.action, "SELL");
  assert.ok(signal.entry < signal.stop);
  assert.ok(signal.target < signal.entry);
  assert.ok(signal.rewardRisk >= 2);
  assert.ok((signal.entry - signal.target) / (signal.stop - signal.entry) >= 2);
  assert.match(signal.reasons[0], /Buy-side liquidity/);
  assert.deepEqual(findSignalMarkers(candles).at(-1), {
    action: "SELL",
    time: candles[34].time,
    price: signal.entry,
    stop: signal.stop,
    target: signal.target,
    rewardRisk: signal.rewardRisk,
  });
});

test("skips a setup when the nearest opposing liquidity is below 1:2 reward-to-risk", () => {
  const candles = makeCandles(35);
  candles[10] = { ...candles[10], high: 110, close: 100, open: 100 };
  candles[20] = { ...candles[20], low: 95, close: 99, open: 100, high: 101 };
  candles[25] = { ...candles[25], high: 105, close: 100, open: 100 };
  candles[30] = { ...candles[30], low: 94, close: 98, open: 100, high: 101 };
  candles[33] = { ...candles[33], close: 100, open: 99, high: 101, low: 98 };
  candles[34] = { ...candles[34], close: 106, open: 100, high: 107, low: 99 };

  const signal = analyzeCandles(candles);

  assert.equal(signal.action, "WAIT");
  assert.match(signal.reasons[0], /closer than the minimum 1:2/);
});

test("supports the selectable 1:1, 1:1.5, and 1:2 minimum reward-to-risk thresholds", () => {
  const candles = makeBullishSignal();

  for (const minimumRewardRisk of [1, 1.5, 2]) {
    const signal = analyzeCandles(candles, minimumRewardRisk);

    assert.equal(signal.action, "BUY");
    assert.equal(signal.rewardRisk, minimumRewardRisk);
    assert.equal(
      findSignalMarkers(candles, minimumRewardRisk).at(-1).rewardRisk,
      minimumRewardRisk,
    );
  }

  assert.throws(() => analyzeCandles(candles, 1.25), RangeError);
  assert.throws(() => findSignalMarkers([], 1.25), RangeError);
});

test("rejects malformed candles and formats displayed prices", () => {
  assert.throws(() => analyzeCandles([{ time: NaN }]), /valid OHLC/);
  assert.equal(formatPrice(67432.1), "67,432.10");
});
