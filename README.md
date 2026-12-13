# SolGain — Solana Token Intelligence & Pre-Sign Safety Terminal

SolGain is a non-custodial Solana token research and execution terminal for traders who want to inspect market quality, on-chain risk signals, and swap execution conditions before they sign a transaction.

## Live Application

[https://sol-gain.vercel.app](https://sol-gain.vercel.app)

## Overview: Problem & Solution

Solana memecoin traders can lose funds when a token has an active mint or freeze authority, concentrated holders, weak or removable liquidity, or a route whose price impact is not understood until after a wallet prompt appears. Fast-moving markets also make it easy to swap against stale quotes or insufficient balances.

SolGain puts research and execution checks in one flow. It surfaces live token and pool data, inspects mint authorities through Solana RPC, incorporates RugCheck liquidity and holder evidence, calculates route and pool-depth warnings, and simulates a wallet-specific Jupiter order before it can be signed. SolGain does not custody assets or private keys: a connected wallet signs the final transaction.

## Core Features

### Live market and pool-depth discovery

- Lists, searches, and resolves Solana tokens through Birdeye when a `BIRDEYE_API_KEY` is configured, with GeckoTerminal and DexScreener fallbacks for market discovery, token lookup, and candles.
- Shows token price, liquidity, market-cap/FDV data, holders when available, historical charts, community links, and curated market/news context.
- Audits up to three liquid Solana pools with CoinGecko Onchain. CoinGecko Pro is preferred, CoinGecko Demo is supported, and GeckoTerminal is the keyless fallback.
- Compares pool price with the reference price, reports TVL, 24-hour pool volume, DEX venue, order size as a percentage of pool reserves, and thin-liquidity warnings.

### On-chain token-risk and authority audits

- Reads SPL mint metadata through configured Solana RPC endpoints to determine whether mint and freeze authorities are disabled.
- Retrieves RugCheck report data for holder concentration, reported LP lock/burn percentage, risk entries, and bundle signals.
- Combines the available authority, holder, liquidity, and verification evidence into a transparent risk classification. A risk result is an informational signal, not a security audit or investment recommendation.
- Caches recent scans in the browser and persists server-side snapshots in Supabase so recent safety results can be reused during temporary provider failures.

### Token-scoped wallet intelligence and watchlists

- Analyzes recent transfers for a selected token using Helius enhanced transactions when configured, with Solana RPC fallbacks.
- Identifies recent buyers and sellers, early-buyer timing, same-slot buy clusters, and possible shared-SOL-funding relationships. These are heuristics based on the indexed sample; they do not prove common ownership or coordination.
- Provides two local-first, wallet-signed sync features: token watchlists and watched-wallet lists. After a one-time message signature, each is stored against the connected public wallet and can follow the user across devices.
- Displays portfolio balances, recent transaction history, execution-quality estimates, price/liquidity/volume/risk browser alerts, and token-community data when the corresponding providers are available.

### Pre-sign transaction safety guard

- Requests a live Jupiter Swap V2 quote, displays expected output, slippage tolerance, route price impact, and a pool-based impact estimate when the route does not provide one.
- Requires risk acknowledgement before a buy when token verification requires it, and warns for active authorities, concentrated holders, low liquidity, newly created tokens, and high price impact.
- Builds a taker-specific Jupiter order and simulates the serialized transaction against configured Solana RPC endpoints before enabling confirmation.
- Blocks signing while simulation fails, required mint metadata is unavailable, a quote is stale, or the route has not passed simulation. Diagnostics explicitly identify insufficient funds, missing token accounts, RPC timeouts/rate limits, and rejected simulations.
- Supports signed instant swaps plus Jupiter Trigger-backed limit and DCA strategy flows when `JUPITER_API_KEY` is configured. Trigger strategies use a wallet-signed Jupiter session and a managed-vault deposit transaction; they are distinct from an instant swap.

## Tech Stack & System Architecture

| Layer | Implementation |
| --- | --- |
| Frontend | Next.js 15 App Router, React 18, TypeScript, Tailwind CSS, lightweight-charts, Lucide icons, dark/light theme, responsive mobile dock, PWA manifest and service worker |
| Wallet integration | Solana Wallet Adapter, Wallet Standard, Phantom/Solflare/Backpack selection, Ed25519 message verification, HTTP-only wallet session cookie |
| Server/API | Next.js route handlers with same-origin checks, payload limits, request timeouts, input validation, and in-process IP rate-limit backstops |
| Market and analytics data | Birdeye, CoinGecko Onchain / GeckoTerminal, DexScreener, RugCheck, Helius, Alchemy, configured Solana RPC endpoints, and public Solana RPC fallbacks |
| Trading | Jupiter Swap V2 quotes, orders, simulation, and execution; Jupiter Trigger price/DCA endpoints |
| Persistence | Supabase PostgreSQL with row-level security enabled and server-only service-role access for application persistence |

### Supabase persistence

The current production schema is in [`supabase/schema.sql`](supabase/schema.sql). Browser clients do not query these tables directly; wallet-authenticated route handlers use `SUPABASE_SERVICE_ROLE_KEY` on the server.

| Table | Purpose |
| --- | --- |
| `token_risk_snapshots` | Cached authority/RugCheck risk payloads and normalized risk metadata keyed by mint address |
| `watched_wallets` | Token-scoped wallet addresses the connected owner has elected to follow |
| `user_alerts` | Server-monitored browser-push alert definitions, thresholds, subscriptions, and recent observation history |
| `user_alert_deliveries` | Alert delivery outcomes and payload metadata |
| `wallet_watchlists` | Cross-device token watchlist entries keyed by connected wallet and token mint |

`wallet_watchlists` is created by [`supabase/migrations/20261118000000_create_wallet_watchlists.sql`](supabase/migrations/20261118000000_create_wallet_watchlists.sql), with its service-role grant in the following migration. The older `watchlists`, `wallet_alerts`, and `wallet_alert_deliveries` migration tables remain in the repository for migration history; current application routes use the tables listed above.

## API Surface

All application API routes are same-origin and validate the relevant address, request shape, and rate-limit scope.

| Area | Route handlers |
| --- | --- |
| Health | `GET /api/health` |
| Market data | `GET /api/market/tokens`, `/api/market/token/[address]`, `/api/market/chart/[address]`, `/api/market/discovery`, `/api/market/search`, `/api/market/holders`, `/api/market/community/[address]` |
| Risk and wallets | `GET /api/rugcheck/[address]`, `GET /api/intelligence/wallets`, `GET /api/portfolio/[owner]`, `GET /api/history/[owner]` |
| Wallet session and persistence | `POST /api/auth/nonce`, `POST /api/auth/verify`, `GET /api/auth/session`, `GET|PUT|DELETE /api/watchlist/[owner]`, `GET|PUT|DELETE /api/watched-wallets/[owner]` |
| Swaps and strategies | `GET /api/jupiter/quote`, `/api/jupiter/order`; `POST /api/jupiter/simulate`, `/api/jupiter/execute`, `/api/jupiter/limit-orders/execute`, `/api/jupiter/trigger/auth`, `/api/jupiter/trigger/deposit`, `/api/jupiter/trigger/order`; `GET|POST|DELETE /api/jupiter/limit-orders` |
| Research and alerts | `GET /api/coingecko/pool-audit`, `/api/coingecko/execution-report`, `/api/coingecko/news`; `GET|PUT|DELETE /api/alerts/[owner]`; `GET /api/alerts/run` |

`/api/alerts/run` is a protected worker endpoint. It requires `Authorization: Bearer <CRON_SECRET>` (or `ALERT_CRON_SECRET`), evaluates active alerts, sends browser push notifications when VAPID is configured, and records delivery results.

## Environment Variables & Local Setup

### Local setup

Requirements: Node.js 18.17+ and a Solana wallet extension for wallet-dependent flows.

```bash
git clone https://github.com/Kingsley2697/solGain.git
cd solGain
copy .env.example .env.local
npm install
npm run dev
```

Open `http://localhost:3000`. For the live deployment, set `NEXT_PUBLIC_SITE_URL=https://sol-gain.vercel.app`.

### Configuration reference

Copy [`.env.example`](.env.example) to `.env.local`. Never expose server secrets through a `NEXT_PUBLIC_` variable or commit `.env.local`.

| Variable | Used for | Required when |
| --- | --- | --- |
| `BIRDEYE_API_KEY` | Primary token list, token overview, candles, holders, and alert market checks | Recommended for complete live market data and server alert price/liquidity/volume checks |
| `HELIUS_API_KEY` | Enhanced transaction history, portfolio and wallet-intelligence enrichment | Recommended for portfolio/history and richer wallet intelligence |
| `ALCHEMY_API_KEY` | Additional Solana RPC fallback | Optional |
| `SOLANA_RPC_ENDPOINT` | Server-side custom Solana RPC endpoint | Optional |
| `SOLANA_RPC_FALLBACK_URLS` | Comma-separated server-side RPC fallbacks | Optional |
| `NEXT_PUBLIC_SOLANA_RPC_ENDPOINT` | Browser wallet-adapter RPC endpoint | Optional; defaults to Solana mainnet public RPC |
| `JUPITER_API_KEY` | Quotes, swap order creation/execution, limit orders, Trigger strategies | Required for Jupiter trading features |
| `COINGECKO_PRO_API_KEY` | Preferred CoinGecko Onchain and Analyst-news access | Optional |
| `COINGECKO_DEMO_API_KEY` | CoinGecko Demo fallback | Optional |
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase project URL | Required for Supabase-backed features |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Browser-safe Supabase client configuration | Required only for code paths that initialize the browser client |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-only persistence access | Required for risk snapshot persistence, synced watchlists, watched wallets, and remote alerts |
| `WALLET_AUTH_SECRET` | Signs wallet nonce/session cookies | Required for wallet-authenticated sync routes; generate with `openssl rand -base64 48` |
| `NEXT_PUBLIC_SITE_URL` | Canonical metadata and origin fallback | Set to `https://sol-gain.vercel.app` in production |
| `NEXT_PUBLIC_APP_URL` | Legacy canonical-URL fallback read by the app | Optional; prefer `NEXT_PUBLIC_SITE_URL` |
| `ALERT_ENCRYPTION_KEY` | Alert-service readiness configuration | Required for `/api/health` to report alerts as configured; generate 32 random bytes with `openssl rand -base64 32` |
| `CRON_SECRET` | Primary authorization secret for `/api/alerts/run` | Required for the scheduled alert worker |
| `ALERT_CRON_SECRET` | Alternate scheduler secret accepted by `/api/alerts/run` | Optional alternative to `CRON_SECRET` |
| `VAPID_SUBJECT` | VAPID contact subject, for example `mailto:alerts@example.com` | Required for browser-push delivery |
| `VAPID_PUBLIC_KEY` | Server VAPID public key | Required for browser-push delivery |
| `VAPID_PRIVATE_KEY` | Server VAPID private key | Required for browser-push delivery; keep secret |
| `NEXT_PUBLIC_VAPID_PUBLIC_KEY` | Browser VAPID public key used to subscribe | Required to create browser-push subscriptions |

`NODE_ENV` is supplied by Next.js and is not a user-managed application secret. The app also retains `NEXT_PUBLIC_APP_URL` as a compatibility fallback, but production should use the fixed `NEXT_PUBLIC_SITE_URL` above.

### Supabase initialization

For a new Supabase project, run the wallet-watchlist migration and service-role grant, then run the current schema:

1. [`supabase/migrations/20261118000000_create_wallet_watchlists.sql`](supabase/migrations/20261118000000_create_wallet_watchlists.sql)
2. [`supabase/migrations/20261118000001_grant_wallet_watchlist_service_role.sql`](supabase/migrations/20261118000001_grant_wallet_watchlist_service_role.sql)
3. [`supabase/schema.sql`](supabase/schema.sql)

For an existing production database, review and back up the database before applying schema changes. Verify readiness at `GET /api/health`, then perform a real wallet-signed watchlist or watched-wallet write and confirm its row in Supabase.

### Alert scheduling

The included [GitHub Actions workflow](.github/workflows/alert-worker.yml) invokes the worker every five minutes. Configure these repository secrets:

- `CRON_SECRET`: the same secret configured in the production application.
- `ALERT_CRON_URL`: `https://sol-gain.vercel.app/api/alerts/run`.

Browser alerts also require HTTPS, user notification permission, the VAPID variables above, Supabase persistence, and a wallet signature. If any of these are unavailable, the UI keeps the alert local to that browser rather than claiming it is server-monitored.

## Development and Verification

```bash
npm run typecheck
npm run lint
npm run build
npm run verify
```

`npm run verify` runs type checking, linting, and the production build. The [verification workflow](.github/workflows/verify.yml) runs the same command for pull requests and pushes to `main`.

## Security and Product Boundaries

- SolGain is non-custodial. It does not request or store wallet private keys or seed phrases.
- Wallet ownership is established through a signed, human-readable message; it does not create a blockchain transaction.
- The Supabase service-role key, provider API keys, VAPID private key, cron secret, and wallet-auth secret remain server-only.
- Risk classifications, wallet-cluster heuristics, market data, simulations, and execution analytics can be incomplete, delayed, or unavailable. They are decision support, not a guarantee of safety, profitability, or execution.
