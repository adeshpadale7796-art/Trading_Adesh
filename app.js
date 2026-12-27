import { analyzeCandles, analyzeMarketStructure, findSignalMarkers, formatPrice } from "./analysis.js?v=chart-setup-20261227";

const BASE_URL = "https://api.bybit.com";
const LIVE_URL = "wss://stream.bybit.com/v5/public/spot";
const CANDLE_COUNT = 200;
const REFRESH_INTERVAL = 60_000;
const LIVE_RETRY_DELAY = 3_000;
const LIVE_PING_INTERVAL = 20_000;
const numberFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

const TIMEFRAMES = [
  { key: "1D", interval: "D", durationMs: 86_400_000, tier: "context" },
  { key: "4H", interval: "240", durationMs: 14_400_000, tier: "context" },
  { key: "1H", interval: "60", durationMs: 3_600_000, tier: "structure" },
  { key: "15m", interval: "15", durationMs: 900_000, tier: "structure" },
  { key: "5m", interval: "5", durationMs: 300_000, tier: "entry" },
  { key: "1m", interval: "1", durationMs: 60_000, tier: "entry" },
];

const timeframeByInterval = new Map(TIMEFRAMES.map((timeframe) => [timeframe.interval, timeframe]));
const frames = new Map(TIMEFRAMES.map((config) => [config.key, {
  config,
  candles: [],
  liveCandle: null,
  analysis: null,
  signal: null,
  signalMarkers: [],
}]));

const elements = {
  status: document.querySelector("#connection-status"),
  snapshotTime: document.querySelector("#snapshot-time"),
  refreshButton: document.querySelector("#refresh-button"),
  lastPrice: document.querySelector("#last-price"),
  priceChange: document.querySelector("#price-change"),
  dayHigh: document.querySelector("#day-high"),
  dayLow: document.querySelector("#day-low"),
  dayTurnover: document.querySelector("#day-turnover"),
  workspaceDescription: document.querySelector("#workspace-description"),
  error: document.querySelector("#error-message"),
};

function createPane(id, initialTimeframe) {
  return {
    id,
    timeframe: initialTimeframe,
    selector: document.querySelector(`#timeframe-${id}`),
    canvas: document.querySelector(`#price-chart-${id}`),
    countdown: document.querySelector(`#candle-countdown-${id}`),
    chartSetup: document.querySelector(`#chart-setup-${id}`),
    chartTitle: document.querySelector(`#chart-title-${id}`),
    chartMessage: document.querySelector(`#chart-message-${id}`),
    candleCount: document.querySelector(`#candle-count-${id}`),
    chartLegend: document.querySelector(`#chart-legend-${id}`),
    focus: document.querySelector(`#analysis-focus-${id}`),
    signalCard: document.querySelector(`#signal-card-${id}`),
    signalLabel: document.querySelector(`#signal-label-${id}`),
    signalAction: document.querySelector(`#signal-action-${id}`),
    signalSummary: document.querySelector(`#signal-summary-${id}`),
    signalNote: document.querySelector(`#signal-note-${id}`),
    metricRows: Object.fromEntries(
      ["trend", "liquidity", "supply", "demand", "breakout", "reversal", "orderBlock", "fvg"]
        .map((metric) => [metric, document.querySelector(`#metric-${metric.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}-${id}`)?.closest("[data-metric]")]),
    ),
    metricValues: {
      trend: document.querySelector(`#metric-trend-${id}`),
      liquidity: document.querySelector(`#metric-liquidity-${id}`),
      supply: document.querySelector(`#metric-supply-${id}`),
      demand: document.querySelector(`#metric-demand-${id}`),
      breakout: document.querySelector(`#metric-breakout-${id}`),
      reversal: document.querySelector(`#metric-reversal-${id}`),
      orderBlock: document.querySelector(`#metric-order-block-${id}`),
      fvg: document.querySelector(`#metric-fvg-${id}`),
    },
    entryLevels: document.querySelector(`#entry-levels-${id}`),
    entry: document.querySelector(`#entry-${id}`),
    stop: document.querySelector(`#stop-${id}`),
    target: document.querySelector(`#target-${id}`),
    rewardRisk: document.querySelector(`#reward-risk-${id}`),
  };
}

const panes = [
  createPane("left", "5m"),
  createPane("right", "1m"),
];

let isLoading = false;
let liveSocket = null;
let liveRetry = null;
let livePing = null;

function setStatus(message, isError = false) {
  elements.status.textContent = message;
  elements.status.classList.toggle("error", isError);
}

function formatTurnover(value) {
  return Number.isFinite(value) ? numberFormat.format(value) : "—";
}

function formatZone(zone) {
  return zone ? `${formatPrice(zone.low)} – ${formatPrice(zone.high)}` : "Not identified";
}

function formatCandleTime(timestamp, timeframe, previousTimestamp) {
  const date = new Date(timestamp);
  if (timeframe === "1D") {
    return date.toLocaleDateString([], { month: "short", day: "numeric" });
  }

  const timeOptions = { hour: "2-digit", minute: "2-digit", hour12: false };
  if (timeframe === "1H" || timeframe === "4H") {
    return date.toLocaleString([], { month: "short", day: "numeric", ...timeOptions });
  }

  const crossedDate = previousTimestamp != null &&
    date.toDateString() !== new Date(previousTimestamp).toDateString();
  if (crossedDate) {
    return date.toLocaleString([], { month: "short", day: "numeric", ...timeOptions });
  }
  return date.toLocaleTimeString([], timeOptions);
}

function formatCountdown(milliseconds) {
  const totalSeconds = Math.max(0, Math.ceil(milliseconds / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function renderMarketStats(ticker, latest, previousClose) {
  const price = Number(ticker.lastPrice);
  elements.lastPrice.textContent = Number.isFinite(price) ? formatPrice(price) : formatPrice(latest.close);
  elements.dayHigh.textContent = formatPrice(Number(ticker.highPrice24h));
  elements.dayLow.textContent = formatPrice(Number(ticker.lowPrice24h));
  elements.dayTurnover.textContent = formatTurnover(Number(ticker.turnover24h));

  const change = previousClose ? ((latest.close / previousClose) - 1) * 100 : 0;
  const direction = change > 0 ? "up" : change < 0 ? "down" : "";
  elements.priceChange.className = `stat-change ${direction}`.trim();
  elements.priceChange.textContent = `${change > 0 ? "+" : ""}${change.toFixed(2)}% since previous 1m close`;
}

function paneMetricsForTier(tier) {
  if (tier === "context") return ["trend", "liquidity", "supply", "demand"];
  if (tier === "structure") return ["trend", "breakout", "reversal", "orderBlock", "fvg", "liquidity"];
  return ["trend", "breakout", "liquidity", "orderBlock", "fvg"];
}

function paneStatus(frame, analysis) {
  if (frame.config.tier === "entry") {
    const signal = frame.signal || {
      action: "WAIT",
      summary: "Waiting for enough completed candles to assess an entry.",
    };
    const tone = signal.action === "BUY" ? "buy" : signal.action === "SELL" ? "sell" : "wait";
    return {
      tone,
      label: `${frame.config.key} ENTRY CHECK · CLOSED CANDLE`,
      action: signal.action,
      summary: signal.action === "WAIT" && signal.reasons?.length > 0
        ? signal.reasons[0]
        : signal.summary,
    };
  }

  const direction = analysis.breakout.startsWith("Bullish")
    ? "BUY"
    : analysis.breakout.startsWith("Bearish")
      ? "SELL"
      : analysis.trendDirection;
  const tone = direction === "BUY" ? "buy" : direction === "SELL" ? "sell" : "wait";
  const action = direction === "BUY" ? "BULLISH" : direction === "SELL" ? "BEARISH" : "RANGE";
  const label = frame.config.tier === "context" ? "DIRECTIONAL CONTEXT" : "TREND & STRUCTURE";
  const summary = frame.config.tier === "context"
    ? `Higher-timeframe read: ${analysis.trend.toLowerCase()}. Use liquidity and zones as context, not an entry.`
    : `${analysis.breakout}. ${analysis.reversal}.`;
  return { tone, label, action, summary };
}

function renderPane(pane) {
  const frame = frames.get(pane.timeframe);
  if (!frame) return;
  const { config, analysis, signal, candles } = frame;
  pane.selector.value = config.key;
  pane.chartTitle.textContent = `BTC / USDT · ${config.key}`;
  pane.canvas.setAttribute("aria-label", `BTCUSDT ${config.key} candlestick chart`);
  pane.candleCount.textContent = candles.length ? `${candles.length} candles` : "—";
  pane.chartLegend.textContent = config.tier === "context"
    ? "Supply · demand · liquidity · local time"
    : config.tier === "structure"
      ? "OB · FVG · liquidity · local time"
      : "BUY/SELL · ENTRY · SL/TP · local time";
  pane.chartLegend.title = "Candle times use your device's local timezone.";
  pane.focus.textContent = config.tier === "context"
    ? `${config.key} DIRECTION · LIQUIDITY · SUPPLY / DEMAND`
    : config.tier === "structure"
      ? `${config.key} TREND · BREAKOUT · REVERSAL`
      : `${config.key} CONFIRMATION · ENTRY`;

  const result = paneStatus(frame, analysis || {
    trend: "Waiting for candles",
    trendDirection: null,
    breakout: "Not confirmed",
    reversal: "Not confirmed",
  });
  pane.signalCard.className = `signal-card ${result.tone}`;
  pane.signalLabel.textContent = result.label;
  pane.signalAction.textContent = result.action;
  pane.signalSummary.textContent = result.summary;
  pane.signalNote.hidden = config.tier !== "entry";
  pane.chartSetup.hidden = config.tier !== "entry" || candles.length === 0;
  if (!pane.chartSetup.hidden) {
    const setupAction = signal?.action ?? "WAIT";
    const hasSetup = setupAction !== "WAIT";
    const reason = signal?.reasons?.[0] || signal?.summary || "Waiting for enough completed candles.";
    pane.chartSetup.className = `chart-setup ${hasSetup ? setupAction.toLowerCase() : "wait"}`;
    pane.chartSetup.textContent = hasSetup
      ? `${setupAction} SETUP · R:R 1:${signal.rewardRisk.toFixed(2)}`
      : "WAIT · NO SETUP";
    pane.chartSetup.title = hasSetup
      ? `Entry ${formatPrice(signal.entry)} · Stop loss ${formatPrice(signal.stop)} · Take profit ${formatPrice(signal.target)}`
      : reason;
    pane.chartSetup.setAttribute("aria-label", hasSetup
      ? `${setupAction} setup. Entry ${formatPrice(signal.entry)}. Stop loss ${formatPrice(signal.stop)}. Take profit ${formatPrice(signal.target)}. Risk to reward 1 to ${signal.rewardRisk.toFixed(2)}.`
      : `Waiting for a valid setup. ${reason}`);
  }

  const metricValues = {
    trend: analysis?.trend || "Waiting for candles",
    liquidity: analysis?.liquidity || "Waiting for candles",
    supply: formatZone(analysis?.supply),
    demand: formatZone(analysis?.demand),
    breakout: analysis?.breakout || "Waiting for candles",
    reversal: analysis?.reversal || "Waiting for candles",
    orderBlock: formatZone(analysis?.orderBlock),
    fvg: formatZone(analysis?.fvg),
  };
  const visibleMetrics = new Set(paneMetricsForTier(config.tier));
  for (const [metric, row] of Object.entries(pane.metricRows)) {
    row.hidden = !visibleMetrics.has(metric);
    pane.metricValues[metric].textContent = metricValues[metric];
  }

  pane.entryLevels.hidden = config.tier !== "entry";
  if (config.tier === "entry") {
    const entrySignal = signal || { entry: null, stop: null, target: null, rewardRisk: null };
    pane.entry.textContent = entrySignal.entry == null ? "—" : formatPrice(entrySignal.entry);
    pane.stop.textContent = entrySignal.stop == null ? "—" : formatPrice(entrySignal.stop);
    pane.target.textContent = entrySignal.target == null ? "—" : formatPrice(entrySignal.target);
    pane.rewardRisk.textContent = entrySignal.rewardRisk == null ? "—" : `1:${entrySignal.rewardRisk.toFixed(2)}`;
  }
  pane.chartMessage.textContent = candles.length ? "" : `Loading Bybit ${config.key} candles…`;
  drawChart(pane, frame);
}

function chartZones(frame) {
  const analysis = frame.analysis;
  if (!analysis) return [];
  if (frame.config.tier === "context") {
    return [
      { zone: analysis.supply, color: "rgba(240, 113, 115, 0.10)", label: "Supply" },
      { zone: analysis.demand, color: "rgba(66, 218, 160, 0.10)", label: "Demand" },
    ];
  }
  return [
    { zone: analysis.orderBlock, color: analysis.orderBlock?.direction === "bullish" ? "rgba(66, 218, 160, 0.12)" : "rgba(240, 113, 115, 0.12)", label: "Order block" },
    { zone: analysis.fvg, color: "rgba(130, 155, 226, 0.13)", label: "FVG" },
  ];
}

function drawChart(pane, frame) {
  const context = pane.canvas.getContext("2d");
  if (!context || frame.candles.length === 0) return;

  const bounds = pane.canvas.getBoundingClientRect();
  const ratio = window.devicePixelRatio || 1;
  pane.canvas.width = Math.max(1, Math.floor(bounds.width * ratio));
  pane.canvas.height = Math.max(1, Math.floor(bounds.height * ratio));
  context.setTransform(ratio, 0, 0, ratio, 0, 0);

  const width = bounds.width;
  const height = bounds.height;
  const rightGutter = 69;
  const leftGutter = 5;
  const topGutter = 14;
  const bottomGutter = 23;
  const plotWidth = width - leftGutter - rightGutter;
  const plotHeight = height - topGutter - bottomGutter;
  const chartCandles = frame.liveCandle ? [...frame.candles, frame.liveCandle] : frame.candles;
  const visible = chartCandles.slice(-75);
  const visibleTimes = new Set(visible.map((candle) => candle.time));
  const visibleSignalMarkers = frame.config.tier === "entry"
    ? frame.signalMarkers.filter((marker) => visibleTimes.has(marker.time))
    : [];
  const latestSignalMarker = visibleSignalMarkers[visibleSignalMarkers.length - 1];
  const activeSignal = frame.signal?.action !== "WAIT" ? frame.signal : null;
  const tradePlan = activeSignal || latestSignalMarker;
  const visiblePrices = visible.flatMap((candle) => [candle.low, candle.high]);
  if (tradePlan) visiblePrices.push(tradePlan.entry ?? tradePlan.price, tradePlan.stop, tradePlan.target);
  const minPrice = Math.min(...visiblePrices.filter(Number.isFinite));
  const maxPrice = Math.max(...visiblePrices.filter(Number.isFinite));
  const padding = (maxPrice - minPrice) * 0.08 || maxPrice * 0.0002;
  const bottom = minPrice - padding;
  const top = maxPrice + padding;
  const priceY = (value) => topGutter + ((top - value) / (top - bottom)) * plotHeight;
  const slot = plotWidth / visible.length;
  const candleWidth = Math.max(2, Math.min(8, slot * 0.58));
  const latestCandle = frame.liveCandle || frame.candles[frame.candles.length - 1];
  const countdownY = priceY(latestCandle.close) + 17;
  pane.countdown.style.top = `${Math.max(12, Math.min(height - 14, countdownY))}px`;

  context.clearRect(0, 0, width, height);
  context.font = "10px 'DM Mono', Consolas, monospace";
  context.textBaseline = "middle";

  for (let line = 0; line <= 4; line += 1) {
    const y = topGutter + plotHeight * (line / 4);
    const price = top - ((top - bottom) * line / 4);
    context.strokeStyle = "#26333e";
    context.lineWidth = 1;
    context.beginPath();
    context.moveTo(leftGutter, Math.round(y) + 0.5);
    context.lineTo(leftGutter + plotWidth, Math.round(y) + 0.5);
    context.stroke();
    context.fillStyle = "#84939e";
    context.textAlign = "right";
    context.fillText(formatPrice(price), width - 2, y);
  }

  for (const { zone, color, label } of chartZones(frame)) {
    if (!zone || zone.high < bottom || zone.low > top) continue;
    const yTop = Math.max(topGutter, priceY(zone.high));
    const yBottom = Math.min(topGutter + plotHeight, priceY(zone.low));
    if (yBottom <= yTop) continue;
    context.fillStyle = color;
    context.fillRect(leftGutter, yTop, plotWidth, yBottom - yTop);
    context.fillStyle = "#aab8c0";
    context.textAlign = "left";
    context.textBaseline = "top";
    context.fillText(label, leftGutter + 3, yTop + 2);
  }

  visible.forEach((candle, index) => {
    const x = leftGutter + slot * index + slot / 2;
    const rising = candle.close >= candle.open;
    const color = rising ? "#42daa0" : "#f07173";
    const openY = priceY(candle.open);
    const closeY = priceY(candle.close);
    context.strokeStyle = color;
    context.fillStyle = color;
    context.lineWidth = 1;
    context.beginPath();
    context.moveTo(x, priceY(candle.high));
    context.lineTo(x, priceY(candle.low));
    context.stroke();
    context.fillRect(
      x - candleWidth / 2,
      Math.min(openY, closeY),
      candleWidth,
      Math.max(1, Math.abs(closeY - openY)),
    );
  });

  const visibleIndexes = new Map(visible.map((candle, index) => [candle.time, index]));
  if (frame.analysis?.liquidityEvent && visibleIndexes.has(frame.analysis.liquidityEvent.time)) {
    const y = priceY(frame.analysis.liquidityEvent.price);
    context.strokeStyle = "#d7b96e";
    context.setLineDash([3, 4]);
    context.beginPath();
    context.moveTo(leftGutter, y);
    context.lineTo(leftGutter + plotWidth, y);
    context.stroke();
    context.setLineDash([]);
    context.fillStyle = "#d7b96e";
    context.textAlign = "left";
    context.fillText(frame.analysis.liquidityEvent.label, leftGutter + 4, y - 8);
  }

  for (const marker of visibleSignalMarkers) {
    const index = visibleIndexes.get(marker.time);
    const candle = visible[index];
    const x = leftGutter + slot * index + slot / 2;
    const isBuy = marker.action === "BUY";
    const markerY = isBuy
      ? Math.min(height - bottomGutter - 8, priceY(candle.low) + 12)
      : Math.max(topGutter + 8, priceY(candle.high) - 12);
    context.fillStyle = isBuy ? "#42daa0" : "#f07173";
    context.beginPath();
    if (isBuy) {
      context.moveTo(x, markerY - 5);
      context.lineTo(x + 5, markerY + 3);
      context.lineTo(x - 5, markerY + 3);
    } else {
      context.moveTo(x, markerY + 5);
      context.lineTo(x + 5, markerY - 3);
      context.lineTo(x - 5, markerY - 3);
    }
    context.closePath();
    context.fill();
    context.font = "9px 'DM Mono', Consolas, monospace";
    context.textBaseline = "middle";
    context.textAlign = x > leftGutter + plotWidth - 42 ? "right" : "left";
    context.fillText(marker.action, x + (context.textAlign === "left" ? 7 : -7), markerY);
  }

  if (tradePlan) {
    const levels = [
      { price: tradePlan.entry ?? tradePlan.price, color: "#e7edf0", label: "ENTRY" },
      { price: tradePlan.stop, color: "#f07173", label: "SL" },
      { price: tradePlan.target, color: "#42daa0", label: "TP" },
    ];
    for (const level of levels) {
      if (level.price < bottom || level.price > top) continue;
      const y = priceY(level.price);
      context.strokeStyle = level.color;
      context.setLineDash([4, 4]);
      context.beginPath();
      context.moveTo(leftGutter, y);
      context.lineTo(leftGutter + plotWidth, y);
      context.stroke();
      context.fillStyle = level.color;
      context.textAlign = "right";
      context.textBaseline = "bottom";
      context.fillText(`${level.label} ${formatPrice(level.price)}`, leftGutter + plotWidth - 3, y - 2);
    }
    context.setLineDash([]);
  }

  const detailedLabels = frame.config.key === "1H" || frame.config.key === "4H";
  const minimumLabelSpacing = frame.config.key === "1D" ? 58 : detailedLabels ? 72 : 48;
  const maximumLabels = Math.max(2, Math.floor(plotWidth / minimumLabelSpacing));
  const labelStep = Math.max(1, Math.ceil((visible.length - 1) / (maximumLabels - 1)));
  const timeLabelIndexes = [];
  for (let index = 0; index < visible.length; index += labelStep) {
    timeLabelIndexes.push(index);
  }
  const lastIndex = visible.length - 1;
  if (lastIndex - timeLabelIndexes[timeLabelIndexes.length - 1] >= Math.floor(labelStep * 0.6)) {
    timeLabelIndexes.push(lastIndex);
  }

  context.fillStyle = "#84939e";
  context.textBaseline = "bottom";
  context.font = "9px 'DM Mono', Consolas, monospace";
  context.strokeStyle = "#45525c";
  context.lineWidth = 1;
  context.beginPath();
  context.moveTo(leftGutter, topGutter + plotHeight + 0.5);
  context.lineTo(leftGutter + plotWidth, topGutter + plotHeight + 0.5);
  context.stroke();

  timeLabelIndexes.forEach((index, labelIndex) => {
    const x = leftGutter + slot * index + slot / 2;
    const time = formatCandleTime(
      visible[index].time,
      frame.config.key,
      labelIndex > 0 ? visible[timeLabelIndexes[labelIndex - 1]].time : null,
    );
    const labelWidth = context.measureText(time).width;
    context.beginPath();
    context.moveTo(x + 0.5, topGutter + plotHeight);
    context.lineTo(x + 0.5, topGutter + plotHeight + 3);
    context.stroke();
    context.textAlign = x - labelWidth / 2 < leftGutter
      ? "left"
      : x + labelWidth / 2 > leftGutter + plotWidth
        ? "right"
        : "center";
    context.fillText(time, x, height - 3);
  });
}

function updateCandleCountdowns() {
  const now = Date.now();
  for (const pane of panes) {
    const frame = frames.get(pane.timeframe);
    const { durationMs } = frame.config;
    const liveStart = frame.liveCandle?.time;
    const candleStart = Number.isFinite(liveStart) && liveStart <= now && liveStart + durationMs > now
      ? liveStart
      : Math.floor(now / durationMs) * durationMs;
    const remaining = candleStart + durationMs - now;
    pane.countdown.textContent = formatCountdown(remaining);
    pane.countdown.hidden = frame.candles.length === 0;
    pane.countdown.setAttribute("aria-label", `${pane.countdown.textContent} remaining in the ${frame.config.key} candle`);
    drawChart(pane, frame);
  }
}

function validCandle(candle) {
  return Object.values(candle).every(Number.isFinite) &&
    candle.high >= candle.low &&
    candle.high >= Math.max(candle.open, candle.close) &&
    candle.low <= Math.min(candle.open, candle.close);
}

function updateFrame(frame) {
  frame.analysis = analyzeMarketStructure(frame.candles);
  frame.signal = frame.config.tier === "entry" ? analyzeCandles(frame.candles) : null;
  frame.signalMarkers = frame.config.tier === "entry" ? findSignalMarkers(frame.candles) : [];
  for (const pane of panes) {
    if (pane.timeframe === frame.config.key) renderPane(pane);
  }
}

function applyLiveKline(frame, row) {
  const candle = {
    time: Number(row.start),
    open: Number(row.open),
    high: Number(row.high),
    low: Number(row.low),
    close: Number(row.close),
    volume: Number(row.volume),
  };
  if (!validCandle(candle)) return;

  if (row.confirm) {
    const index = frame.candles.findIndex((item) => item.time === candle.time);
    if (index >= 0) frame.candles[index] = candle;
    else frame.candles.push(candle);
    frame.candles.sort((a, b) => a.time - b.time);
    frame.candles = frame.candles.slice(-CANDLE_COUNT);
    frame.liveCandle = null;
    updateFrame(frame);

    if (frame.config.key === "1m") {
      const previous = frame.candles[frame.candles.length - 2];
      elements.lastPrice.textContent = formatPrice(candle.close);
      if (previous) {
        const change = ((candle.close / previous.close) - 1) * 100;
        elements.priceChange.textContent = `${change > 0 ? "+" : ""}${change.toFixed(2)}% since previous 1m close`;
        elements.priceChange.className = `stat-change ${change > 0 ? "up" : change < 0 ? "down" : ""}`.trim();
      }
    }
  } else if (frame.candles.length > 0 && candle.time > frame.candles[frame.candles.length - 1].time) {
    frame.liveCandle = candle;
    for (const pane of panes) {
      if (pane.timeframe === frame.config.key) drawChart(pane, frame);
    }
    if (frame.config.key === "1m") elements.lastPrice.textContent = formatPrice(candle.close);
  } else {
    frame.liveCandle = null;
  }
}

function scheduleLiveReconnect() {
  if (liveRetry !== null) window.clearTimeout(liveRetry);
  liveRetry = window.setTimeout(() => {
    liveRetry = null;
    connectLiveFeed();
  }, LIVE_RETRY_DELAY);
}

function connectLiveFeed() {
  if (liveSocket?.readyState === WebSocket.OPEN) {
    setStatus("Bybit live feed · connected");
    return;
  }
  if (liveSocket?.readyState === WebSocket.CONNECTING) return;
  setStatus("Connecting live price feed…");
  try {
    liveSocket = new WebSocket(LIVE_URL);
  } catch {
    setStatus("Live feed unavailable; retrying…", true);
    scheduleLiveReconnect();
    return;
  }

  liveSocket.addEventListener("open", () => {
    liveSocket.send(JSON.stringify({
      op: "subscribe",
      args: [
        ...TIMEFRAMES.map((timeframe) => `kline.${timeframe.interval}.BTCUSDT`),
        "tickers.BTCUSDT",
      ],
    }));
    if (livePing !== null) window.clearInterval(livePing);
    livePing = window.setInterval(() => {
      if (liveSocket && liveSocket.readyState === WebSocket.OPEN) {
        liveSocket.send(JSON.stringify({ op: "ping" }));
      }
    }, LIVE_PING_INTERVAL);
    setStatus("Bybit live feed · connected");
  });

  liveSocket.addEventListener("message", (event) => {
    try {
      const message = JSON.parse(event.data);
      if (message.topic === "tickers.BTCUSDT" && message.data) {
        const oneMinute = frames.get("1m").candles;
        if (oneMinute.length > 0) {
          renderMarketStats(message.data, oneMinute[oneMinute.length - 1], oneMinute[oneMinute.length - 2]?.close);
        }
      }
      const match = /^kline\.([A-Za-z0-9]+)\.BTCUSDT$/.exec(message.topic || "");
      const config = match ? timeframeByInterval.get(match[1]) : null;
      if (config && Array.isArray(message.data)) {
        for (const row of message.data) applyLiveKline(frames.get(config.key), row);
      }
    } catch (error) {
      console.error("Unable to process Bybit live market data.", error);
    }
  });

  liveSocket.addEventListener("close", () => {
    if (livePing !== null) window.clearInterval(livePing);
    livePing = null;
    setStatus("Live feed disconnected; reconnecting…", true);
    scheduleLiveReconnect();
  });

  liveSocket.addEventListener("error", () => {
    setStatus("Live feed connection error; reconnecting…", true);
  });
}

async function fetchJson(path, label) {
  const response = await fetch(`${BASE_URL}${path}`, { cache: "no-store" });
  if (!response.ok) throw new Error(`${label} request failed (HTTP ${response.status}).`);
  const payload = await response.json();
  if (payload.retCode !== 0) throw new Error(`${label}: ${payload.retMsg || "Bybit returned an error."}`);
  return payload.result;
}

function parseClosedCandles(result, timeframe, currentTime) {
  if (!Array.isArray(result.list) || result.list.length === 0) {
    throw new Error(`Bybit did not return BTCUSDT ${timeframe.key} candles.`);
  }
  const candles = result.list.map((row) => ({
    time: Number(row[0]),
    open: Number(row[1]),
    high: Number(row[2]),
    low: Number(row[3]),
    close: Number(row[4]),
    volume: Number(row[5]),
  })).filter(validCandle)
    .sort((a, b) => a.time - b.time)
    .filter((candle) => candle.time + timeframe.durationMs <= currentTime);

  if (candles.length < 12) {
    throw new Error(`Not enough completed BTCUSDT ${timeframe.key} candles were returned by Bybit.`);
  }
  return candles;
}

async function refresh() {
  if (isLoading) return;
  isLoading = true;
  elements.refreshButton.disabled = true;
  elements.error.hidden = true;
  setStatus("Refreshing market data…");

  try {
    const requests = TIMEFRAMES.map((timeframe) =>
      fetchJson(`/v5/market/kline?category=spot&symbol=BTCUSDT&interval=${timeframe.interval}&limit=${CANDLE_COUNT}`, `${timeframe.key} candles`),
    );
    const [results, tickerResult] = await Promise.all([
      Promise.all(requests),
      fetchJson("/v5/market/tickers?category=spot&symbol=BTCUSDT", "Ticker"),
    ]);
    const ticker = tickerResult.list && tickerResult.list[0];
    if (!ticker) throw new Error("Bybit did not return a BTCUSDT ticker.");

    const currentTime = Date.now();
    TIMEFRAMES.forEach((timeframe, index) => {
      const frame = frames.get(timeframe.key);
      frame.candles = parseClosedCandles(results[index], timeframe, currentTime);
      if (frame.liveCandle && frame.liveCandle.time <= frame.candles[frame.candles.length - 1].time) {
        frame.liveCandle = null;
      }
      frame.analysis = analyzeMarketStructure(frame.candles);
      frame.signal = timeframe.tier === "entry" ? analyzeCandles(frame.candles) : null;
      frame.signalMarkers = timeframe.tier === "entry" ? findSignalMarkers(frame.candles) : [];
    });

    for (const pane of panes) renderPane(pane);
    const oneMinute = frames.get("1m").candles;
    renderMarketStats(ticker, oneMinute[oneMinute.length - 1], oneMinute[oneMinute.length - 2].close);
    elements.snapshotTime.textContent = `UPDATED ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}`;
    connectLiveFeed();
    updateCandleCountdowns();
  } catch (error) {
    const message = error instanceof Error ? error.message : "An unexpected error occurred while loading market data.";
    elements.error.textContent = `${message} Check your connection and try again.`;
    elements.error.hidden = false;
    setStatus("Market data unavailable", true);
    for (const pane of panes) {
      if (frames.get(pane.timeframe).candles.length === 0) pane.chartMessage.textContent = message;
    }
  } finally {
    isLoading = false;
    elements.refreshButton.disabled = false;
  }
}

const presetButtons = Array.from(document.querySelectorAll(".preset-button"));
const presetDescriptions = {
  "1D|4H": "Higher-timeframe direction, liquidity, supply, and demand.",
  "1H|15m": "Trend, breakout, reversal, order blocks, FVGs, and liquidity.",
  "5m|1m": "BUY/SELL setups with entry, stop-loss (SL), and target (TP) shown on both charts.",
};

function updatePresetSelection() {
  const active = presetButtons.find((button) =>
    button.dataset.left === panes[0].timeframe && button.dataset.right === panes[1].timeframe,
  );
  presetButtons.forEach((button) => {
    button.classList.toggle("active", button === active);
    button.setAttribute("aria-pressed", String(button === active));
  });
  elements.workspaceDescription.textContent = active
    ? presetDescriptions[`${active.dataset.left}|${active.dataset.right}`]
    : `Custom comparison: ${panes[0].timeframe} and ${panes[1].timeframe}.`;
}

function setPaneTimeframe(pane, key) {
  if (!frames.has(key)) return;
  pane.timeframe = key;
  pane.selector.value = key;
  updatePresetSelection();
  renderPane(pane);
  updateCandleCountdowns();
}

panes.forEach((pane) => {
  pane.selector.addEventListener("change", () => setPaneTimeframe(pane, pane.selector.value));
});

presetButtons.forEach((button) => {
  button.addEventListener("click", () => {
    setPaneTimeframe(panes[0], button.dataset.left);
    setPaneTimeframe(panes[1], button.dataset.right);
  });
});

elements.refreshButton.addEventListener("click", refresh);
window.addEventListener("resize", () => panes.forEach((pane) => renderPane(pane)));
updatePresetSelection();
updateCandleCountdowns();
window.setInterval(updateCandleCountdowns, 1000);
refresh();
window.setInterval(refresh, REFRESH_INTERVAL);
