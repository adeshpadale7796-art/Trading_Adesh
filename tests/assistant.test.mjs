import assert from "node:assert/strict";
import { test } from "node:test";
import { describeAnalysis, parseAssistantCommand } from "../assistant.js";

test("parses chart analysis and timeframe commands", () => {
  assert.deepEqual(parseAssistantCommand("analyze 5m"), {
    type: "analyze",
    timeframe: "5m",
  });
  assert.deepEqual(parseAssistantCommand("switch right to 15m"), {
    type: "set-timeframe",
    side: "right",
    timeframe: "15m",
  });
});

test("parses tracking and supported reward-to-risk commands", () => {
  assert.deepEqual(parseAssistantCommand("track 1m"), {
    type: "track",
    timeframe: "1m",
  });
  assert.deepEqual(parseAssistantCommand("stop tracking 1m"), {
    type: "stop-tracking",
    timeframe: "1m",
  });
  assert.deepEqual(parseAssistantCommand("set ratio 1:1.50"), {
    type: "set-risk-reward",
    value: 1.5,
  });
  assert.deepEqual(parseAssistantCommand("set risk/reward 1:1.25"), {
    type: "unsupported-risk-reward",
    value: 1.25,
  });
});

test("summarizes a confirmed live-chart plan with its entry levels", () => {
  const summary = describeAnalysis({
    config: { key: "5m", tier: "entry" },
    candles: [{ time: 0 }],
    analysis: { trend: "Bullish · HH / HL", liquidity: "Sell-side liquidity swept", breakout: "Bullish structure break" },
    signal: { action: "BUY", entry: 100, stop: 98, target: 103, rewardRisk: 1.5 },
  }, 1.5, (value) => value.toFixed(2));

  assert.match(summary, /5m · last closed candle/);
  assert.match(summary, /BUY setup confirmed/);
  assert.match(summary, /Entry 100\.00 · SL 98\.00 · TP 103\.00 · R:R 1:1\.50/);
});
