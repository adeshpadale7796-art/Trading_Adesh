import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzeCandles, findSignalMarkers, formatPrice } from "../analysis.js";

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

test("waits when there are not enough closed candles", () => {
  assert.equal(analyzeCandles(makeCandles(11)).action, "WAIT");
});

test("flags a bullish liquidity sweep followed by a confirmed structure break", () => {
  const candles = makeCandles(35);
  candles[20] = { ...candles[20], low: 95, close: 99, open: 100, high: 101 };
  candles[25] = { ...candles[25], high: 105, close: 100, open: 100 };
  candles[30] = { ...candles[30], low: 94, close: 98, open: 100, high: 101 };
  candles[33] = { ...candles[33], close: 100, open: 99, high: 101, low: 98 };
  candles[34] = { ...candles[34], close: 106, open: 100, high: 107, low: 99 };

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

test("rejects malformed candles and formats displayed prices", () => {
  assert.throws(() => analyzeCandles([{ time: NaN }]), /valid OHLC/);
  assert.equal(formatPrice(67432.1), "67,432.10");
});
