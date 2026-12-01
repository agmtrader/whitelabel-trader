# Phone PWA on Google Cloud

`cloudbuild.web.yaml` builds the Expo web app, pushes a frontend-only image to Artifact Registry, and deploys it as a public HTTPS Cloud Run service. `Dockerfile.web` runs the same static server used by the local preview, listening on `0.0.0.0:$PORT` as an unprivileged user. The runtime image contains the exported website and its static server only.

The single-page build uses `public/index.html` for its manifest, Apple touch icon, safe-area viewport and service-worker registration. Application URLs such as `/app/home` and `/app/portfolio` return the main page on direct visits and refreshes. Missing assets and API paths return 404. The service worker caches only the offline message; account data and orders are never cached for offline use.

## App icon

The owner's reference was edited with the built-in ImageGen tool. The master is `assets/images/icon.png` (1024×1024); the PWA uses `public/icon-192.png`, `public/icon-512.png` and `public/apple-touch-icon.png` (180×180). The favicon and native icon/splash configuration use the same design.

Generation prompt:

> Edit the attached reference into a clean square app icon, 1024x1024. The reference is the visual source: preserve the three overlapping thin outlined inverted triangles, arranged diagonally upward from small at lower left to large at upper right, with the same interrupted/overlapping line geometry and softly rounded corners. Change the dark background to pure solid white (#FFFFFF). Change every cyan triangle stroke to AGM orange (#F26C0D), keeping triangle interiors white. Enlarge and center the trio as one balanced mark within the square with about 18 percent padding on all sides. Omit entirely the unrelated white-and-gray partial object in the bottom-left corner; no trace of it. Flat crisp vector-like linework with clean antialiasing; uniform orange stroke with enough weight to read at phone icon sizes, about 12 pixels on 1024px canvas. No text, gradients, shadows, texture, border, watermark, or extra symbols. Return only the finished white square icon.

## Cloud prerequisites

Choose the project and region, and provide an existing Docker Artifact Registry repository. Enable Cloud Build, Artifact Registry and Cloud Run in that project. Select the Cloud Build service account and give it permission to write to that repository, deploy the public Cloud Run service, write build logs, and act as the frontend runtime service account. Google's [Cloud Build deployment guide](https://cloud.google.com/build/docs/deploying-builds/deploy-cloud-run) describes these permissions.

Use a dedicated frontend runtime service account with no database or Secret Manager grants. Supply its email as `_WEB_SERVICE_ACCOUNT`. This identity is separate from the API's service account.

The trading API must already have an HTTPS address reachable from the phone. Supply that public address as `_TRADER_API_BASE_URL`; it is compiled into the web bundle and is not a secret. The frontend image does not start or provision the trading API. Its required single-process persistent storage, credentials and ingress controls are documented in [account access](account-access.md#hosted-configuration).

## Build and deploy

Replace every `YOUR_…` value with the chosen deployment settings, then run from the repository root:

```sh
gcloud builds submit . \
  --project=YOUR_PROJECT_ID \
  --region=YOUR_REGION \
  --config=cloudbuild.web.yaml \
  --substitutions=_REGION=YOUR_REGION,_AR_REPOSITORY=YOUR_REPOSITORY,_TRADER_API_BASE_URL=https://YOUR_TRADER_API_HOST,_WEB_SERVICE_ACCOUNT=YOUR_WEB_SERVICE_ACCOUNT_EMAIL
```

The default Cloud Run service name is `agm-trader-pwa`. Add `_SERVICE=YOUR_SERVICE_NAME` to the substitutions to choose another name. Each image is tagged with the unique Cloud Build ID. The configuration intentionally deploys a public frontend; account and trading operations remain protected by the separate API.

`.gcloudignore` and `.dockerignore` allow only the frontend build inputs. Local environment files, keys, session databases and the backend are excluded. The API URL must use HTTPS; the container build rejects a missing or insecure value. Changing the API URL requires a new build.

After deployment, obtain the HTTPS app address:

```sh
gcloud run services describe agm-trader-pwa \
  --project=YOUR_PROJECT_ID \
  --region=YOUR_REGION \
  --format='value(status.url)'
```

Add that exact origin, including `https://`, to the API's `TRADER_ALLOWED_ORIGINS` before testing login. The static frontend does not proxy `/auth` or `/accounts` to the API; requests go to the HTTPS API address compiled into the build.

## Phone checks

Open the HTTPS address followed by `/app/home` on the phone. On iPhone use Safari's Share menu and Add to Home Screen. On Android use Chrome's Install app or Add to Home screen action. Confirm the orange triangle icon on white, open the installed app, navigate, close and reopen it, and refresh a direct `/app/portfolio` link.

After one successful online visit, disconnect the phone and relaunch the installed app: it should show the offline message. Restore the connection and reopen it. Verify login delivery, logout, expiry and reconnect against the actual API. Real account ownership, portfolio reconciliation and authorized paper trading remain separate release acceptance checks.

## Local preview

```sh
EXPO_PUBLIC_TRADER_API_BASE_URL=https://YOUR_TRADER_API_HOST yarn export:web
yarn preview
```

Open `http://localhost:8082/app/home` on the same computer. Cloud Run terminates HTTPS for the hosted version; a plain HTTP LAN address is not sufficient to validate phone PWA installation or service-worker behavior.
