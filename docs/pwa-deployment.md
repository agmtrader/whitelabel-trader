# Phone PWA on Google Cloud

`cloudbuild.yaml` builds the Expo web app, pushes a frontend-only image to Artifact Registry, and deploys it as a public HTTPS Cloud Run service. `Dockerfile` runs the same static server used by the local preview, listening on `0.0.0.0:$PORT` as an unprivileged user. The runtime image contains the exported website and its static server only.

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

### GitHub Actions

The workflows follow the AGM API deployment structure:

- `.github/workflows/compile.yml` is named **Compile Check**. It preserves the existing dependency install, TypeScript, lint, regression tests, Expo compatibility, web/native exports and optional protected paper read check.
- `.github/workflows/cloudbuild.yaml` is named **Trigger Cloud Build**. After a successful **Compile Check** for a push to `main`, it checks out that exact revision, authenticates to Google Cloud and submits the root `cloudbuild.yaml`. Pull-request runs cannot deploy. A manual dispatch from `main` can also submit a build without waiting for another compile run.
- `.github/workflows/cloudrun.yaml` is named **Daily Cloud Run Refresh**. It runs at 06:00 UTC (midnight in Costa Rica), or manually from `main`. It resolves the single revision serving 100% of traffic to its immutable image digest, creates a fresh ready revision with the same image, and then moves traffic to it. It does not compile or select a newer image. Split traffic is left unchanged and reported as a failed refresh. The first deployment must already exist.

Builds and refreshes share one concurrency group so these workflows do not change the service simultaneously. The refresh changes only `TRADER_WEB_REFRESHED_AT` to force a new revision, preserving other service configuration.

Configure this repository secret in GitHub Actions:

| Secret | Value |
| --- | --- |
| `AGM_TRADER_SERVICE_ACCOUNT_KEY` | Google Cloud service-account JSON for the GitHub deployment identity, following AGM API's key-based authentication pattern. Never commit this key. |

Configure these repository variables:

| Variable | Value or default |
| --- | --- |
| `GCP_PROJECT_ID` | Defaults to `agm-datalake`, matching AGM API |
| `GCP_REGION` | Defaults to `us-central1`, matching AGM API |
| `AR_REPOSITORY` | Defaults to `cloud-run-source-deploy`, matching AGM API |
| `CLOUD_RUN_SERVICE` | Defaults to `agm-trader-pwa` |
| `GCP_BUILD_SERVICE_ACCOUNT` | Required: Cloud Build executor service-account email |
| `GCP_WEB_SERVICE_ACCOUNT` | Required: frontend runtime service-account email |
| `TRADER_API_BASE_URL` | Required: actual public HTTPS trading API URL |

The GitHub identity needs permission to submit builds and act as the selected Cloud Build executor, plus read/deploy/route-update permissions on the frontend Cloud Run service and permission to act as its runtime identity for refreshes. The Cloud Build executor needs the Artifact Registry, Cloud Run deployment and logging permissions described above. These workflows do not create identities, grant IAM permissions, provision the backend, or populate GitHub secrets/variables.

Automatic image tags use the compiled Git commit SHA, making the build and deployed revision traceable to the checked source. If branch protection requires the former `validate` job, update that required check to `compile` when adopting the rename.

### Direct Cloud Build submission

Replace every `YOUR_…` value with the chosen deployment settings, then run from the repository root:

```sh
gcloud builds submit . \
  --project=YOUR_PROJECT_ID \
  --region=YOUR_REGION \
  --config=cloudbuild.yaml \
  --service-account=projects/YOUR_PROJECT_ID/serviceAccounts/YOUR_BUILD_SERVICE_ACCOUNT_EMAIL \
  --substitutions=_REGION=YOUR_REGION,_AR_REPOSITORY=YOUR_REPOSITORY,_TRADER_API_BASE_URL=https://YOUR_TRADER_API_HOST,_WEB_SERVICE_ACCOUNT=YOUR_WEB_SERVICE_ACCOUNT_EMAIL,_IMAGE_TAG=YOUR_RELEASE_TAG
```

The default Cloud Run service name is `agm-trader-pwa`. Add `_SERVICE=YOUR_SERVICE_NAME` to the substitutions to choose another name. Direct submissions that omit `_IMAGE_TAG` use `manual`; use a unique release tag or commit SHA for traceability. The configuration intentionally deploys a public frontend; account and trading operations remain protected by the separate API.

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
