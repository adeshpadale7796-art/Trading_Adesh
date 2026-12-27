# Trading_Adesh — Flowstate BTC market dashboard

A read-only BTCUSDT spot dashboard using Bybit public market data. Display 1 keeps the existing independently selected charts, chart assistant, and Context (1D/4H), Structure (1H/15m), and Entry (5m/1m) workspaces. Display 2 adds a strict 15m/5m/1m setup view. Candles and ticker updates stream directly from Bybit; no account, API key, or exchange order connection is used.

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
- **All timeframes:** only the newest active ICT/SMC marker is displayed. A single closed-candle BOS, liquidity sweep, new FVG, or fresh supply/demand reaction is eligible when aligned with higher-timeframe structure.
- **5m/1m entry:** 1D/4H provide direction and liquidity, 1H/15m provide structure, and one aligned 5m/1m condition triggers an entry at the closed candle's price. The marker expires after three closed candles or if its stop or target is reached.

The dashboard opens on the 5m/1m Entry workspace; Context and Structure remain available from the preset buttons. Both charts can be changed independently with their timeframe selectors. The chart time axis labels candle opening times at a readable interval appropriate to the selected timeframe; times use the viewer's local timezone. A countdown beside each chart's price scale shows time remaining until the selected timeframe's next candle close. Each chart displays at most one recent, active marker, aligned with the higher-timeframe direction where available. Entry markers use the triggering candle close (no retest required), target the nearest available higher-timeframe swing liquidity, and expire after three closed candles or if the stop or target is reached. The qualified 5m/1m entry setup badge additionally applies the selected minimum reward-to-risk filter (1:1, 1:1.5, or 1:2; default 1:2); this threshold is not a win-rate estimate or a guarantee of profit. Forming candles are displayed but excluded from analysis until Bybit confirms their close.

## Strict multi-timeframe display

Use the Display 1 / Display 2 switch above the charts. Display 1 retains the original charts, assistant, and analysis. Display 2 shows fixed 15m, 5m, and 1m Bybit charts with a four-step checklist for each timeframe:

1. A confirmed swing-liquidity sweep.
2. A later closed-candle break of structure (BOS).
3. A subsequent retest of the broken level that closes on the breakout side.
4. A fresh, unfilled fair-value gap (FVG) formed after the retest.

Only a setup meeting all four steps in order on each of 15m, 5m, and 1m, with all three directions agreeing, is shown as a combined setup. BOS must follow the sweep within 20 closed candles, the retest must follow BOS within 12, and the unfilled FVG must form within 8 candles after the retest. Entry is referenced to the 1m FVG confirmation close; SL is beyond the sweep wick; TP uses the nearest qualifying opposing swing, or the selected minimum risk-to-reward when no opposing swing is available. Setups expire after three closed candles or when SL/TP is reached. The checklist is based on mechanical candle rules and is educational—not financial advice, a win-rate claim, or a guarantee.

## Built-in chart assistant

The chart assistant uses the same live Bybit candles and deterministic ICT/SMC rules as the dashboard; it does not call an external AI service and needs no API key. Enter commands such as `analyze 5m`, `switch right to 15m`, `set ratio 1:1.5`, or `track 1m`. Setup tracking adds an in-chat alert when a closed candle confirms or invalidates a 1m/5m setup, while the dashboard tab is open. Chats and tracking choices are stored in the current browser-tab session and can be switched from Chat history.

The rules are simplified, mechanical interpretations of ICT/SMC concepts—not financial advice, a backtested strategy, or a recommendation to trade. One-minute price action can be noisy. The dashboard never places orders.

## Check signal and structure logic

```powershell
node --test tests\analysis.test.mjs
```
