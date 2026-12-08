# Trader PWA and API on one Cloud Run service

The root `Dockerfile` builds the Expo PWA and includes the Trader API in one runtime image. One Node.js process listens on `0.0.0.0:$PORT`, serves the PWA, and handles `/api/auth/*` and `/api/accounts/ibkr/*`. The web build uses `EXPO_PUBLIC_TRADER_API_BASE_URL=/api`, so all customer requests use the app's own HTTPS origin. There is no separate Trader API service or API domain to configure.

The GitHub **Compile Check → Trigger Cloud Build → Cloud Run** pipeline deploys this combined image as `agm-trader-pwa`. The daily refresh uses its current immutable image and preserves backend configuration. The runtime contains only backend dependencies and the static web export; build tools remain in the build stage.

## Database ownership

- **AGM Database**, project `wfpjtkifugvwghfifevc`: existing customer account/contact records. Trader's account directory performs SELECT queries only.
- **AGM Whitelabel**, project `xpjvzyflcwklabsppsrf`: persistent app sessions, six-digit login challenges, recipient resend limits, order intents/events, and brokerage ownership leases.
- **IBKR**: balances, positions, market data, actual broker orders and executions. App order records retain the confirmation/reference/recovery information needed to reconcile a submission; they do not replace IBKR's records.

The schema is versioned in `supabase/migrations/20261202191318_whitelabel_app_state.sql`. Every table follows AGM's standard model order: `id uuid`, `created text`, `updated text`, then domain columns. Audit dates use UTC `YYYYMMDDHHMMSS`. Expiration fields are explicitly Unix milliseconds so idle/absolute deadlines remain exact. Tables use singular snake_case names and JSONB for structured order intent data.

The `whitelabel_app` database role has DML access only to these app tables, with RLS policies restricted to that role. It has no schema administration or RLS bypass. `anon` and `authenticated` receive no table access. Its connection is held only in the `WHITELABEL_TRADER_DB_URL` Google Secret Manager secret. Credential setup is separate from the schema migration; no password is committed to source.

## Runtime configuration

The root Cloud Build configuration supplies production settings and the existing IBKR FD identity. The runtime identity is `agm-trader-web@agm-datalake.iam.gserviceaccount.com`, with Secret Accessor on exactly:

- `WHITELABEL_TRADER_DB_URL` — new app state database.
- `SUPABASE_DB_URL` — existing customer directory database.
- `TRADER_AGM_MAIL_CREDENTIALS` — existing scoped login email transport.
- `IBKR_ACCOUNT_MANAGEMENT_PRIVATE_KEY` — existing signing key.

`TRADER_STATE_STORE=postgres` and `TRADER_STATE_PROJECT_REF=xpjvzyflcwklabsppsrf` prevent a Cloud Run launch with ephemeral SQLite and prevent state writes being pointed at the main database. `TRADER_STATE_DATABASE_SECRET_VERSION` selects the connection secret. Startup checks the app schema before accepting HTTP traffic; it never creates tables.

`TRADER_INGRESS=cloud-run` is accepted only in production with Cloud Run's service/revision environment. HTTPS and exact allowed origins remain required for API requests. The service uses Cloud Run's managed ingress forwarding; externally supplied leftmost forwarded addresses are not trusted.

Cloud Build deploys the trader through the existing `agm-qa-connector` in `us-central1` with `--vpc-egress=all-traffic`, matching AGM API's outbound network configuration. The connector uses `agm-qa-subnet` in the `default` network; `agm-qa-router` / `agm-qa-nat` route that subnet through the reserved `agm-qa-static-ip` address, `35.206.97.145`. This shares the existing network path and outbound IP; Trader continues to call IBKR directly from its own backend. The daily refresh inherits the service's VPC configuration. No new connector, router or NAT is required. The build identity `agm-trader-build@agm-datalake.iam.gserviceaccount.com` has the project-level `roles/vpcaccess.user` role to attach the connector; the runtime identity remains `agm-trader-web@agm-datalake.iam.gserviceaccount.com`.

IBKR SSO binds to the API server's public egress address, discovered through `https://api.ipify.org`, rather than the incoming browser/ingress address. The latter remains separate for request security. A failed discovery stops the connection with `BROKER_CLIENT_IP_UNAVAILABLE`; it never falls back to an ingress address. Cloud Run deployments must keep the outbound address stable across discovery and subsequent IBKR requests, using VPC egress through Cloud NAT with a static address when needed. Public-address discovery alone does not guarantee stable Cloud Run egress. Confirm SSO creation, brokerage initialization, account discovery and session status through the hosted application after deployment.

One warm instance, a service maximum of one, session affinity, and continuously allocated CPU support the process-local IBKR clients and email delivery after the challenge response. PostgreSQL advisory transaction locks serialize each account across revision overlap. Committed order intent/audit writes occur before broker submission. A shared lease prevents a retired process from using or logging out another process's IBKR connection. Provider credentials remain in memory; a backend restart requires reconnecting to IBKR.

## Acceptance

Watchlist editing is always available for owned, editable personal IBKR lists;
no environment switch is required. See [watchlist editing and verification](watchlists.md).

### Connection diagnostics

Production automatically emits structured connection diagnostics with `diagnosticsVersion: 1`. Every attempt has a server-generated `requestId`, also returned in the `X-Trader-Request-Id` response header. Events include the serving revision/process, serialized connection wait, IP discovery/cache age, SSO binding, ownership-lease acquisition, OAuth/SSO requests, brokerage initialization, readiness flags, account-count/ownership checks and cleanup. Provider events record only fixed handshake endpoint paths, status, timings, authorization/cookie presence, response format, provider clock skew and a bounded error category. IP addresses use keyed per-process fingerprints; matching fingerprints can be compared only within the same running process. No credentials, usernames, account numbers, email addresses, codes, raw headers or provider response text are logged. No diagnostic provider retries or brokerage actions are added.

After deploying, reproduce once through the live app and collect the last 15 minutes of logs:

```sh
gcloud logging read 'resource.type="cloud_run_revision" AND resource.labels.service_name="agm-trader-pwa" AND jsonPayload.service="trader-server"' \
  --project=agm-datalake --freshness=15m --limit=1000 --order=asc --format=json
```

Share the JSON events for `broker_connect_started` through `trader_request_completed`, including any `ibkr_response`, `ibkr_request_failed`, `broker_connect_diagnostic_failed` and cleanup events with that request ID. If `broker_connect_started` with version 1 is absent, first confirm the deployed revision includes this instrumentation. IP discovery describes the address observed by ipify; it cannot prove which source address IBKR saw. Cookie-presence flags expose whether affinity cookies were issued or sent, without retaining their values. Error text is classified from at most 4 KiB with a 500 ms diagnostic read limit; `unclassified` or `read_timeout` means that evidence remains unavailable rather than that authentication succeeded.

Verify `/app/home`, the PWA manifest/icons, `/api/health`, allowed-origin preflight, protected routes without a session, six-digit code delivery and one-time verification, logout, expiry, and reconnect. Confirm session/challenge/order records survive process restart and that a submission timeout is reconciled before any retry. Physical-phone checks and explicitly authorized IBKR paper-order acceptance remain separate from compilation and storage tests.
