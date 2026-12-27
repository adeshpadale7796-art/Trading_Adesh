import { analyzeCandles, findSignalMarkers, formatPrice } from "./analysis.js";

const BASE_URL = "https://api.bybit.com";
const LIVE_URL = "wss://stream.bybit.com/v5/public/spot";
const CANDLE_COUNT = 200;
const REFRESH_INTERVAL = 60_000;
const TIMEFRAME_MS = 60_000;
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
  chart: document.querySelector("#price-chart"),
  chartMessage: document.querySelector("#chart-message"),
  candleCount: document.querySelector("#candle-count"),
  signalCard: document.querySelector("#signal-card"),
  signalLabel: document.querySelector("#signal-label"),
  signalAction: document.querySelector("#signal-action"),
  signalSummary: document.querySelector("#signal-summary"),
  entry: document.querySelector("#entry-level"),
  stop: document.querySelector("#stop-level"),
  target: document.querySelector("#target-level"),
  reasons: document.querySelector("#signal-reasons"),
  error: document.querySelector("#error-message"),
};

let candles = [];
let liveCandle = null;
let currentSignal = null;
let signalMarkers = [];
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

function renderSignal(signal) {
  const setup = signal.action.toLowerCase();
  elements.signalCard.className = `signal-card ${setup}`;
  elements.signalLabel.textContent = signal.action === "WAIT" ? "NO CONFIRMED SETUP" : `${signal.action} SETUP · CLOSED CANDLE`;
  elements.signalAction.textContent = signal.action;
  elements.signalSummary.textContent = signal.summary;
  elements.entry.textContent = signal.entry == null ? "—" : formatPrice(signal.entry);
  elements.stop.textContent = signal.stop == null ? "—" : formatPrice(signal.stop);
  elements.target.textContent = signal.target == null ? "—" : formatPrice(signal.target);

  elements.reasons.replaceChildren(...signal.reasons.map((reason) => {
    const item = document.createElement("li");
    item.textContent = reason;
    return item;
  }));
}

function drawChart() {
  const canvas = elements.chart;
  const context = canvas.getContext("2d");
  if (!context || candles.length === 0) return;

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
  const chartCandles = liveCandle ? [...candles, liveCandle] : candles;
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
  const visibleMarkers = signalMarkers.filter((marker) => visibleIndexes.has(marker.time));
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

  if (currentSignal && currentSignal.entry != null) {
    const y = priceY(currentSignal.entry);
    context.strokeStyle = currentSignal.action === "BUY" ? "#42daa0" : "#f07173";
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

function applyLiveKline(row) {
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
    const index = candles.findIndex((item) => item.time === candle.time);
    if (index >= 0) candles[index] = candle;
    else candles.push(candle);
    candles.sort((a, b) => a.time - b.time);
    candles = candles.slice(-CANDLE_COUNT);
    liveCandle = null;
    currentSignal = analyzeCandles(candles);
    signalMarkers = findSignalMarkers(candles);
    renderSignal(currentSignal);
    const previous = candles[candles.length - 2];
    if (previous) {
      elements.priceChange.textContent = `${candle.close > previous.close ? "+" : ""}${(((candle.close / previous.close) - 1) * 100).toFixed(2)}% since previous candle`;
      elements.priceChange.className = `stat-change ${candle.close > previous.close ? "up" : candle.close < previous.close ? "down" : ""}`.trim();
    }
    elements.candleCount.textContent = `${candles.length} candles`;
  } else if (candle.time > candles[candles.length - 1].time) {
    liveCandle = candle;
  } else {
    liveCandle = null;
  }
  elements.lastPrice.textContent = formatPrice(candle.close);
  drawChart();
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
      args: ["kline.1.BTCUSDT", "tickers.BTCUSDT"],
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
        if (candles.length > 0) {
          renderMarketStats(ticker, candles[candles.length - 1], candles[candles.length - 2]?.close);
        }
      }
      if (message.topic === "kline.1.BTCUSDT" && Array.isArray(message.data)) {
        for (const row of message.data) applyLiveKline(row);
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

async function refresh() {
  if (isLoading) return;
  isLoading = true;
  elements.refreshButton.disabled = true;
  elements.error.hidden = true;
  setStatus("Refreshing market data…");

  try {
    const [klineResult, tickerResult] = await Promise.all([
      fetchJson(`/v5/market/kline?category=spot&symbol=BTCUSDT&interval=1&limit=${CANDLE_COUNT}`, "Candles"),
      fetchJson("/v5/market/tickers?category=spot&symbol=BTCUSDT", "Ticker"),
    ]);
    if (!Array.isArray(klineResult.list) || klineResult.list.length === 0) {
      throw new Error("Bybit did not return BTCUSDT one-minute candles.");
    }
    const currentTime = Date.now();
    const freshCandles = klineResult.list.map((row) => ({
      time: Number(row[0]),
      open: Number(row[1]),
      high: Number(row[2]),
      low: Number(row[3]),
      close: Number(row[4]),
      volume: Number(row[5]),
    })).filter((candle) =>
      Object.values(candle).every(Number.isFinite) &&
      candle.high >= candle.low &&
      candle.high >= Math.max(candle.open, candle.close) &&
      candle.low <= Math.min(candle.open, candle.close),
    ).sort((a, b) => a.time - b.time)
      .filter((candle) => candle.time + TIMEFRAME_MS <= currentTime);

    if (freshCandles.length < 12) {
      throw new Error("Not enough completed one-minute candles were returned by Bybit.");
    }
    const ticker = tickerResult.list && tickerResult.list[0];
    if (!ticker) throw new Error("Bybit did not return a BTCUSDT ticker.");

    candles = freshCandles;
    currentSignal = analyzeCandles(candles);
    signalMarkers = findSignalMarkers(candles);
    renderMarketStats(ticker, candles[candles.length - 1], candles[candles.length - 2].close);
    renderSignal(currentSignal);
    drawChart();
    elements.chartMessage.textContent = "";
    elements.candleCount.textContent = `${candles.length} candles`;
    elements.snapshotTime.textContent = `UPDATED ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}`;
    connectLiveFeed();
  } catch (error) {
    const message = error instanceof Error ? error.message : "An unexpected error occurred while loading market data.";
    elements.error.textContent = `${message} Check your connection and try again.`;
    elements.error.hidden = false;
    setStatus("Market data unavailable", true);
    if (candles.length === 0) elements.chartMessage.textContent = message;
  } finally {
    isLoading = false;
    elements.refreshButton.disabled = false;
  }
}

elements.refreshButton.addEventListener("click", refresh);
window.addEventListener("resize", drawChart);
refresh();
window.setInterval(refresh, REFRESH_INTERVAL);
