# Empire Assistant

**Empire Assistant powered by Empire Trade Markets** is a responsive, installable trading research workspace for mobile and desktop. It is designed for manual trading decisions only: it does not connect to a broker, submit orders, or execute trades.

## Project structure

```text
empire-assistant/
├── index.html                         # Complete frontend: HTML + CSS + JavaScript
├── manifest.webmanifest               # PWA installation metadata
├── sw.js                              # Offline app-shell cache
├── assets/
│   ├── favicon.svg                    # Browser icon
│   └── apple-touch-icon.png           # iPhone/iPad home-screen icon
└── supabase/
    ├── config.toml
    └── functions/
        └── empire-api/
            └── index.ts               # Secure market-data + AI gateway
```

## Features in this build

- Responsive institutional-style terminal for phones, tablets and desktop.
- Overview dashboard, FX watchlist, chart panel, AI research workspace, risk estimator and trade journal.
- Interactive candlestick chart powered by Lightweight Charts when its CDN library is available; an illustrative fallback chart is shown if it is not.
- Sample prices and sample candles are explicitly labelled. They are not live prices and must never be used to make trading decisions.
- Twelve Data quote and candle endpoints are called through a Supabase Edge Function. Provider API keys stay server-side.
- Gemini AI requests are proxied through the same Edge Function. The AI is instructed not to invent live prices or execute trades.
- Trade journal uses IndexedDB on the current browser/device; CSV export is available.
- Watchlist, display preferences and checklist state use local browser storage.
- PWA manifest and service worker provide an installable app shell and limited offline loading.

## 1. Publish the frontend with GitHub Pages

1. Create a GitHub repository, for example `empire-assistant`.
2. Upload the files and folders exactly as shown above. Do not upload a ZIP.
3. In the repository, open **Settings → Pages**.
4. Choose **Deploy from a branch**, select `main` and `/ (root)`, then save.
5. Open the published HTTPS URL. The app can be installed from a supported browser.

GitHub Pages hosts the static frontend only. The Supabase function must be deployed separately.

## 2. Create and configure Supabase

1. Create a Supabase project.
2. Install the Supabase CLI on a computer, or use another supported deployment environment. GitHub mobile alone cannot deploy Edge Functions.
3. Link the project and deploy the function:

```bash
supabase login
supabase link --project-ref YOUR_PROJECT_REF
supabase functions deploy empire-api --no-verify-jwt
```

The function is configured for public invocation so the static GitHub Pages app can call it with the project's public anon/publishable key. **This is not production-grade user authentication.** Before public launch, add Supabase Auth or another verified identity layer, durable rate limiting (for example an API gateway/Edge rate limiter), abuse monitoring, and strict origin restrictions. The simple in-memory rate limiter in this function is best-effort only and may reset when the edge isolate restarts.

### Set server-side secrets

Set secrets using the Supabase CLI (never paste these into `index.html`):

```bash
supabase secrets set TWELVE_DATA_API_KEY=YOUR_TWELVE_DATA_KEY
supabase secrets set GEMINI_API_KEY=YOUR_GEMINI_KEY
```

Optional configuration:

```bash
supabase secrets set GEMINI_MODEL=gemini-2.5-flash
supabase secrets set APP_ALLOWED_ORIGIN=https://YOUR-USERNAME.github.io
supabase secrets set SUPABASE_ANON_KEY=YOUR_PROJECT_ANON_KEY
```

The function supports `health`, `quotes`, `candles` and `assistant` actions. Twelve Data and Gemini availability, quotas, supported instruments, model names and pricing depend on the provider's current plan and account. Confirm these directly before enabling paid use.

## 3. Connect the app

1. Open the published site and go to **Settings & connections**.
2. Enter your Supabase project URL, such as `https://YOUR_PROJECT_REF.supabase.co`.
3. Enter the project's public anon/publishable key. Never use a service-role key here.
4. Save, then select **Test backend**.
5. Test market data and AI separately after setting the server-side secrets.

## Important limitations and safety

- This is a feature-rich starter implementation, not a certified or production-hardened financial platform. Test thoroughly before relying on it.
- No broker integration, account balance sync, order placement, trade execution, economic calendar, news feed, multi-user cloud journal, or cross-device journal sync is included.
- The current chart uses sample candles in the frontend build. The backend includes a live candle endpoint for the next chart integration; do not mistake the sample chart for real market history.
- The risk calculator is deliberately limited to USD accounts and selected USD-quoted major FX pairs where an approximate standard-lot pip value can be used. It does not calculate exact broker margin, swaps, commissions, spread, slippage, or contract differences. Do not use its output as an order instruction.
- Local journal records are stored in IndexedDB on one browser/device. Export backups regularly. Clearing browser data can delete records.
- The app loads Google Fonts and Lightweight Charts from third-party CDNs. Offline mode caches only the local app shell; third-party assets and backend features need internet access.
- Before production use, add authentication, persistent rate limits, server-side schema validation and quotas, security headers/CSP, monitoring, backups, tests, privacy disclosures and an independent security review.

## Technology

- Vanilla HTML, CSS and JavaScript in one frontend file for easier phone-based editing.
- Lightweight Charts for financial chart rendering.
- Supabase Edge Functions (Deno/TypeScript) for server-side API proxying.
- Twelve Data for market data and Gemini for AI responses.
- IndexedDB and localStorage for device-local persistence.

## Brand

**Empire Assistant powered by Empire Trade Markets**
