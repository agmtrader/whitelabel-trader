# Phase 1 account access

## Existing customer login

The app opens at `/login`. Signed-out visits to `/app/home` and the other trader pages redirect there before rendering the dashboard. The login displays the AGM application grid, then replaces the IBKR username input with the emailed six-digit code. Submitting the code displays **Conectando con Interactive Brokers** on the button; successful verification and brokerage connection open `/app/home`. Signing out returns to `/login`. A still-valid app identity can use the same page to reconnect to IBKR.

The default account source is AGM's existing database. Entering an IBKR username resolves `account.ibkr_username` case-insensitively, using that row's `id` and `ibkr_account_number`. Every saved account uses this lookup regardless of account prefix or live/paper classification. Accounts become available as their records are saved, without a separate Trader enrollment or API restart. This refers to the customer's IBKR username on the account record. AGM staff identities in the separate `user` table serve a different application login.

The code goes to the saved `application_json.customer.email`. When that is missing or is the temporary onboarding mailbox, the server uses the single distinct valid email among the account's linked contacts. Duplicate username records, missing email, or multiple holder emails without a registered customer mailbox require correction in the existing account records. The caller cannot choose a recipient. The response stays generic for unmatched usernames. A database outage returns an explicit availability error.

The six-digit code expires after ten minutes and works once. The server rechecks the saved account when the code is redeemed and on authenticated requests. Removing a username or changing its account/email invalidates its previous identity. IBKR connectivity and account membership are checked after app login.

Local development uses Google application credentials to read the existing `SUPABASE_DB_URL`, `TRADER_AGM_MAIL_CREDENTIALS`, and `IBKR_ACCOUNT_MANAGEMENT_PRIVATE_KEY` secrets. `TRADER_DATABASE_SECRET_VERSION` can select an explicit database secret version. Local development may use `SUPABASE_DB_URL` directly. The database connection verifies TLS using the bundled public [Supabase CA certificate](https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt). Queries read existing account and contact records and use parameterized values.

## Explicit fixture account links

Isolated development fixtures can select `TRADER_ACCOUNT_SOURCE=links` and supply `TRADER_ACCOUNT_LINKS_FILE` in this format. Production links mode uses `TRADER_ACCOUNT_LINKS_SECRET_VERSION`. Normal customer login uses the database source.

```json
[
  {
    "userId": "internal-customer-id",
    "ibkrUsername": "verified_username",
    "accountId": "DU1234567",
    "email": "customer@example.com"
  }
]
```

Existing sessions issued from manually configured links require a fresh database-backed login when switching to the default source.

## Configure email delivery

For AGM's Gmail delivery, set `TRADER_AGM_MAIL_SECRET_VERSION` to the Trader credential in Secret Manager. Local development can also use `TRADER_AGM_MAIL_CONFIG_FILE` with the absolute path of a private JSON file. It holds `baseUrl`, `email`, and `password` for the dedicated AGM API caller. The caller needs the exact `trader/send_login_code` scope and the AGM API must have the endpoint deployed. AGM API sends the fixed message through its existing Gmail mailbox. Trader owns code generation, expiry, verification, and account linkage.

Configure one transport per environment. For SMTP, set `TRADER_SMTP_CONFIG_FILE` to the absolute path of a private JSON file for local development. Hosted environments use `TRADER_SMTP_SECRET_VERSION` in Secret Manager. The JSON has this shape.

```json
{
  "host": "smtp.example.com",
  "port": 587,
  "username": "smtp-user",
  "password": "<SMTP credential>",
  "from": "trader@example.com"
}
```

The API uses TLS for SMTP authentication and delivery. Port 465 uses implicit TLS. Other ports must support STARTTLS. Local sign-in reports delivery unavailable until a mail transport is configured.

Use Node.js 24 LTS. Keep any local mail credentials outside the checkout. PostgreSQL development uses `TRADER_STATE_STORE=postgres` and `TRADER_STATE_DATABASE_SECRET_VERSION` for the separate AGM Whitelabel database; `TRADER_STATE_DATABASE_URL` is an optional local-only override. Local development resolves the public address through `https://api.ipify.org` when the browser connects through loopback or a private network address. Hosted connections also resolve the API server's public egress address: the server consumes the IBKR SSO token, so binding it to the browser/ingress address can allow SSO creation but cause brokerage initialization to return 401. Concurrent requests share that lookup, cached for one minute. Discovery failures stop connection with an explicit availability message. `TRADER_IBKR_CLIENT_IP` remains an optional explicit override for an approved local environment. Incoming client addresses still drive transport checks and rate limiting. Local development defaults to a private persistent app-session and order-intent database under `output/trader-state`. Use `:memory:` only for read/preview development. Orders require durable storage. Set `TRADER_SESSION_FILE` to a file in a private directory to verify persistence across an API restart.

## Hosted configuration

The PWA and API run in one Cloud Run service. Browser requests use the same origin under `/api`. The static app is public; account and order routes retain authenticated, account-scoped authorization. `GET /api/health` is a minimal liveness probe.

Hosted app state lives in the dedicated AGM Whitelabel PostgreSQL database. The main AGM database supplies customer identity through SELECT queries. App tables use the main AGM model convention (`id`, `created`, `updated`, followed by domain fields), UUID primary keys, and `YYYYMMDDHHMMSS` text audit dates. See [deployment](trader-api-deployment.md) for the schema and role permissions.

Required production settings are supplied by the root Cloud Build configuration:

| Variable | Purpose |
| --- | --- |
| `TRADER_API_HOST`, platform `PORT` | `0.0.0.0` listener on Cloud Run's assigned port |
| `TRADER_WEB_ROOT` | Exported PWA directory served by the same server |
| `TRADER_ALLOWED_ORIGINS` | Exact HTTPS origins hosting the app |
| `TRADER_INGRESS` | `cloud-run`; accepted only with platform service/revision environment |
| `TRADER_STATE_STORE` | `postgres`; Cloud Run rejects ephemeral SQLite |
| `TRADER_STATE_PROJECT_REF` | `xpjvzyflcwklabsppsrf`; prevents writing app state into the main database |
| `TRADER_STATE_DATABASE_SECRET_VERSION` | Dedicated Whitelabel connection in Secret Manager |
| `GCLOUD_PROJECT` | Secret Manager project |
| `TRADER_DATABASE_SECRET_VERSION` | Existing AGM account directory connection |
| `TRADER_AGM_MAIL_SECRET_VERSION` | Existing scoped AGM login mail transport |
| `IBKR_PRIVATE_KEY_SECRET_VERSION` | Existing FD signing key |
| `IBKR_BASE_URL`, `IBKR_FD_MASTER_ACCOUNT`, `IBKR_FD_CLIENT_ID`, `IBKR_FD_KEY_ID` | Existing approved IBKR integration identity |
| `EXPO_PUBLIC_TRADER_API_BASE_URL` | `/api` for the PWA; absolute HTTPS for native apps |

The server checks the schema before listening and does not create tables at startup. Login codes use salted scrypt digests; app tokens use SHA-256 digests. Shared recipient limits, atomic code consumption, and persistent sessions survive revision replacement. Order intent and audit updates commit together before a provider write. Per-account PostgreSQL locks and ownership leases prevent concurrent controllers during revision overlap.

Cloud Run uses one warm instance with continuous CPU and session affinity while provider clients remain process-local. A restart keeps valid app sessions and requires **Reconectar IBKR**. A full browser reload still clears the in-memory app token. Explicit SQLite development retains its private local file; `:memory:` disables order writes.

Defaults are 15 minutes idle, eight hours absolute, 16 KiB per JSON body, 15 seconds to receive a request, 120 requests per minute per IP and per signed-in user, and eight code requests per minute per IP. Tune `TRADER_SESSION_IDLE_MS`, `TRADER_SESSION_ABSOLUTE_MS`, `TRADER_MAX_BODY_BYTES`, `TRADER_REQUEST_TIMEOUT_MS`, `TRADER_REQUESTS_PER_MINUTE`, and `TRADER_LOGINS_PER_MINUTE` using hosted acceptance evidence.

## Security and incident response

- The server sends codes only to verified addresses on file and returns the same request response for registered and unregistered usernames. A code expires after ten minutes, is consumed after successful verification or five wrong guesses, and is replaced when the user resends. Code requests are limited to one per minute and five per hour per username. In PostgreSQL mode, pending codes and recipient limits survive a backend restart; verification remains atomic and single-use. After verification the server opens the linked IBKR session and confirms the account and brokerage readiness. Portfolio and order adapters must derive account scope from the verified link. Order status, cancel, modify and confirmation routes verify targets through the linked account and scoped provider records. A single per-user request queue blocks quote, keepalive, market, portfolio and unrelated order requests while a broker warning requires a reply. Warning state lost during logout or restart becomes an uncertain outcome and requires reconciliation.
- The app explicitly attaches the opaque app session token to API calls and holds it in memory. No ambient cookie is set. The API verifies HTTPS ingress and the browser origin allowlist in production. Keep the frontend origin restricted to trusted app content.
- Limit access to the database secrets, mail credentials, signing key and persistent app records. Give the service account read access only to the required Secret Manager secrets. Keep email addresses, sign-in codes, API tokens, headers, request bodies, query strings, upstream errors, and account data out of app, ingress and tracing logs. Use the route label and status in the redacted API logs for investigation.
- If a verified mailbox is compromised, correct the saved account/contact email through AGM's existing verification workflow. Confirm old sessions are denied. If brokerage compromise is suspected, coordinate revocation with IBKR and check account activity through the approved process.
- To invalidate app sessions, use an explicitly authorized server-side revocation of the affected session records. Preserve order intents and audit events under the applicable retention policy. A normal restart preserves the app login until expiry and prompts an active app to reconnect to IBKR.

## Acceptance

With two approved FD paper accounts, enter each IBKR username, verify code delivery to its verified inbox, and confirm correct sign-in and account display, watchlists and quotes, and open-order isolation. Try a wrong, expired, and already-used code. Sign out and check that the former session cannot fetch data. With a short configured app timeout, verify that the app clears account data and asks for sign-in. With the app session still valid, restart the API and verify **Reconectar IBKR** restores only the linked account. Repeat on the actual HTTPS origin and supported physical devices. Use [#6](https://github.com/agmtrader/whitelabel-trader/issues/6) for regression evidence. Use [#4](https://github.com/agmtrader/whitelabel-trader/issues/4) for order lifecycle and [#10](https://github.com/agmtrader/whitelabel-trader/issues/10) for current portfolio.

## Release and paper checks

Use Node.js 24 and Yarn Classic 1.22.22. Install dependencies with `yarn install --frozen-lockfile --non-interactive`. CI uses the committed `yarn.lock` for installation and caching, then runs `yarn typecheck`, `yarn lint`, `yarn test`, `yarn expo install --check`, and web/iOS/Android exports. Keep the Yarn `resolutions` entries when updating dependencies: they preserve the decoder compatibility patch and the existing tooling pins.

Release web builds supply `EXPO_PUBLIC_TRADER_API_BASE_URL=/api`; native builds supply an absolute HTTPS API URL. The compiled app reports a configuration error when that value is missing. iOS enforces App Transport Security. Local networking remains available for development.

The manually dispatched `paper-read-check` job uses environment secrets `TRADER_PAPER_API_URL`, `TRADER_PAPER_SESSION_TOKEN` and `TRADER_PAPER_ACCOUNT_ID`. Supply a short-lived app session obtained through the normal verified login. The job requires HTTPS and provider-confirmed `DEMO` metadata, checks current portfolio and activity, and prints only the result. The normal application supports provider-authorized live and paper accounts.

Record the release commit, HTTPS environment, two-account ownership check, email delivery, restart/reconnect, expiry, logout failure, portfolio reconciliation and supported physical-device evidence. Separately record explicitly authorized paper review, warning acknowledgement, submission, fills, modification/cancellation and timeout recovery. CI exports establish compilation. Physical-device behavior remains an acceptance check.
