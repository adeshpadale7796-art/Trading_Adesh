# Trading_Adesh — Flowstate BTC signal dashboard

A standalone, read-only BTCUSDT one-minute market dashboard. It reads public spot candles and ticker information from Bybit and keeps the chart live over Bybit's public WebSocket; no account, API key, or exchange order connection is used. Confirmed BUY/SELL setups are marked on the chart.

## Run locally

From this directory, serve the static files with Python:

```powershell
py -m http.server 8000
```

Open `http://localhost:8000` in a browser. The dashboard fetches live public data from `api.bybit.com`; internet access is required.

## Public hosting

The repository includes `.github/workflows/deploy.yml`. Create a public GitHub repository for this project, push these project files, select **Settings → Pages → Build and deployment → GitHub Actions**, and push to `main` or `master` (or manually run **Deploy BTC trading dashboard** in the Actions tab). The workflow publishes this dashboard and reports its public Pages URL. For the free GitHub Pages plan, the repository must be public.

The live feed connects directly from each visitor's browser to Bybit's public APIs. GitHub Pages does not proxy or store market data. A host or network that blocks Bybit WebSockets can still load the page but won't show streaming updates.

## Signal rules and limitations

The educational signal requires both a confirmed close beyond a recent two-candle swing (market-structure break) and a recent candle that wicks beyond a swing and closes back through it (liquidity sweep). Confirmed historical setups are marked BUY or SELL on the chart. The app displays an optional three-candle fair-value-gap observation and illustrative entry, stop-reference, and 1.5R levels. Signals use closed one-minute candles only; the current unfinished candle is excluded.

The rules are a simplified, mechanical interpretation of ICT/SMC concepts and are not financial advice. They are not backtested or a recommendation to trade; one-minute market moves can be noisy. The dashboard never places orders.

## Check signal logic

```powershell
node --test tests/analysis.test.mjs
```
