# Trading_Adesh — Flowstate BTC signal dashboard

A standalone, read-only BTCUSDT 1-minute and 5-minute market dashboard. It reads public spot candles and ticker information from Bybit and keeps both charts live over Bybit's public WebSocket; no account, API key, or exchange order connection is used. Confirmed BUY/SELL setups are marked on each chart.

## Run locally

From this directory, serve the static files with Python:

```powershell
py -m http.server 8000
```

Open `http://localhost:8000` in a browser. The dashboard fetches live public data from `api.bybit.com`; internet access is required.

## Public hosting

The repository includes `.github/workflows/deploy.yml`. Push to `main` or `master` (or manually run **Deploy BTC trading dashboard** in the Actions tab); the workflow enables GitHub Pages and publishes this dashboard. The completed run reports the public Pages URL. For the free GitHub Pages plan, the repository must be public.

The live feed connects directly from each visitor's browser to Bybit's public APIs. GitHub Pages does not proxy or store market data. A host or network that blocks Bybit WebSockets can still load the page but won't show streaming updates.

## Signal rules and limitations

The educational signal requires both a confirmed close beyond a recent two-candle swing (market-structure break) and a recent candle that wicks beyond a swing and closes back through it (liquidity sweep). The same rules run independently on closed 1-minute and 5-minute candles. Each timeframe has its own chart, signal, and historical BUY/SELL markers. The app displays an optional three-candle fair-value-gap observation and entry, stop-loss, and take-profit levels. A signal is suppressed when the nearest opposing swing offers less than two units of potential reward per unit of risk (risk:reward below 1:2); when no opposing swing is in range, the target is set at 2R. The risk:reward ratio is not a win-rate estimate or a guarantee of profit. The current unfinished candle is excluded from signal decisions.

The rules are a simplified, mechanical interpretation of ICT/SMC concepts and are not financial advice. They are not backtested or a recommendation to trade; one-minute market moves can be noisy. The dashboard never places orders.

## Check signal logic

```powershell
node --test tests/analysis.test.mjs
```
