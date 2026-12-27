const TIMEFRAME_KEYS = ["1D", "4H", "1H", "15m", "5m", "1m"];

function findTimeframe(text) {
  const match = /\b(1d|4h|1h|15m|5m|1m)\b/i.exec(text);
  return match
    ? TIMEFRAME_KEYS.find((timeframe) => timeframe.toLowerCase() === match[1].toLowerCase())
    : null;
}

function formatZone(zone, formatPrice) {
  return zone ? `${formatPrice(zone.low)}–${formatPrice(zone.high)}` : "not identified";
}

export function parseAssistantCommand(input) {
  if (typeof input !== "string") throw new TypeError("Assistant commands must be text.");
  const text = input.trim();
  if (!text) return { type: "empty" };
  if (/^(?:help|commands|\?)$/i.test(text)) return { type: "help" };
  if (/^new\s+chat$/i.test(text)) return { type: "new-chat" };

  const stopTracking = /^(?:stop\s+tracking|untrack)(?:\s+(1d|4h|1h|15m|5m|1m))?$/i.exec(text);
  if (stopTracking) return { type: "stop-tracking", timeframe: findTimeframe(stopTracking[1] || "") };

  const track = /^(?:track|watch|monitor)\s+(1d|4h|1h|15m|5m|1m)$/i.exec(text);
  if (track) return { type: "track", timeframe: findTimeframe(track[1]) };

  const ratio = /^(?:set\s+)?(?:minimum\s+)?(?:ratio|r\s*:\s*r|rr|risk\s*\/?\s*reward)\s*(?:to|=)?\s*1\s*:\s*(\d+(?:\.\d+)?)$/i.exec(text);
  if (ratio) {
    const value = Number(ratio[1]);
    return [1, 1.5, 2].includes(value)
      ? { type: "set-risk-reward", value }
      : { type: "unsupported-risk-reward", value };
  }

  const timeframeChange = /^(?:switch|set|change)\s+(?:(left|right)\s+)?(?:chart\s+|timeframe\s+)?(?:to\s+)?(1d|4h|1h|15m|5m|1m)$/i.exec(text);
  if (timeframeChange) {
    return {
      type: "set-timeframe",
      side: (timeframeChange[1] || "left").toLowerCase(),
      timeframe: findTimeframe(timeframeChange[2]),
    };
  }

  if (/\b(?:analy[sz]e|read|check)\b/i.test(text)) {
    return { type: "analyze", timeframe: findTimeframe(text) };
  }

  return { type: "unknown" };
}

export function describeAnalysis(frame, minimumRewardRisk, formatPrice) {
  if (!frame?.candles?.length) {
    return `${frame?.config.key || "Selected"} Bybit candles are still loading.`;
  }

  const analysis = frame.analysis || {};
  const latest = frame.candles[frame.candles.length - 1];
  const closedAt = new Date(latest.time).toLocaleString();
  const lines = [
    `${frame.config.key} · last closed candle ${closedAt}.`,
    `Trend: ${analysis.trend || "not available"}.`,
    `Liquidity: ${analysis.liquidity || "not available"}.`,
  ];

  if (frame.config.tier === "context") {
    lines.push(
      `Supply: ${formatZone(analysis.supply, formatPrice)} · demand: ${formatZone(analysis.demand, formatPrice)}.`,
      "This timeframe is context; entry signals are evaluated on 5m and 1m.",
    );
  } else if (frame.config.tier === "structure") {
    lines.push(
      `Breakout: ${analysis.breakout || "not confirmed"} · reversal: ${analysis.reversal || "not confirmed"}.`,
      `Order block: ${formatZone(analysis.orderBlock, formatPrice)} · FVG: ${formatZone(analysis.fvg, formatPrice)}.`,
      "This timeframe is structure context; entry signals are evaluated on 5m and 1m.",
    );
  } else {
    const signal = frame.signal;
    lines.push(`Breakout: ${analysis.breakout || "not confirmed"}.`);
    if (signal?.action === "BUY" || signal?.action === "SELL") {
      lines.push(
        `${signal.action} setup confirmed. Entry ${formatPrice(signal.entry)} · SL ${formatPrice(signal.stop)} · TP ${formatPrice(signal.target)} · R:R 1:${signal.rewardRisk.toFixed(2)}.`,
      );
    } else {
      lines.push(`WAIT · ${signal?.reasons?.[0] || signal?.summary || "No confirmed setup."}`);
      lines.push(`Current minimum reward-to-risk: 1:${minimumRewardRisk}.`);
    }
  }

  return lines.join("\n");
}
