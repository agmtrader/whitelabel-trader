# Phone PWA on Google Cloud

The root `Dockerfile` and `cloudbuild.yaml` build and deploy one Cloud Run service containing both the Expo PWA and Trader API. The unprivileged Node.js runtime listens on `0.0.0.0:$PORT`, serves the static export, and routes `/api/*` to the backend. The web bundle uses `/api` on its own HTTPS origin; no separate API hostname is required.

Direct visits to `/app/home` and `/app/portfolio` return the SPA. Missing assets remain 404, and API routes never fall back to HTML. The service worker caches only the offline message; account data and orders are never cached for offline use.

## App icon

The owner's reference was edited with the built-in ImageGen tool. The master is `assets/images/icon.png` (1024×1024); the PWA uses `public/icon-192.png`, `public/icon-512.png` and `public/apple-touch-icon.png` (180×180). The favicon and native icon/splash configuration use the same design.

Generation prompt:

> Edit the attached reference into a clean square app icon, 1024x1024. The reference is the visual source: preserve the three overlapping thin outlined inverted triangles, arranged diagonally upward from small at lower left to large at upper right, with the same interrupted/overlapping line geometry and softly rounded corners. Change the dark background to pure solid white (#FFFFFF). Change every cyan triangle stroke to AGM orange (#F26C0D), keeping triangle interiors white. Enlarge and center the trio as one balanced mark within the square with about 18 percent padding on all sides. Omit entirely the unrelated white-and-gray partial object in the bottom-left corner; no trace of it. Flat crisp vector-like linework with clean antialiasing; uniform orange stroke with enough weight to read at phone icon sizes, about 12 pixels on 1024px canvas. No text, gradients, shadows, texture, border, watermark, or extra symbols. Return only the finished white square icon.

## Deployment

The GitHub workflows follow AGM's established service-account-key pattern:

- **Compile Check**, `.github/workflows/compile.yml`: dependency install, typecheck, lint, regression tests, Expo compatibility and web/native exports.
- **Trigger Cloud Build**, `.github/workflows/cloudbuild.yaml`: after a successful push compilation on `main`, checks out that exact commit and submits the root build configuration. Pull requests cannot deploy. Authentication uses the existing `AGM_TRADER_SERVICE_ACCOUNT_KEY` repository secret.
- **Daily Cloud Run Refresh**, `.github/workflows/cloudrun.yaml`: at midnight Costa Rica or manually, resolves the serving image digest, explicitly names and verifies a fresh revision, then moves traffic to it. PostgreSQL state survives the restart; active IBKR clients reconnect.

Release builds and refreshes share one concurrency group. Releases explicitly restore traffic to the latest revision after deployment, including when a refresh previously pinned an older revision.

Defaults are project `agm-datalake`, region `us-central1`, registry `cloud-run-source-deploy`, service `agm-trader-pwa`, and runtime identity `agm-trader-web@agm-datalake.iam.gserviceaccount.com`. The runtime has Secret Accessor on the four exact backend secrets listed in [API and database deployment](trader-api-deployment.md). The build identity retains its existing registry/build/staging/service permissions; its Cloud Run Admin grant is scoped to this service.

```sh
gcloud builds submit . \
  --project=agm-datalake \
  --config=cloudbuild.yaml \
  --gcs-source-staging-dir=gs://agm-datalake_cloudbuild/source \
  --service-account=projects/agm-datalake/serviceAccounts/agm-trader-build@agm-datalake.iam.gserviceaccount.com \
  --substitutions=_IMAGE_TAG=YOUR_RELEASE_SHA \
  --quiet
```

The ignore files allow the frontend and backend source, backend package manifest, public CA certificate and server script. Private keys, environment files, SQLite state and local dependencies are excluded. The runtime installs only the backend's dependencies using the committed root lockfile.

`_APP_ORIGINS` contains the two Cloud Run HTTPS aliases. Add an exact custom-domain origin there before using it. `_TRADER_API_BASE_URL` defaults to `/api`; absolute HTTPS addresses remain supported for native builds or development.

## Phone acceptance

Open the Cloud Run HTTPS URL followed by `/app/home`. On iPhone use Safari's Share menu and Add to Home Screen; on Android use Chrome's install action. Confirm the orange triangles on white, navigation, direct-link refresh, and the offline message after disconnecting. Restore connectivity, request the six-digit code for an approved account, verify delivery, sign in, reconnect IBKR, and check logout and expiry. Supported physical-device behavior and authorized paper-order acceptance require their own evidence.

## Local development

`yarn dev` runs the existing frontend/backend development flow. `.env.example` selects the dedicated Whitelabel state database through Secret Manager while customer account reads use the existing AGM database. Explicit fixture tests may keep local SQLite or `:memory:` state. A static-only `yarn preview` still needs an absolute backend URL at export time; the combined Cloud Run build uses `/api`.
