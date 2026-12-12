# solGain

solGain is a non-custodial Solana token terminal built with Next.js, TypeScript, and Tailwind. It provides a market screener, token research, wallet portfolio and transaction history, local-first watchlist, and a two-step quote/review/sign swap flow.

The screener starts with 50 live Birdeye tokens, shows the top 20, and can load additional 50-token pages. Its search bar accepts any valid Solana mint address and resolves it through the live overview endpoint; for names and tickers outside the loaded list it uses Birdeye token search. Selecting a result opens the same live-chart, watchlist, and Jupiter swap screen used by screener tokens.

## Local development

Requires Node.js 18.17 or newer and a Phantom-compatible Solana wallet for wallet features.

```bash
npm install
npm run dev
```

Open `http://localhost:3000`.

## Environment

```env
BIRDEYE_API_KEY=
HELIUS_API_KEY=
ALCHEMY_API_KEY=
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=
SUPABASE_SERVICE_ROLE_KEY=
SUPABASE_SECRET_KEY=
WALLET_AUTH_SECRET=
JUPITER_API_KEY=
COINGECKO_PRO_API_KEY=
COINGECKO_DEMO_API_KEY=
NEXT_PUBLIC_SITE_URL=
```

Only the Supabase URL is browser-visible. `SUPABASE_SERVICE_ROLE_KEY` (or its legacy alias `SUPABASE_SECRET_KEY`), `WALLET_AUTH_SECRET`, Birdeye, Helius, Alchemy, Jupiter, and CoinGecko keys stay server-only behind same-origin, rate-limited API routes. Never place a server secret in any `NEXT_PUBLIC_` value. Server-side Solana RPC requests try Helius, then Alchemy, then configured and public endpoints. `COINGECKO_PRO_API_KEY` is preferred and `COINGECKO_DEMO_API_KEY` is optional. The live news feed uses CoinGecko Analyst news when available and falls back to CoinDesk RSS if CoinGecko is unconfigured or unavailable; the UI identifies the active provider. Configure `COINGECKO_PRO_API_KEY` in the production host's server environment to prioritize CoinGecko headlines. Generate `WALLET_AUTH_SECRET` with `openssl rand -base64 48`. Copy `.env.example` to `.env.local` and populate the values for a new environment.

## Execution-Quality & Slippage Cost Analyzer

Built starting December 1, 2026 for the CoinGecko x Superteam Solana Hackathon, Trading & Financial Markets track, this feature measures the practical cost of trading rather than showing only a route quote.

- The token swap panel calculates its estimated output continuously, supports explicit quote refresh, and shows a CoinGecko-attributed pool-depth audit: best Solana venue, TVL, order size as a share of pool liquidity, thin-liquidity warning, and DEX/reference-price spread.
- History includes an **Execution Quality** panel. It loads for the connected wallet and also accepts any public Solana wallet. Supply the mint being inspected to compare indexed fills with one-minute market candles. It reports total execution drag, average slippage, best/worst fill, an A–F grade, and a per-trade breakdown.
- The markets screener refreshes live price and amount readouts, briefly highlighting increases green and decreases red.

Server routes use the following CoinGecko Onchain endpoints: `/onchain/networks/solana/tokens/{token_address}/pools`, `/onchain/simple/networks/solana/token_price/{addresses}`, `/onchain/networks/solana/wallets/{address}/trades`, `/onchain/wallets/{address}/pnl`, and `/onchain/networks/solana/pools/{pool_address}/ohlcv/minute?before_timestamp=…`. Pool/price reads are cached for 20 seconds and historical candles for 300 seconds.

The data client tries CoinGecko Pro with `x-cg-pro-api-key`, then CoinGecko Demo with `x-cg-demo-api-key` when Pro is absent, unauthorized, or rate-limited. If no keyed plan is available (including after December 31, 2026), it maps pool, reference-price, and one-minute candle requests to keyless GeckoTerminal v2. Wallet-only Analyst endpoints gracefully fall back to public Solana RPC discovery and clearly report when parsed fills are unavailable; it never fabricates execution metrics. This keeps the swap audit operational without exposing credentials or failing the interface when a hackathon plan expires.

## Jupiter target orders and DCA

The token screen can create Jupiter Trigger target-price orders and recurring DCA strategies when `JUPITER_API_KEY` is configured. This is deliberately separate from the instant swap flow: Jupiter Trigger authenticates with a wallet-signed challenge, then deposits the selected budget into a Jupiter/Privy-managed vault until the strategy fills or is cancelled. The UI requires an explicit acknowledgement before any deposit transaction is signed. Jupiter validates final minimum-size, interval, and supported-mint rules when the strategy is created.

## Alerts

For a Vercel Hobby deployment, [the alert-worker workflow](.github/workflows/alert-worker.yml) invokes the alert worker every five minutes. Add the same random value as `CRON_SECRET` in both Vercel and the GitHub repository's Actions secrets. Add `ALERT_CRON_URL` as a GitHub Actions secret with the full production URL, such as `https://your-app.vercel.app/api/alerts/run`. Run the workflow manually once after deployment to verify it. Vercel Pro or another scheduler can invoke the same protected route more frequently.

Run [the Supabase schema](supabase/schema.sql) after the existing migrations to persist alerts. Users can create price, liquidity, volume, and RugCheck-score alerts delivered only as browser push notifications. Push subscriptions are AES-256-GCM encrypted using `ALERT_ENCRYPTION_KEY` before storage.

Set VAPID subject/public/private keys plus `NEXT_PUBLIC_VAPID_PUBLIC_KEY` for browser push. The protected worker evaluates alerts, sends notifications, records delivery outcomes, and deduplicates threshold crossings. It uses current Birdeye REST data as the safe baseline. For a Birdeye WebSocket-capable plan, deploy a separate long-running broker that writes its streamed token updates into the same evaluation pipeline—the app does not expose provider API keys to browsers.

When no Birdeye key is configured, market data and charts report as unavailable. The application never substitutes simulated prices or charts for live provider data.

## Watchlist security

Watchlists save to browser storage immediately and sync to Supabase in the background when configured. On first sync, the connected wallet signs a one-time, human-readable message; no transaction is created. The server verifies that signature, issues an HTTP-only session cookie bound to that wallet, and performs database requests with the server-only Supabase secret key. Run [the wallet watchlist migration](supabase/migrations/20261118000000_create_wallet_watchlists.sql) in the Supabase SQL Editor. This makes each watchlist follow its wallet across devices without Supabase anonymous sign-ins.

Token-specific watched wallets are saved to local storage immediately and sync to `public.watched_wallets` after wallet sign-in when Supabase is configured. RugCheck and mint-authority results are cached in the browser and in `public.token_risk_snapshots`; a recent server snapshot is reused briefly and an older one can be served if providers are unavailable. `public.user_alerts` is the monitored alert store. If Supabase or wallet-sign-in configuration is unavailable, newly configured alerts remain explicitly marked as local-only in this browser and will not be monitored by the server worker.

## Wallet intelligence

`/wallets` links to token-specific activity; each token page has a **Wallets** tab for recent token transfers, early-buyer timing, possible same-slot/shared-funding relationships, and buy/sell amount filters. Wallet watch toggles are stored locally first and sync after wallet sign-in. Token-specific reads use the Helius enhanced transaction API when configured, then the existing Helius/Alchemy/configured/public RPC sequence. Results are cached briefly and partial failures leave the rest of the terminal usable.

The global `/wallets` view does not fabricate a profitable-wallet leaderboard. Recent transfer activity is limited to the provider's indexed sample and does not establish wallet profitability, creator identity, or coordinated ownership. Liquidity and concentration trends require persistent history and are not represented as alerts here.

## Production checks

```bash
npm run verify
npm start
```

`verify` runs TypeScript validation, linting, and the production build. The included GitHub Actions workflow runs the same checks on pull requests and pushes to `main`. `GET /api/health` provides a no-cache readiness response without exposing credentials.

## Deployment

Deploy to Vercel or another Node-compatible host, set the environment values there, and serve the site over HTTPS. Set `NEXT_PUBLIC_SITE_URL` to the deployed site URL. solGain includes a content security policy, endpoint input validation, request timeouts, and an in-process rate-limit backstop; use a shared edge/store rate limiter for multi-instance production deployment.

## Risk

solGain is not an exchange, custodian, auditor, or investment adviser. Verify every token address and transaction in your wallet before signing. Safety scores and market data can be delayed, incomplete, or incorrect.
