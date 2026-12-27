# Trading_Adesh — Flowstate BTC market dashboard

A read-only BTCUSDT spot dashboard using Bybit public market data. Compare two independently selected charts, or switch between the Context (1D/4H), Structure (1H/15m), and Entry (5m/1m) workspaces. Candles and ticker updates stream directly from Bybit; no account, API key, or exchange order connection is used.

## Run locally

From this directory, serve the static files with Python:

```powershell
py -m http.server 8000
```

Open `http://localhost:8000` in a browser. Internet access is required to load `api.bybit.com` and its public WebSocket feed.

## Public hosting

The repository includes `.github/workflows/deploy.yml`. Push to `main` or `master` (or manually run **Deploy BTC trading dashboard** in the Actions tab); the workflow enables GitHub Pages and publishes this dashboard. The completed run reports the public Pages URL. For the free GitHub Pages plan, the repository must be public.

The live feed connects directly from each visitor's browser to Bybit. GitHub Pages does not proxy or store market data. A host or network that blocks Bybit WebSockets can still load historical candles but won't show streaming updates.

## Timeframes and analysis

- **1D/4H context:** pivot-based directional bias, recent swing liquidity sweeps, and supply/demand zones.
- **1H/15m structure:** trend, closed-candle break of structure (BOS), reversal/CHoCH, the latest confirmed order block, an unfilled fair-value gap, and liquidity.
- **5m/1m entry:** closed-candle sweep-and-break setups, chart markers, and entry/stop/target reference levels.

The dashboard opens on the 5m/1m Entry workspace; Context and Structure remain available from the preset buttons. Both charts can be changed independently with their timeframe selectors. The chart time axis labels candle opening times at a readable interval appropriate to the selected timeframe; times use the viewer's local timezone. A countdown beside each chart's price scale shows time remaining until the selected timeframe's next candle close. Higher timeframes are context only; BUY/SELL entry setups are evaluated on the 5m and 1m charts. The entry charts show a prominent BUY/SELL setup badge with its risk:reward when a setup qualifies, or WAIT when none does. Confirmed historical BUY/SELL markers are shown on those charts, with entry, stop-loss (SL), and take-profit (TP) reference lines for the latest visible setup. A setup is suppressed when the nearest opposing swing offers less than two units of potential reward per unit of risk (risk:reward below 1:2); when no opposing swing is in range, the reference target is set at 2R. This is a risk/reward threshold, not a win-rate estimate or a guarantee of profit. Forming candles are displayed but excluded from analysis until Bybit confirms their close.

The rules are simplified, mechanical interpretations of ICT/SMC concepts—not financial advice, a backtested strategy, or a recommendation to trade. One-minute price action can be noisy. The dashboard never places orders.

## Check signal and structure logic

```powershell
node --test tests\analysis.test.mjs
```
