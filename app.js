import { analyzeCandles, analyzeMarketStructure, analyzeStrictSetup, findConceptMarkers, findNearestLiquidityTarget, formatPrice, selectActiveConceptMarker, DEFAULT_MIN_REWARD_RISK, MIN_REWARD_RISK_OPTIONS } from "./analysis.js?v=strict-mtf-v3-20261227";
import { deleteAssistantChat, initializeCloud, requestAssistantReply, saveAssistantChat, watchAssistantChats } from "./firebase-cloud.js?v=gemini-agent-v4-20261227";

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
const CONTEXT_TIMEFRAMES = {
  "1D": [],
  "4H": ["1D"],
  "1H": ["1D", "4H"],
  "15m": ["4H", "1H"],
  "5m": ["4H", "1H", "15m"],
  "1m": ["4H", "1H", "15m"],
};
const LIQUIDITY_TARGET_TIMEFRAMES = {
  "1D": [],
  "4H": ["1D"],
  "1H": ["4H", "1D"],
  "15m": ["1H", "4H"],
  "5m": ["1H", "4H"],
  "1m": ["1H", "4H"],
};
const frames = new Map(TIMEFRAMES.map((config) => [config.key, {
  config,
  candles: [],
  liveCandle: null,
  analysis: null,
  signal: null,
  candidateSignal: null,
  rawConceptMarkers: [],
  conceptMarkers: [],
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
  minimumRewardRisk: document.querySelector("#minimum-reward-risk"),
  error: document.querySelector("#error-message"),
};

const assistantElements = {
  cloudStatus: document.querySelector("#assistant-cloud-status"),
  aiStatus: document.querySelector("#assistant-ai-status"),
  form: document.querySelector("#assistant-form"),
  input: document.querySelector("#assistant-input"),
  send: document.querySelector("#assistant-send"),
  messages: document.querySelector("#assistant-messages"),
  newChat: document.querySelector("#assistant-new-chat"),
  quickActions: document.querySelector(".assistant-quick-actions"),
  storageNotice: document.querySelector("#assistant-storage-notice"),
  threadList: document.querySelector("#assistant-thread-list"),
  voiceInput: document.querySelector("#assistant-voice-input"),
  stopListening: document.querySelector("#assistant-stop-listening"),
  speakLast: document.querySelector("#assistant-speak-last"),
  stopSpeaking: document.querySelector("#assistant-stop-speaking"),
  voiceStatus: document.querySelector("#assistant-voice-status"),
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

const strictTimeframes = ["15m", "5m", "1m"];
const strictPanes = strictTimeframes.map((timeframe) => ({
  timeframe,
  canvas: document.querySelector(`#strict-chart-${timeframe}`),
  countdown: document.querySelector(`#strict-countdown-${timeframe}`),
}));
const strictResults = new Map();
const strictOverviewElements = {
  card: document.querySelector("#strict-signal-card"),
  label: document.querySelector("#strict-signal-label"),
  action: document.querySelector("#strict-signal-action"),
  summary: document.querySelector("#strict-signal-summary"),
  ratio: document.querySelector("#strict-minimum-ratio"),
  levels: document.querySelector("#strict-entry-levels"),
  entry: document.querySelector("#strict-entry"),
  stop: document.querySelector("#strict-stop"),
  target: document.querySelector("#strict-target"),
  rewardRisk: document.querySelector("#strict-reward-risk"),
};
const viewButtons = Array.from(document.querySelectorAll(".view-switch-button"));
const dashboardViews = Array.from(document.querySelectorAll(".dashboard-view"));

let isLoading = false;
let liveSocket = null;
let liveRetry = null;
let livePing = null;
let minimumRewardRisk = DEFAULT_MIN_REWARD_RISK;
let assistantThreads = [];
let currentAssistantThreadId = "";
let assistantCloudReady = false;
let assistantAIEnabled = false;
let assistantChatUnsubscribe = null;
let assistantVoiceRecognition = null;
const assistantCloudWrites = new Map();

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
        ? frame.conceptMarkers[0]
          ? `Early ${frame.conceptMarkers[0].action} · ${frame.conceptMarkers[0].condition} cue aligns with higher-timeframe direction. Entry is at the trigger close; the qualified setup still needs its selected R:R.`
          : signal.reasons[0]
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

function structureDirection(analysis) {
  if (!analysis) return null;
  if (analysis.breakout.startsWith("Bullish")) return "BUY";
  if (analysis.breakout.startsWith("Bearish")) return "SELL";
  return analysis.trendDirection;
}

function higherTimeframeDirection(timeframe) {
  const sources = CONTEXT_TIMEFRAMES[timeframe];
  if (sources.length === 0) return null;
  const directions = sources
    .map((key) => structureDirection(frames.get(key).analysis))
    .filter(Boolean);
  if (directions.length === 0 || new Set(directions).size !== 1) return "WAIT";
  return directions[0];
}

function withHigherTimeframeLiquidity(frame, plan) {
  if (plan.action !== "BUY" && plan.action !== "SELL") return plan;
  const targets = LIQUIDITY_TARGET_TIMEFRAMES[frame.config.key]
    .map((key) => ({
      timeframe: key,
      price: findNearestLiquidityTarget(frames.get(key).candles, plan.entry ?? plan.price, plan.action),
    }))
    .filter((target) => target.price !== null);
  if (targets.length === 0) return plan;

  const target = targets.reduce((closest, candidate) =>
    plan.action === "BUY"
      ? candidate.price < closest.price ? candidate : closest
      : candidate.price > closest.price ? candidate : closest,
  );
  const entry = plan.entry ?? plan.price;
  const risk = Math.abs(entry - plan.stop);
  const rewardRisk = Math.abs(target.price - entry) / risk;
  return {
    ...plan,
    target: target.price,
    targetTimeframe: target.timeframe,
    rewardRisk,
    summary: plan.summary ? `${plan.summary} Target uses ${target.timeframe} swing liquidity.` : plan.summary,
  };
}

function signalWithHigherTimeframeTarget(frame, direction) {
  const aligned = waitForHigherTimeframeAlignment(frame.candidateSignal, direction);
  const signal = withHigherTimeframeLiquidity(frame, aligned);
  if (signal.action === "WAIT" || signal.rewardRisk >= minimumRewardRisk) return signal;
  const reason = `The nearest higher-timeframe liquidity target does not meet the selected 1:${minimumRewardRisk} reward-to-risk filter.`;
  return {
    action: "WAIT",
    summary: reason,
    entry: null,
    stop: null,
    target: null,
    rewardRisk: null,
    reasons: [reason],
  };
}

function waitForHigherTimeframeAlignment(signal, direction) {
  if (signal.action === "WAIT" || signal.action === direction) return signal;
  const reason = direction === "WAIT"
    ? "Higher-timeframe directions conflict or are unavailable; waiting for alignment."
    : `Waiting for ${direction} alignment from the higher timeframes.`;
  return {
    action: "WAIT",
    summary: reason,
    entry: null,
    stop: null,
    target: null,
    rewardRisk: null,
    reasons: [reason],
  };
}

function renderPane(pane) {
  const frame = frames.get(pane.timeframe);
  if (!frame) return;
  const { config, analysis, signal, candles } = frame;
  const marker = frame.conceptMarkers[0] || null;
  pane.selector.value = config.key;
  pane.chartTitle.textContent = `BTC / USDT · ${config.key}`;
  pane.canvas.setAttribute(
    "aria-label",
    marker
      ? `BTCUSDT ${config.key} chart. Current ${marker.action} ${marker.condition} marker; reference entry ${formatPrice(marker.price)}, stop ${formatPrice(marker.stop)}, target ${formatPrice(marker.target)}.`
      : `BTCUSDT ${config.key} candlestick chart. No current higher-timeframe-aligned marker.`,
  );
  pane.candleCount.textContent = candles.length ? `${candles.length} candles` : "—";
  pane.chartLegend.textContent = config.tier === "context"
    ? "BUY/SELL · supply · demand · liquidity · local time"
    : config.tier === "structure"
      ? "BUY/SELL · BOS · OB · FVG · liquidity · local time"
      : "BUY/SELL · ENTRY · SL/TP · local time";
  pane.chartLegend.title = "Candle times use your device's local timezone. Only the newest active higher-timeframe-aligned marker is shown.";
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
  pane.signalNote.textContent = `Entry setups require higher-timeframe alignment and at least 1:${minimumRewardRisk} reward-to-risk. A single aligned ICT/SMC marker is an early cue, enters at the trigger candle close, and expires after 3 closed candles or if SL/TP is reached.`;
  pane.chartSetup.hidden = candles.length === 0 || (config.tier !== "entry" && !marker);
  if (!pane.chartSetup.hidden) {
    const setupAction = signal?.action ?? "WAIT";
    const hasSetup = setupAction !== "WAIT";
    const reason = signal?.reasons?.[0] || signal?.summary || "Waiting for enough completed candles.";
    const action = hasSetup ? setupAction : marker?.action;
    pane.chartSetup.className = `chart-setup ${action ? action.toLowerCase() : "wait"}`;
    if (hasSetup) {
      pane.chartSetup.textContent = `${setupAction} SETUP · R:R 1:${signal.rewardRisk.toFixed(2)}`;
      pane.chartSetup.title = `Entry at close ${formatPrice(signal.entry)} · Stop loss ${formatPrice(signal.stop)} · Take profit ${formatPrice(signal.target)}${signal.targetTimeframe ? ` · ${signal.targetTimeframe} liquidity` : ""}`;
      pane.chartSetup.setAttribute("aria-label",
        `${setupAction} setup. Entry at close ${formatPrice(signal.entry)}. Stop loss ${formatPrice(signal.stop)}. Take profit ${formatPrice(signal.target)}. Risk to reward 1 to ${signal.rewardRisk.toFixed(2)}.`,
      );
    } else if (marker) {
      pane.chartSetup.textContent = config.tier === "entry"
        ? `${marker.action} · ${marker.condition} · ENTRY @ CLOSE`
        : `${marker.action} · ${marker.condition} · HTF CONTEXT`;
      pane.chartSetup.title = `Entry reference ${formatPrice(marker.price)} · SL ${formatPrice(marker.stop)} · TP ${formatPrice(marker.target)}${marker.targetTimeframe ? ` · target: ${marker.targetTimeframe} liquidity` : ""} · Confirmed candle close; no retest required. Signal expires after 3 closed candles or if SL/TP is reached.`;
      pane.chartSetup.setAttribute("aria-label",
        `${marker.action} ${marker.condition} marker. Reference entry ${formatPrice(marker.price)}. Stop loss ${formatPrice(marker.stop)}. Take profit ${formatPrice(marker.target)}. Entry at trigger candle close. Expires after 3 closed candles or when stop or target is reached.`,
      );
    } else {
      pane.chartSetup.textContent = "WAIT · NO ALIGNED SETUP";
      pane.chartSetup.title = reason;
      pane.chartSetup.setAttribute("aria-label", `Waiting for a higher-timeframe aligned setup. ${reason}`);
    }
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
    const entrySignal = signal && signal.action !== "WAIT"
      ? signal
      : marker
        ? { ...marker, entry: marker.price }
        : { entry: null, stop: null, target: null, rewardRisk: null };
    pane.entry.textContent = entrySignal.entry == null ? "—" : formatPrice(entrySignal.entry);
    pane.stop.textContent = entrySignal.stop == null ? "—" : formatPrice(entrySignal.stop);
    pane.target.textContent = entrySignal.target == null ? "—" : formatPrice(entrySignal.target);
    pane.rewardRisk.textContent = entrySignal.rewardRisk == null ? "—" : `1:${entrySignal.rewardRisk.toFixed(2)}`;
  }
  pane.chartMessage.textContent = candles.length ? "" : `Loading Bybit ${config.key} candles…`;
  drawChart(pane, frame);
}

function renderStrictDisplay() {
  strictOverviewElements.ratio.textContent = `MIN R:R · ${formatRewardRisk(minimumRewardRisk)}`;
  for (const timeframe of strictTimeframes) {
    const frame = frames.get(timeframe);
    const result = frame.candles.length
      ? analyzeStrictSetup(frame.candles, minimumRewardRisk)
      : {
          action: "WAIT",
          direction: null,
          summary: `Waiting for Bybit ${timeframe} candles.`,
          checks: { liquiditySweep: false, bos: false, retest: false, fvg: false },
        };
    strictResults.set(timeframe, result);

    const card = document.querySelector(`[data-strict-timeframe="${timeframe}"]`);
    const checkCount = Object.values(result.checks).filter(Boolean).length;
    const direction = result.action === "WAIT" ? result.direction : result.action;
    const directionElement = card.querySelector(`#strict-direction-${timeframe}`);
    directionElement.textContent = result.action === "WAIT"
      ? direction ? `${direction} · WAIT` : "WAIT"
      : `${result.action} · READY`;
    directionElement.className = `strict-frame-direction ${direction ? direction.toLowerCase() : "wait"}`;

    const setupBadge = card.querySelector(`#strict-setup-${timeframe}`);
    setupBadge.hidden = frame.candles.length === 0;
    setupBadge.className = `chart-setup ${result.action === "WAIT" ? "wait" : result.action.toLowerCase()}`;
    setupBadge.textContent = result.action === "WAIT"
      ? `WAIT · ${checkCount}/4 CONDITIONS`
      : `${result.action} · ALL 4 CONFIRMED`;
    setupBadge.title = result.summary;
    setupBadge.setAttribute("aria-label", `${timeframe}: ${result.summary}`);

    for (const item of card.querySelectorAll("[data-condition]")) {
      const complete = Boolean(result.checks[item.dataset.condition]);
      item.classList.toggle("complete", complete);
      item.querySelector(".condition-indicator").textContent = complete ? "PASS" : "WAIT";
    }
    card.querySelector(`#strict-summary-${timeframe}`).textContent = result.summary;
    drawStrictChart(strictPanes.find((pane) => pane.timeframe === timeframe), frame);
  }

  const results = strictTimeframes.map((timeframe) => strictResults.get(timeframe));
  const totalChecks = results.reduce((count, result) =>
    count + Object.values(result.checks).filter(Boolean).length, 0);
  const direction = results[0].action;
  const ready = (direction === "BUY" || direction === "SELL") &&
    results.every((result) => result.action === direction);
  const entryPlan = strictResults.get("1m");
  strictOverviewElements.card.className = `signal-card ${ready ? direction.toLowerCase() : "wait"}`;
  strictOverviewElements.label.textContent = `STRICT MTF SETUP · ${totalChecks}/12 CONDITIONS`;
  strictOverviewElements.action.textContent = ready ? direction : "WAIT";
  strictOverviewElements.summary.textContent = ready
    ? `All 12 checks confirm ${direction}. Use the 1m FVG close as the entry reference; minimum risk-to-reward 1:${minimumRewardRisk}.`
    : results.every((result) => result.checks && Object.values(result.checks).every(Boolean))
      ? results.find((result) => result.action === "WAIT")?.summary ||
        "All conditions are present, but the three timeframes do not agree on direction."
      : `All four conditions must pass on 15m, 5m, and 1m in the same direction. ${totalChecks}/12 checks currently pass.`;
  strictOverviewElements.levels.hidden = !ready;
  strictOverviewElements.entry.textContent = ready ? formatPrice(entryPlan.entry) : "—";
  strictOverviewElements.stop.textContent = ready ? formatPrice(entryPlan.stop) : "—";
  strictOverviewElements.target.textContent = ready ? formatPrice(entryPlan.target) : "—";
  strictOverviewElements.rewardRisk.textContent = ready ? `1:${entryPlan.rewardRisk.toFixed(2)}` : "—";
}

function drawStrictChart(pane, frame) {
  const result = strictResults.get(pane.timeframe);
  const marker = result?.action === "BUY" || result?.action === "SELL"
    ? [{
        action: result.action,
        condition: "STRICT ENTRY",
        time: result.time,
        price: result.entry,
        stop: result.stop,
        target: result.target,
        rewardRisk: result.rewardRisk,
      }]
    : [];
  const strictFrame = {
    ...frame,
    config: { ...frame.config, tier: "entry" },
    signal: result?.action === "BUY" || result?.action === "SELL" ? result : null,
    conceptMarkers: marker,
  };
  pane.canvas.setAttribute(
    "aria-label",
    result?.action === "BUY" || result?.action === "SELL"
      ? `BTCUSDT ${pane.timeframe} strict setup chart. ${result.action} entry ${formatPrice(result.entry)}, stop ${formatPrice(result.stop)}, target ${formatPrice(result.target)}.`
      : `BTCUSDT ${pane.timeframe} strict-condition chart. ${result?.summary || "Waiting for candles."}`,
  );
  drawChart(pane, strictFrame);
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
  if (bounds.width <= 0 || bounds.height <= 0) return;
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
  const visibleConceptMarkers = frame.conceptMarkers.filter((marker) => visibleTimes.has(marker.time));
  const latestConceptMarker = visibleConceptMarkers[visibleConceptMarkers.length - 1];
  const activeSignal = frame.signal && frame.signal.action !== "WAIT" ? frame.signal : null;
  const tradePlan = frame.config.tier === "entry"
    ? activeSignal || latestConceptMarker
    : null;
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

  for (const marker of visibleConceptMarkers) {
    const index = visibleIndexes.get(marker.time);
    const candle = visible[index];
    if (!candle) continue;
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
    context.fillText(
      marker.condition ? `${marker.action} · ${marker.condition}` : marker.action,
      x + (context.textAlign === "left" ? 7 : -7),
      markerY,
    );
  }

  if (tradePlan) {
    const levels = [
      { price: tradePlan.entry ?? tradePlan.price, color: "#e7edf0", label: "ENTRY" },
      { price: tradePlan.stop, color: "#f07173", label: "SL" },
      { price: tradePlan.target, color: "#42daa0", label: tradePlan.targetTimeframe ? `TP ${tradePlan.targetTimeframe}` : "TP" },
    ];
    const visibleLevels = levels
      .filter((level) => Number.isFinite(level.price) && level.price >= bottom && level.price <= top)
      .map((level) => ({ ...level, y: priceY(level.price) }))
      .sort((left, right) => left.y - right.y);
    const labelYs = [];
    const minimumLevelLabelGap = 13;
    visibleLevels.forEach((level, index) => {
      labelYs[index] = index === 0
        ? level.y
        : Math.max(level.y, labelYs[index - 1] + minimumLevelLabelGap);
    });
    const maximumLabelY = topGutter + plotHeight - 7;
    const labelOverflow = (labelYs[labelYs.length - 1] || 0) - maximumLabelY;
    if (labelOverflow > 0) {
      for (let index = 0; index < labelYs.length; index += 1) labelYs[index] -= labelOverflow;
    }
    const minimumLabelY = topGutter + 7;
    if (labelYs.length > 0 && labelYs[0] < minimumLabelY) {
      const labelShift = minimumLabelY - labelYs[0];
      for (let index = 0; index < labelYs.length; index += 1) labelYs[index] += labelShift;
    }

    visibleLevels.forEach((level, index) => {
      context.strokeStyle = level.color;
      context.setLineDash([4, 4]);
      context.beginPath();
      context.moveTo(leftGutter, level.y);
      context.lineTo(leftGutter + plotWidth, level.y);
      context.stroke();

      const label = `${level.label} ${formatPrice(level.price)}`;
      const labelRight = leftGutter + plotWidth - 3;
      const labelWidth = context.measureText(label).width;
      context.fillStyle = "rgba(9, 13, 19, 0.88)";
      context.fillRect(labelRight - labelWidth - 4, labelYs[index] - 7, labelWidth + 6, 14);
      context.fillStyle = level.color;
      context.textAlign = "right";
      context.textBaseline = "middle";
      context.fillText(label, labelRight - 1, labelYs[index]);
    });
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
  for (const pane of strictPanes) {
    const frame = frames.get(pane.timeframe);
    const { durationMs } = frame.config;
    const liveStart = frame.liveCandle?.time;
    const candleStart = Number.isFinite(liveStart) && liveStart <= now && liveStart + durationMs > now
      ? liveStart
      : Math.floor(now / durationMs) * durationMs;
    pane.countdown.textContent = formatCountdown(candleStart + durationMs - now);
    pane.countdown.hidden = frame.candles.length === 0;
    pane.countdown.setAttribute("aria-label", `${pane.countdown.textContent} remaining in the ${pane.timeframe} candle`);
    drawStrictChart(pane, frame);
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
  frame.candidateSignal = frame.config.tier === "entry"
    ? analyzeCandles(frame.candles, minimumRewardRisk)
    : null;
  frame.rawConceptMarkers = findConceptMarkers(frame.candles);
  refreshChartSignals();
}

function refreshChartSignals() {
  for (const frame of frames.values()) {
    const direction = higherTimeframeDirection(frame.config.key);
    const latestMarker = frame.rawConceptMarkers[frame.rawConceptMarkers.length - 1];
    const targetedMarker = latestMarker
      ? withHigherTimeframeLiquidity(frame, latestMarker)
      : null;
    const marker = direction === "WAIT" || !targetedMarker
      ? null
      : selectActiveConceptMarker(frame.candles, [targetedMarker], direction);
    frame.conceptMarkers = marker ? [marker] : [];
    frame.signal = frame.candidateSignal
      ? signalWithHigherTimeframeTarget(frame, direction)
      : null;
  }

  for (const pane of panes) {
    renderPane(pane);
  }
  renderStrictDisplay();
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
      updateFrame(frame);
    });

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

function selectDashboardView(viewId) {
  if (!dashboardViews.some((view) => view.id === viewId)) {
    throw new RangeError(`Unknown dashboard display: ${viewId}`);
  }
  for (const view of dashboardViews) view.hidden = view.id !== viewId;
  for (const button of viewButtons) {
    const active = button.dataset.display === viewId;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  }
  if (viewId === "display-two") {
    renderStrictDisplay();
    updateCandleCountdowns();
  }
}

function setPaneTimeframe(pane, key) {
  if (!frames.has(key)) return;
  pane.timeframe = key;
  pane.selector.value = key;
  updatePresetSelection();
  renderPane(pane);
  updateCandleCountdowns();
}

function formatRewardRisk(value) {
  return `1:${numberFormat.format(value)}`;
}

function setMinimumRewardRisk(value) {
  const nextValue = Number(value);
  if (!MIN_REWARD_RISK_OPTIONS.includes(nextValue)) {
    throw new RangeError(`Minimum reward-to-risk must be one of ${MIN_REWARD_RISK_OPTIONS.map(formatRewardRisk).join(", ")}.`);
  }

  minimumRewardRisk = nextValue;
  elements.minimumRewardRisk.value = String(nextValue);
  for (const frame of frames.values()) {
    if (frame.config.tier === "entry" && frame.candles.length > 0) updateFrame(frame);
  }
  persistAssistantState();
}

const ASSISTANT_STORAGE_KEY = "flowstate-gemini-agent-history-v2";
const LEGACY_ASSISTANT_STORAGE_KEY = "flowstate-assistant-history-v1";
const ASSISTANT_WELCOME = [
  "I’m your Gemini trading-analysis agent. I use the latest BTCUSDT chart data and dashboard indicators to answer your questions. I do not place trades.",
  "Ask about trend, liquidity, structure, or the current setup across timeframes.",
].join("\n");

function createAssistantThread() {
  return {
    id: `gemini-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    title: "New chat",
    updatedAt: Date.now(),
    unread: false,
    messages: [{ role: "assistant", kind: "message", text: ASSISTANT_WELCOME, createdAt: Date.now() }],
  };
}

function activeAssistantThread() {
  return assistantThreads.find((thread) => thread.id === currentAssistantThreadId) || null;
}

function setAssistantStorageWarning(message) {
  assistantElements.storageNotice.textContent = message;
  assistantElements.storageNotice.hidden = !message;
}

function setAssistantCloudStatus(message, isError = false) {
  assistantElements.cloudStatus.textContent = message;
  assistantElements.cloudStatus.classList.toggle("error", isError);
}

function setAssistantAvailability(enabled) {
  assistantAIEnabled = enabled;
  assistantElements.input.disabled = !enabled;
  assistantElements.send.disabled = !enabled;
  const supportsRecognition = Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
  assistantElements.voiceInput.disabled = !enabled || !supportsRecognition;
  assistantElements.quickActions.querySelectorAll("button").forEach((button) => {
    button.disabled = !enabled;
  });
}

function queueAssistantCloudSave(threadId) {
  if (!assistantCloudReady) return;
  const thread = assistantThreads.find((item) => item.id === threadId);
  if (!thread) return;

  const snapshot = JSON.parse(JSON.stringify(thread));
  const previousWrite = assistantCloudWrites.get(threadId) || Promise.resolve();
  const write = previousWrite.then(
    () => saveAssistantChat(snapshot),
    () => saveAssistantChat(snapshot),
  );
  assistantCloudWrites.set(threadId, write);
  void write.then(() => {
    if (assistantCloudWrites.get(threadId) === write) {
      assistantCloudWrites.delete(threadId);
      setAssistantCloudStatus("Firebase cloud chat history is synced.");
    }
  }).catch((error) => {
    if (assistantCloudWrites.get(threadId) === write) assistantCloudWrites.delete(threadId);
    const reason = error instanceof Error ? error.message : "unknown Firebase error";
    setAssistantCloudStatus(`Cloud chat sync failed: ${reason}. Local history is still available.`, true);
  });
}

function persistAssistantState(threadId = "") {
  let saved = false;
  try {
    sessionStorage.setItem(ASSISTANT_STORAGE_KEY, JSON.stringify({
      threads: assistantThreads,
      currentThreadId: currentAssistantThreadId,
      minimumRewardRisk,
    }));
    saved = true;
    setAssistantStorageWarning("");
  } catch (error) {
    const reason = error instanceof Error ? error.message : "browser storage is unavailable";
    setAssistantStorageWarning(`Chat history could not be saved for this browser session: ${reason}`);
  }
  if (threadId) queueAssistantCloudSave(threadId);
  return saved;
}

function renderAssistantThreads() {
  assistantElements.threadList.replaceChildren();
  const sortedThreads = [...assistantThreads].sort((a, b) => b.updatedAt - a.updatedAt);
  for (const thread of sortedThreads) {
    const item = document.createElement("div");
    item.className = "assistant-thread-item";
    item.classList.toggle("active", thread.id === currentAssistantThreadId);
    const button = document.createElement("button");
    button.type = "button";
    button.className = "assistant-thread-select";
    button.textContent = thread.title;
    button.title = thread.title;
    button.classList.toggle("active", thread.id === currentAssistantThreadId);
    button.classList.toggle("unread", Boolean(thread.unread));
    button.setAttribute("aria-pressed", String(thread.id === currentAssistantThreadId));
    button.addEventListener("click", () => {
      currentAssistantThreadId = thread.id;
      thread.unread = false;
      renderAssistantThreads();
      renderAssistantMessages();
      persistAssistantState();
    });

    const deleteButton = document.createElement("button");
    deleteButton.type = "button";
    deleteButton.className = "assistant-thread-delete";
    deleteButton.textContent = "Delete";
    deleteButton.title = `Delete chat: ${thread.title}`;
    deleteButton.setAttribute("aria-label", `Delete chat: ${thread.title}`);
    deleteButton.addEventListener("click", (event) => {
      event.stopPropagation();
      void deleteAssistantThread(thread.id);
    });

    item.append(button, deleteButton);
    assistantElements.threadList.append(item);
  }
}

function renderAssistantMessages() {
  const thread = activeAssistantThread();
  assistantElements.messages.replaceChildren();
  if (!thread) return;

  for (const message of thread.messages) {
    const article = document.createElement("article");
    article.className = `assistant-message ${message.role}${message.kind === "alert" ? " alert" : ""}`;
    const label = document.createElement("span");
    label.className = "assistant-message-role";
    const roleLabel = message.kind === "alert"
      ? "Setup alert"
      : message.role === "user"
        ? "You"
        : message.provider || "Gemini";
    label.textContent = message.provider ? `${roleLabel} · ${message.provider}` : roleLabel;
    const content = document.createElement("p");
    content.className = "assistant-message-content";
    content.textContent = message.text;
    const time = document.createElement("time");
    time.className = "assistant-message-time";
    time.dateTime = new Date(message.createdAt).toISOString();
    time.textContent = new Date(message.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    article.append(label, content, time);
    assistantElements.messages.append(article);
  }
  assistantElements.messages.scrollTop = assistantElements.messages.scrollHeight;
}

function appendAssistantMessage(text, role = "assistant", kind = "message", threadId = currentAssistantThreadId, provider = "") {
  const thread = assistantThreads.find((item) => item.id === threadId);
  if (!thread) throw new Error("The selected chart chat is no longer available.");
  const message = { role, kind, text, createdAt: Date.now(), ...(provider ? { provider } : {}) };
  thread.messages.push(message);
  thread.updatedAt = message.createdAt;
  if (role === "user" && thread.title === "New chat") {
    thread.title = text.length > 28 ? `${text.slice(0, 27)}…` : text;
  }
  if (kind === "alert" && thread.id !== currentAssistantThreadId) thread.unread = true;
  if (thread.id === currentAssistantThreadId) renderAssistantMessages();
  renderAssistantThreads();
  persistAssistantState(threadId);
}

function initializeAssistant() {
  let migratingLegacyHistory = false;
  try {
    const savedState = sessionStorage.getItem(ASSISTANT_STORAGE_KEY);
    const legacyState = sessionStorage.getItem(LEGACY_ASSISTANT_STORAGE_KEY);
    migratingLegacyHistory = !savedState && Boolean(legacyState);
    const stored = savedState || legacyState;
    if (stored) {
      const state = JSON.parse(stored);
      const validThreads = Array.isArray(state.threads) &&
        state.threads.every((thread) =>
          thread &&
          typeof thread.id === "string" &&
          typeof thread.title === "string" &&
          Array.isArray(thread.messages) &&
          thread.messages.every((message) =>
            message &&
            (message.role === "assistant" || message.role === "user") &&
            (message.kind === "message" || message.kind === "alert") &&
            typeof message.text === "string" &&
            Number.isFinite(message.createdAt),
          ),
        );
      const validMinimumRewardRisk = state.minimumRewardRisk === undefined ||
        MIN_REWARD_RISK_OPTIONS.includes(state.minimumRewardRisk);
      if (!validThreads || !validMinimumRewardRisk) {
        throw new Error("Saved Gemini agent settings have an invalid format.");
      }

      assistantThreads = state.threads;
      for (const thread of assistantThreads) {
        if (thread.title === "New chart chat") thread.title = "New chat";
      }
      minimumRewardRisk = state.minimumRewardRisk ?? DEFAULT_MIN_REWARD_RISK;
      elements.minimumRewardRisk.value = String(minimumRewardRisk);
      const ids = new Set(assistantThreads.map((thread) => thread.id));
      currentAssistantThreadId = ids.has(state.currentThreadId)
        ? state.currentThreadId
        : assistantThreads[0]?.id || "";
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : "an unexpected storage error occurred";
    setAssistantStorageWarning(`Previous chart chats could not be restored: ${reason}`);
    assistantThreads = [];
    currentAssistantThreadId = "";
  }

  if (assistantThreads.length === 0) {
    const thread = createAssistantThread();
    assistantThreads.push(thread);
    currentAssistantThreadId = thread.id;
  }
  renderAssistantThreads();
  renderAssistantMessages();
  if (persistAssistantState() && migratingLegacyHistory) {
    sessionStorage.removeItem(LEGACY_ASSISTANT_STORAGE_KEY);
  }
}

function isValidCloudThread(thread) {
  return thread &&
    typeof thread.id === "string" &&
    thread.id.length > 0 &&
    typeof thread.title === "string" &&
    Number.isFinite(thread.updatedAt) &&
    Array.isArray(thread.messages) &&
    thread.messages.length <= 80 &&
    thread.messages.every((message) =>
      message &&
      (message.role === "assistant" || message.role === "user") &&
      (message.kind === "message" || message.kind === "alert") &&
      typeof message.text === "string" &&
      message.text.length <= 2_400 &&
      Number.isFinite(message.createdAt) &&
      (message.provider === undefined || ["Gemini", "Groq"].includes(message.provider)),
    );
}

function mergeAssistantCloudThreads(remoteThreads) {
  const validRemoteThreads = remoteThreads.filter(isValidCloudThread);

  const remoteById = new Map(validRemoteThreads.map((thread) => [thread.id, thread]));
  const localById = new Map(assistantThreads.map((thread) => [thread.id, thread]));
  for (const [id, remoteThread] of remoteById) {
    const localThread = localById.get(id);
    if (!localThread) {
      assistantThreads.push({ ...remoteThread, unread: false });
    } else if (remoteThread.updatedAt > localThread.updatedAt) {
      const index = assistantThreads.findIndex((thread) => thread.id === id);
      assistantThreads[index] = { ...remoteThread, unread: localThread.unread };
    }
  }

  const localWinners = assistantThreads.filter((thread) =>
    !remoteById.has(thread.id) || thread.updatedAt > remoteById.get(thread.id).updatedAt,
  );
  const ids = new Set(assistantThreads.map((thread) => thread.id));
  if (!ids.has(currentAssistantThreadId)) {
    currentAssistantThreadId = assistantThreads[0]?.id || "";
  }
  renderAssistantThreads();
  renderAssistantMessages();
  persistAssistantState();
  return localWinners;
}

async function initializeAssistantCloud() {
  setAssistantAvailability(false);
  try {
    const state = await initializeCloud();
    setAssistantCloudStatus(state.message);
    if (!state.configured) {
      setAssistantAvailability(state.aiAvailable);
      assistantElements.aiStatus.textContent = state.aiAvailable
        ? "Gemini trading agent is ready when the local backend has a Gemini API key."
        : "Gemini chat isn't enabled on this static Pages site. Charts are available; cloud AI needs Firebase and a Gemini backend.";
      return;
    }

    assistantCloudReady = true;
    setAssistantAvailability(state.appCheckConfigured);
    assistantElements.aiStatus.textContent = state.appCheckConfigured
      ? "Gemini trading agent is ready. It receives the latest dashboard chart snapshot and does not place orders."
      : "Firebase App Check is missing. Configure its reCAPTCHA site key to enable cloud AI.";
    let firstSnapshot = true;
    assistantChatUnsubscribe = watchAssistantChats((remoteThreads) => {
      const localWinners = mergeAssistantCloudThreads(remoteThreads);
      if (firstSnapshot) {
        firstSnapshot = false;
        for (const thread of localWinners) queueAssistantCloudSave(thread.id);
      }
    }, (error) => {
      const reason = error instanceof Error ? error.message : "unknown Firebase error";
      setAssistantCloudStatus(`Firebase chat history could not sync: ${reason}. Local history remains available.`, true);
    });
  } catch (error) {
    setAssistantAvailability(false);
    const reason = error instanceof Error ? error.message : "unknown Firebase error";
    setAssistantCloudStatus(`Firebase setup failed: ${reason}`, true);
    assistantElements.aiStatus.textContent = "AI requests are disabled until Firebase sign-in succeeds.";
  }
}

function startNewAssistantChat() {
  const thread = createAssistantThread();
  assistantThreads.push(thread);
  currentAssistantThreadId = thread.id;
  renderAssistantThreads();
  renderAssistantMessages();
  persistAssistantState(thread.id);
}

async function deleteAssistantThread(threadId) {
  const thread = assistantThreads.find((item) => item.id === threadId);
  if (!thread) return;
  if (!window.confirm(`Delete "${thread.title}" from chat history? This cannot be undone.`)) return;

  const pendingWrite = assistantCloudWrites.get(threadId);
  if (pendingWrite) {
    try {
      await pendingWrite;
    } catch {
      // Deletion should still be attempted if a previous chat save failed.
    }
  }

  if (assistantCloudReady) {
    try {
      await deleteAssistantChat(threadId);
    } catch (error) {
      const reason = error instanceof Error ? error.message : "unknown Firebase error";
      setAssistantCloudStatus(`Chat could not be deleted from Firebase: ${reason}`, true);
      return;
    }
  }

  assistantThreads = assistantThreads.filter((item) => item.id !== threadId);
  if (currentAssistantThreadId === threadId) {
    assistantThreads.sort((a, b) => b.updatedAt - a.updatedAt);
    if (assistantThreads.length === 0) assistantThreads.push(createAssistantThread());
    currentAssistantThreadId = assistantThreads[0].id;
  }
  renderAssistantThreads();
  renderAssistantMessages();
  persistAssistantState();
  if (assistantCloudReady) setAssistantCloudStatus("Chat deleted from Gemini history.");
}

function buildAssistantMarketContext() {
  const timeframes = TIMEFRAMES.map(({ key }) => {
    const frame = frames.get(key);
    const analysis = frame.analysis || {};
    const signal = frame.signal || { action: "WAIT", summary: "No confirmed setup." };
    return {
      timeframe: key,
      trend: analysis.trend || "not available",
      liquidity: analysis.liquidity || "not available",
      breakout: analysis.breakout || "not confirmed",
      reversal: analysis.reversal || "not confirmed",
      supply: analysis.supply || null,
      demand: analysis.demand || null,
      orderBlock: analysis.orderBlock || null,
      fairValueGap: analysis.fvg || null,
      entrySignal: {
        action: signal.action,
        summary: signal.summary || signal.reasons?.[0] || "",
        entry: signal.entry ?? null,
        stop: signal.stop ?? null,
        target: signal.target ?? null,
        rewardRisk: signal.rewardRisk ?? null,
      },
      lastClosedCandles: frame.candles.slice(-20).map((candle) => ({
        time: new Date(candle.time).toISOString(),
        open: candle.open,
        high: candle.high,
        low: candle.low,
        close: candle.close,
      })),
    };
  });
  return {
    symbol: "BTCUSDT",
    market: "Bybit Spot",
    observedAt: new Date().toISOString(),
    lastPrice: elements.lastPrice.textContent,
    minimumRewardRisk,
    timeframes,
  };
}

async function submitAssistantQuestion(text) {
  const threadId = currentAssistantThreadId;
  const thread = assistantThreads.find((item) => item.id === threadId);
  if (!thread) throw new Error("The selected chart chat is no longer available.");
  const history = thread.messages
    .filter((message) => message.kind === "message" && (message.role === "user" || message.role === "assistant"))
    .slice(-12)
    .map((message) => ({ role: message.role, content: message.text }));

  appendAssistantMessage(text, "user", "message", threadId);
  assistantElements.input.value = "";
  assistantElements.send.disabled = true;
  assistantElements.aiStatus.textContent = "Sending the latest chart snapshot for analysis…";
  try {
    const result = await requestAssistantReply(text, history, buildAssistantMarketContext());
    appendAssistantMessage(result.answer, "assistant", "message", threadId, result.provider);
    assistantElements.aiStatus.textContent = `Gemini trading analysis completed.`;
  } catch (error) {
    const reason = error instanceof Error ? error.message : "An unexpected assistant request failed.";
    appendAssistantMessage(`AI request failed: ${reason}`, "assistant", "message", threadId);
    assistantElements.aiStatus.textContent = `AI request failed: ${reason}`;
  } finally {
    assistantElements.send.disabled = false;
    assistantElements.input.focus();
  }
}

function submitAssistantMessage(input) {
  const text = input.trim();
  if (!text || !assistantAIEnabled) return;
  void submitAssistantQuestion(text);
}

function resetVoiceRecognition() {
  assistantVoiceRecognition = null;
  assistantElements.voiceInput.disabled = false;
  assistantElements.stopListening.disabled = true;
}

function startVoiceInput() {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) {
    assistantElements.voiceStatus.textContent = "Speech recognition is not supported by this browser.";
    assistantElements.voiceInput.disabled = true;
    return;
  }

  const recognition = new SpeechRecognition();
  assistantVoiceRecognition = recognition;
  recognition.lang = navigator.language || "en-US";
  recognition.interimResults = false;
  recognition.maxAlternatives = 1;
  assistantElements.voiceInput.disabled = true;
  assistantElements.stopListening.disabled = false;
  assistantElements.voiceStatus.textContent = "Listening… Speak your question, then review the transcript before sending.";
  recognition.onresult = (event) => {
    const transcript = event.results?.[0]?.[0]?.transcript?.trim();
    if (!transcript) {
      assistantElements.voiceStatus.textContent = "Speech recognition did not return a transcript.";
      return;
    }
    assistantElements.input.value = transcript.slice(0, 2_000);
    assistantElements.input.focus();
    assistantElements.voiceStatus.textContent = "Transcript added. Review it, then press Send.";
  };
  recognition.onerror = (event) => {
    assistantElements.voiceStatus.textContent = `Speech recognition failed: ${event.error || "unknown error"}.`;
  };
  recognition.onend = resetVoiceRecognition;
  try {
    recognition.start();
  } catch (error) {
    resetVoiceRecognition();
    const reason = error instanceof Error ? error.message : "microphone access failed";
    assistantElements.voiceStatus.textContent = `Voice input could not start: ${reason}`;
  }
}

function stopVoiceInput() {
  if (assistantVoiceRecognition) assistantVoiceRecognition.stop();
}

function readLastAssistantAnswer() {
  if (!("speechSynthesis" in window) || typeof SpeechSynthesisUtterance !== "function") {
    assistantElements.voiceStatus.textContent = "Text-to-speech is not supported by this browser.";
    return;
  }
  const thread = activeAssistantThread();
  const lastAnswer = [...(thread?.messages || [])].reverse().find((message) =>
    message.role === "assistant" && message.kind === "message",
  );
  if (!lastAnswer) {
    assistantElements.voiceStatus.textContent = "There is no assistant answer to read yet.";
    return;
  }

  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(lastAnswer.text);
  utterance.onend = () => {
    assistantElements.stopSpeaking.disabled = true;
    assistantElements.voiceStatus.textContent = "Finished reading the last assistant answer.";
  };
  utterance.onerror = (event) => {
    assistantElements.stopSpeaking.disabled = true;
    assistantElements.voiceStatus.textContent = `Text-to-speech failed: ${event.error || "unknown error"}.`;
  };
  assistantElements.stopSpeaking.disabled = false;
  assistantElements.voiceStatus.textContent = "Reading the last assistant answer.";
  window.speechSynthesis.speak(utterance);
}

function stopSpeaking() {
  if ("speechSynthesis" in window) window.speechSynthesis.cancel();
  assistantElements.stopSpeaking.disabled = true;
  assistantElements.voiceStatus.textContent = "Speech stopped.";
}

function initializeVoiceControls() {
  const supportsRecognition = Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
  const supportsSpeech = "speechSynthesis" in window && typeof SpeechSynthesisUtterance === "function";
  assistantElements.voiceInput.disabled = !supportsRecognition || !assistantAIEnabled;
  assistantElements.speakLast.disabled = !supportsSpeech;
  if (!supportsRecognition || !supportsSpeech) {
    assistantElements.voiceStatus.textContent = [
      !supportsRecognition ? "Voice input is unavailable in this browser." : "",
      !supportsSpeech ? "Text-to-speech is unavailable in this browser." : "",
    ].filter(Boolean).join(" ");
  }
}

assistantElements.form.addEventListener("submit", (event) => {
  event.preventDefault();
  submitAssistantMessage(assistantElements.input.value);
});

assistantElements.newChat.addEventListener("click", startNewAssistantChat);

assistantElements.quickActions.addEventListener("click", (event) => {
  const button = event.target instanceof Element
    ? event.target.closest("[data-ai-prompt]")
    : null;
  if (button) submitAssistantMessage(button.dataset.aiPrompt);
});

assistantElements.voiceInput.addEventListener("click", startVoiceInput);
assistantElements.stopListening.addEventListener("click", stopVoiceInput);
assistantElements.speakLast.addEventListener("click", readLastAssistantAnswer);
assistantElements.stopSpeaking.addEventListener("click", stopSpeaking);

elements.minimumRewardRisk.addEventListener("change", () => {
  setMinimumRewardRisk(elements.minimumRewardRisk.value);
});

panes.forEach((pane) => {
  pane.selector.addEventListener("change", () => setPaneTimeframe(pane, pane.selector.value));
});

presetButtons.forEach((button) => {
  button.addEventListener("click", () => {
    setPaneTimeframe(panes[0], button.dataset.left);
    setPaneTimeframe(panes[1], button.dataset.right);
  });
});

viewButtons.forEach((button) => {
  button.addEventListener("click", () => selectDashboardView(button.dataset.display));
});

elements.refreshButton.addEventListener("click", refresh);
window.addEventListener("resize", () => {
  panes.forEach((pane) => renderPane(pane));
  renderStrictDisplay();
});
initializeAssistant();
void initializeAssistantCloud();
initializeVoiceControls();
updatePresetSelection();
updateCandleCountdowns();
window.setInterval(updateCandleCountdowns, 1000);
refresh();
window.setInterval(refresh, REFRESH_INTERVAL);
