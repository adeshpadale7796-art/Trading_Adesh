import { analyzeCandles, findSignalMarkers, formatPrice } from "./analysis.js";

const BASE_URL = "https://api.bybit.com";
const LIVE_URL = "wss://stream.bybit.com/v5/public/spot";
const CANDLE_COUNT = 200;
const REFRESH_INTERVAL = 60_000;
const LIVE_RETRY_DELAY = 3_000;
const LIVE_PING_INTERVAL = 20_000;
const numberFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

const elements = {
  status: document.querySelector("#connection-status"),
  snapshotTime: document.querySelector("#snapshot-time"),
  refreshButton: document.querySelector("#refresh-button"),
  lastPrice: document.querySelector("#last-price"),
  priceChange: document.querySelector("#price-change"),
  dayHigh: document.querySelector("#day-high"),
  dayLow: document.querySelector("#day-low"),
  dayTurnover: document.querySelector("#day-turnover"),
  error: document.querySelector("#error-message"),
};

function createFrame(interval, label, durationMs) {
  return {
    interval,
    label,
    durationMs,
    candles: [],
    liveCandle: null,
    currentSignal: null,
    signalMarkers: [],
    canvas: document.querySelector(`#price-chart-${interval}m`),
    chartMessage: document.querySelector(`#chart-message-${interval}m`),
    candleCount: document.querySelector(`#candle-count-${interval}m`),
    signalCard: document.querySelector(`#signal-card-${interval}m`),
    signalLabel: document.querySelector(`#signal-label-${interval}m`),
    signalAction: document.querySelector(`#signal-action-${interval}m`),
    signalSummary: document.querySelector(`#signal-summary-${interval}m`),
    entry: document.querySelector(`#entry-level-${interval}m`),
    stop: document.querySelector(`#stop-level-${interval}m`),
    target: document.querySelector(`#target-level-${interval}m`),
    rewardRisk: document.querySelector(`#reward-risk-${interval}m`),
    reasons: document.querySelector(`#signal-reasons-${interval}m`),
  };
}

const frames = {
  "1": createFrame("1", "1-minute", 60_000),
  "5": createFrame("5", "5-minute", 300_000),
};

let isLoading = false;
let liveSocket = null;
let liveRetry = null;
let livePing = null;

function setStatus(message, isError = false) {
  elements.status.textContent = message;
  elements.status.classList.toggle("error", isError);
}

function formatTurnover(value) {
  if (!Number.isFinite(value)) return "—";
  return numberFormat.format(value);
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
  elements.priceChange.textContent = `${change > 0 ? "+" : ""}${change.toFixed(2)}% since previous candle`;
}

function renderSignal(frame, signal) {
  const setup = signal.action.toLowerCase();
  frame.signalCard.className = `signal-card ${setup}`;
  frame.signalLabel.textContent = signal.action === "WAIT" ? "NO CONFIRMED SETUP" : `${signal.action} SETUP · CLOSED CANDLE`;
  frame.signalAction.textContent = signal.action;
  frame.signalSummary.textContent = signal.summary;
  frame.entry.textContent = signal.entry == null ? "—" : formatPrice(signal.entry);
  frame.stop.textContent = signal.stop == null ? "—" : formatPrice(signal.stop);
  frame.target.textContent = signal.target == null ? "—" : formatPrice(signal.target);
  frame.rewardRisk.textContent = signal.rewardRisk == null ? "—" : `1:${signal.rewardRisk.toFixed(2)}`;

  frame.reasons.replaceChildren(...signal.reasons.map((reason) => {
    const item = document.createElement("li");
    item.textContent = reason;
    return item;
  }));
}

function drawChart(frame) {
  const canvas = frame.canvas;
  const context = canvas.getContext("2d");
  if (!context || frame.candles.length === 0) return;

  const bounds = canvas.getBoundingClientRect();
  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.max(1, Math.floor(bounds.width * ratio));
  canvas.height = Math.max(1, Math.floor(bounds.height * ratio));
  context.setTransform(ratio, 0, 0, ratio, 0, 0);

  const width = bounds.width;
  const height = bounds.height;
  const rightGutter = 70;
  const leftGutter = 5;
  const topGutter = 14;
  const bottomGutter = 23;
  const plotWidth = width - leftGutter - rightGutter;
  const plotHeight = height - topGutter - bottomGutter;
  const chartCandles = frame.liveCandle ? [...frame.candles, frame.liveCandle] : frame.candles;
  const visible = chartCandles.slice(-75);
  const minPrice = Math.min(...visible.map((candle) => candle.low));
  const maxPrice = Math.max(...visible.map((candle) => candle.high));
  const padding = (maxPrice - minPrice) * 0.08 || maxPrice * 0.0002;
  const bottom = minPrice - padding;
  const top = maxPrice + padding;
  const priceY = (value) => topGutter + ((top - value) / (top - bottom)) * plotHeight;
  const slot = plotWidth / visible.length;
  const candleWidth = Math.max(2, Math.min(8, slot * 0.58));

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
  const visibleMarkers = frame.signalMarkers.filter((marker) => visibleIndexes.has(marker.time));
  for (const marker of visibleMarkers) {
    const index = visibleIndexes.get(marker.time);
    const candle = visible[index];
    const x = leftGutter + slot * index + slot / 2;
    const isBuy = marker.action === "BUY";
    const markerY = isBuy
      ? Math.min(height - bottomGutter - 8, priceY(candle.low) + 12)
      : Math.max(topGutter + 8, priceY(candle.high) - 12);
    const color = isBuy ? "#42daa0" : "#f07173";
    context.fillStyle = color;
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

  const firstTime = new Date(visible[0].time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const lastTime = new Date(visible[visible.length - 1].time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  context.fillStyle = "#84939e";
  context.textAlign = "left";
  context.textBaseline = "bottom";
  context.fillText(firstTime, leftGutter, height - 3);
  context.textAlign = "right";
  context.fillText(lastTime, leftGutter + plotWidth, height - 3);

  if (frame.currentSignal && frame.currentSignal.entry != null) {
    const y = priceY(frame.currentSignal.entry);
    context.strokeStyle = frame.currentSignal.action === "BUY" ? "#42daa0" : "#f07173";
    context.globalAlpha = 0.8;
    context.setLineDash([4, 4]);
    context.beginPath();
    context.moveTo(leftGutter, y);
    context.lineTo(leftGutter + plotWidth, y);
    context.stroke();
    context.setLineDash([]);
    context.globalAlpha = 1;
  }
}

function validCandle(candle) {
  return Object.values(candle).every(Number.isFinite) &&
    candle.high >= candle.low &&
    candle.high >= Math.max(candle.open, candle.close) &&
    candle.low <= Math.min(candle.open, candle.close);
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
    frame.currentSignal = analyzeCandles(frame.candles);
    frame.signalMarkers = findSignalMarkers(frame.candles);
    renderSignal(frame, frame.currentSignal);
    if (frame.interval === "1") {
      const previous = frame.candles[frame.candles.length - 2];
      if (previous) {
        elements.priceChange.textContent = `${candle.close > previous.close ? "+" : ""}${(((candle.close / previous.close) - 1) * 100).toFixed(2)}% since previous candle`;
        elements.priceChange.className = `stat-change ${candle.close > previous.close ? "up" : candle.close < previous.close ? "down" : ""}`.trim();
      }
    }
    frame.candleCount.textContent = `${frame.candles.length} candles`;
  } else if (frame.candles.length > 0 && candle.time > frame.candles[frame.candles.length - 1].time) {
    frame.liveCandle = candle;
  } else {
    frame.liveCandle = null;
  }
  if (frame.interval === "1") elements.lastPrice.textContent = formatPrice(candle.close);
  drawChart(frame);
}

function scheduleLiveReconnect() {
  if (liveRetry !== null) window.clearTimeout(liveRetry);
  liveRetry = window.setTimeout(() => {
    liveRetry = null;
    connectLiveFeed();
  }, LIVE_RETRY_DELAY);
}

function connectLiveFeed() {
  if (liveSocket && (liveSocket.readyState === WebSocket.OPEN || liveSocket.readyState === WebSocket.CONNECTING)) return;
  setStatus("Connecting live price feed…");
  try {
    liveSocket = new WebSocket(LIVE_URL);
  } catch (error) {
    setStatus("Live feed unavailable; retrying…", true);
    scheduleLiveReconnect();
    return;
  }

  liveSocket.addEventListener("open", () => {
    liveSocket.send(JSON.stringify({
      op: "subscribe",
      args: ["kline.1.BTCUSDT", "kline.5.BTCUSDT", "tickers.BTCUSDT"],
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
        const ticker = message.data;
        const oneMinuteCandles = frames["1"].candles;
        if (oneMinuteCandles.length > 0) {
          renderMarketStats(ticker, oneMinuteCandles[oneMinuteCandles.length - 1], oneMinuteCandles[oneMinuteCandles.length - 2]?.close);
        }
      }
      const klineMatch = /^kline\.([15])\.BTCUSDT$/.exec(message.topic || "");
      if (klineMatch && Array.isArray(message.data)) {
        const frame = frames[klineMatch[1]];
        for (const row of message.data) applyLiveKline(frame, row);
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

function parseClosedCandles(result, frame, currentTime) {
  if (!Array.isArray(result.list) || result.list.length === 0) {
    throw new Error(`Bybit did not return BTCUSDT ${frame.label} candles.`);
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
    .filter((candle) => candle.time + frame.durationMs <= currentTime);

  if (candles.length < 12) {
    throw new Error(`Not enough completed BTCUSDT ${frame.label} candles were returned by Bybit.`);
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
    const [oneMinuteResult, fiveMinuteResult, tickerResult] = await Promise.all([
      fetchJson(`/v5/market/kline?category=spot&symbol=BTCUSDT&interval=1&limit=${CANDLE_COUNT}`, "1-minute candles"),
      fetchJson(`/v5/market/kline?category=spot&symbol=BTCUSDT&interval=5&limit=${CANDLE_COUNT}`, "5-minute candles"),
      fetchJson("/v5/market/tickers?category=spot&symbol=BTCUSDT", "Ticker"),
    ]);
    const currentTime = Date.now();
    const ticker = tickerResult.list && tickerResult.list[0];
    if (!ticker) throw new Error("Bybit did not return a BTCUSDT ticker.");

    for (const [interval, result] of [["1", oneMinuteResult], ["5", fiveMinuteResult]]) {
      const frame = frames[interval];
      frame.candles = parseClosedCandles(result, frame, currentTime);
      if (frame.liveCandle && frame.liveCandle.time <= frame.candles[frame.candles.length - 1].time) {
        frame.liveCandle = null;
      }
      frame.currentSignal = analyzeCandles(frame.candles);
      frame.signalMarkers = findSignalMarkers(frame.candles);
      renderSignal(frame, frame.currentSignal);
      drawChart(frame);
      frame.chartMessage.textContent = "";
      frame.candleCount.textContent = `${frame.candles.length} candles`;
    }
    const oneMinuteCandles = frames["1"].candles;
    renderMarketStats(ticker, oneMinuteCandles[oneMinuteCandles.length - 1], oneMinuteCandles[oneMinuteCandles.length - 2].close);
    elements.snapshotTime.textContent = `UPDATED ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}`;
    connectLiveFeed();
  } catch (error) {
    const message = error instanceof Error ? error.message : "An unexpected error occurred while loading market data.";
    elements.error.textContent = `${message} Check your connection and try again.`;
    elements.error.hidden = false;
    setStatus("Market data unavailable", true);
    for (const frame of Object.values(frames)) {
      if (frame.candles.length === 0) frame.chartMessage.textContent = message;
    }
  } finally {
    isLoading = false;
    elements.refreshButton.disabled = false;
  }
}

elements.refreshButton.addEventListener("click", refresh);
window.addEventListener("resize", () => Object.values(frames).forEach(drawChart));
refresh();
window.setInterval(refresh, REFRESH_INTERVAL);
