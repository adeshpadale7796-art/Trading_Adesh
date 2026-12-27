# Trading_Adesh — Flowstate BTC market dashboard

A read-only BTCUSDT spot dashboard using Bybit public market data. Display 1 includes independently selected charts, market analysis, a Gemini trading agent, and Context (1D/4H), Structure (1H/15m), and Entry (5m/1m) workspaces. Display 2 adds a strict 15m/5m/1m setup view. Candles and ticker updates stream directly from Bybit; no account or exchange order connection is used.

## Run locally

To run the dashboard, serve the static files from this directory:

```powershell
py -m http.server 8000
```

Open `http://localhost:8000` in a browser. Internet access is required to load `api.bybit.com` and its public WebSocket feed.

To use the Gemini trading agent locally, start the backend in a second PowerShell window. A Gemini API key is required; get one from Google AI Studio and keep it only in the backend environment:

```powershell
cd backend
py -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
$env:LOCAL_DEV_MODE = "true"
$env:GEMINI_API_KEY = "your-gemini-api-key"
uvicorn app:app --host 127.0.0.1 --port 8080
```

The local dashboard detects `localhost:8000` and calls this backend directly. Local development does not require Firebase; API keys remain on the backend, and local chat history stays in the browser session. Do not set `LOCAL_DEV_MODE` on a public deployment.

## Public hosting

The repository includes `.github/workflows/deploy.yml`. Push to `main` or `master` (or manually run **Deploy BTC trading dashboard** in the Actions tab); the workflow enables GitHub Pages and publishes this dashboard. The completed run reports the public Pages URL. For the free GitHub Pages plan, the repository must be public.

The live feed connects directly from each visitor's browser to Bybit. GitHub Pages does not proxy or store market data. A host or network that blocks Bybit WebSockets can still load historical candles but won't show streaming updates.

## Gemini trading agent, voice, and Firebase

The Gemini trading agent accepts natural-language BTC market questions through a FastAPI backend. It sends recent public Bybit candle snapshots and the dashboard's current indicator analysis to the Gemini API. Google AI Studio may offer free-tier API access, subject to project eligibility, quotas, and Google's current terms; it is not unlimited or guaranteed free. No OpenAI/GPT provider is used. Gemini API keys stay on the backend; the browser never receives them. Conversation history is stored in Firestore under a Firebase anonymous user when cloud hosting is configured, or in the browser session for local development. The agent provides analysis only and does not place trades.

Voice input uses the browser's Web Speech recognition and requires microphone permission; the browser may use its own speech service. Spoken answers use browser text-to-speech. Audio is not sent to the Flowstate API.

### Configure Firebase and deploy

The existing GitHub Pages deployment remains a static fallback and cannot route `/api` requests to FastAPI. Its workflow deliberately disables Firebase features; charts and voice still work there. Firebase Hosting is the full-stack deployment target. The Firebase workflow is skipped until its GitHub repository variables are set.

1. Create a Firebase project and register a Web app. Enable **Anonymous** under Authentication sign-in providers, create a **Cloud Firestore** database, and register **reCAPTCHA v3** in App Check.
2. Copy the Web app's `apiKey`, `authDomain`, `projectId`, and `appId`, plus the App Check reCAPTCHA site key, into [firebase-config.js](./firebase-config.js). Leave `apiBaseUrl` empty for Firebase Hosting; for local development, set it to `http://localhost:8080`. These client configuration values are public, not provider secrets.
3. Create a Secret Manager secret named `GEMINI_API_KEY` in the same Google Cloud project. Put the Gemini API key in Secret Manager only—never in `firebase-config.js`, the browser, or Git.
4. Enable Cloud Run, Cloud Build, Artifact Registry, Firebase Hosting, Firestore, Identity Toolkit, and Secret Manager APIs. Configure GitHub Workload Identity Federation and grant the deploy service account permission to build/deploy Cloud Run, deploy Firebase Hosting/Firestore rules, and act as the Cloud Run service account. Grant the Cloud Run runtime service account `Secret Manager Secret Accessor` on the Gemini API secret.
5. Add these **Actions variables** in the GitHub repository: `FIREBASE_PROJECT_ID`, `GCP_WORKLOAD_IDENTITY_PROVIDER` (full provider resource name), and `GCP_SERVICE_ACCOUNT` (deploy service-account email). The [Firebase deployment workflow](./.github/workflows/deploy-firebase.yml) then deploys the API and hosting/rules on pushes to `main` or `master`.
6. Configure the Firebase Hosting domain as an authorized domain for Authentication and as an allowed reCAPTCHA domain. Use the `*.web.app` URL for the full-stack app; GitHub Pages does not proxy the AI endpoint.

Cloud Run/Cloud Build may require a Google Cloud billing account even when use stays within free quotas. Gemini API plans and rate limits are controlled by Google. The API requires Firebase Authentication and App Check; it applies a 12-requests-per-minute per-user limit in each API instance. Review pricing before enabling the Gemini key.

For a Firebase-backed local deployment, set `FIREBASE_PROJECT_ID` and `GEMINI_API_KEY` in the backend environment, configure Firebase in `firebase-config.js`, and run Uvicorn from `backend/` on port 8080. For a public deployment, do not set `LOCAL_DEV_MODE` or disable App Check.

## Timeframes and analysis

- **1D/4H context:** pivot-based directional bias, recent swing liquidity sweeps, and supply/demand zones.
- **1H/15m structure:** trend, closed-candle break of structure (BOS), reversal/CHoCH, the latest confirmed order block, an unfilled fair-value gap, and liquidity.
- **All timeframes:** only the newest active ICT/SMC marker is displayed. A single closed-candle BOS, liquidity sweep, new FVG, or fresh supply/demand reaction is eligible when aligned with higher-timeframe structure.
- **5m/1m entry:** 1D/4H provide direction and liquidity, 1H/15m provide structure, and one aligned 5m/1m condition triggers an entry at the closed candle's price. The marker expires after three closed candles or if its stop or target is reached.

The dashboard opens on the 5m/1m Entry workspace; Context and Structure remain available from the preset buttons. Both charts can be changed independently with their timeframe selectors. The chart time axis labels candle opening times at a readable interval appropriate to the selected timeframe; times use the viewer's local timezone. A countdown beside each chart's price scale shows time remaining until the selected timeframe's next candle close. Each chart displays at most one recent, active marker, aligned with the higher-timeframe direction where available. Entry markers use the triggering candle close (no retest required), target the nearest available higher-timeframe swing liquidity, and expire after three closed candles or if the stop or target is reached. The qualified 5m/1m entry setup badge additionally applies the selected minimum reward-to-risk filter (1:1, 1:1.5, or 1:2; default 1:2); this threshold is not a win-rate estimate or a guarantee of profit. Forming candles are displayed but excluded from analysis until Bybit confirms their close.

## Strict multi-timeframe display

Use the Display 1 / Display 2 switch above the charts. Display 1 retains the original charts, Gemini trading agent, and analysis. Display 2 shows fixed 15m, 5m, and 1m Bybit charts with a four-step checklist for each timeframe:

1. A confirmed swing-liquidity sweep.
2. A later closed-candle break of structure (BOS).
3. A subsequent retest of the broken level that closes on the breakout side.
4. A fresh, unfilled fair-value gap (FVG) formed after the retest.

Only a setup meeting all four steps in order on each of 15m, 5m, and 1m, with all three directions agreeing, is shown as a combined setup. BOS must follow the sweep within 20 closed candles, the retest must follow BOS within 12, and the unfilled FVG must form within 8 candles after the retest. Entry is referenced to the 1m FVG confirmation close; SL is beyond the sweep wick; TP uses the nearest qualifying opposing swing, or the selected minimum risk-to-reward when no opposing swing is available. Setups expire after three closed candles or when SL/TP is reached. The checklist is based on mechanical candle rules and is educational—not financial advice, a win-rate claim, or a guarantee.

## Gemini trading agent

Ask the Gemini agent questions in natural language, such as “What is the higher-timeframe bias?” or “What confirms or invalidates the current 5m setup?” Each request includes recent candles and the dashboard's measured trend, liquidity, structure, and signal data. Use the dashboard controls—not chat commands—to change chart timeframes and minimum risk-to-reward. The agent does not execute orders.

The rules are simplified, mechanical interpretations of ICT/SMC concepts—not financial advice, a backtested strategy, or a recommendation to trade. One-minute price action can be noisy. The dashboard never places orders.

## Tests

```powershell
node --test
python -m pytest -q backend\test_app.py
```
