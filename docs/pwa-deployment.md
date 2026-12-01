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

The selected API address is `https://trader-api.agmtechnology.com`, configured in the root `cloudbuild.yaml`. It is compiled into the web bundle and is not a secret. The frontend can be deployed and installed on a phone before API rollout, but login and trading require a working API at that address. The API is a separate Cloud Run target; its container/build inputs are described in [API deployment](trader-api-deployment.md).

## Build and deploy

### GitHub Actions

The workflows follow the existing AGM dashboard deployment structure:

- `.github/workflows/compile.yml` is named **Compile Check**. It preserves the existing dependency install, TypeScript, lint, regression tests, Expo compatibility, web/native exports and optional protected paper read check.
- `.github/workflows/cloudbuild.yaml` is named **Trigger Cloud Build**. After a successful **Compile Check** for a push to `main`, it checks out that exact revision, authenticates with the service-account-key secret, sets up gcloud, and submits the root `cloudbuild.yaml` in `agm-datalake` as `agm-trader-build@agm-datalake.iam.gserviceaccount.com`. Pull-request runs cannot deploy. A manual dispatch from `main` can also submit a build.
- `.github/workflows/cloudrun.yaml` is named **Daily Cloud Run Refresh**. It runs at 06:00 UTC (midnight in Costa Rica), or manually from `main`. It resolves the single revision serving 100% of traffic to its immutable image digest, creates a fresh ready revision with the same image, and then moves traffic to it. It does not compile or select a newer image. Split traffic is left unchanged and reported as a failed refresh. The first deployment must already exist.

Builds and refreshes share one concurrency group so these workflows do not change the service simultaneously. The refresh changes only `TRADER_WEB_REFRESHED_AT`, preserving other service configuration. It names the new revision explicitly and verifies that revision's readiness and immutable image digest before moving traffic, rather than relying on the deployment command's formatted output.

The release build explicitly moves 100% of traffic to the latest revision after deployment. This restores latest-revision routing even when the previous daily refresh pinned traffic to a specific revision; a successful image deployment alone does not guarantee that the new image is serving.

Configure this repository secret in GitHub Actions:

| Secret | Value |
| --- | --- |
| `AGM_TRADER_SERVICE_ACCOUNT_KEY` | Google Cloud service-account JSON for the GitHub deployment identity, following AGM API's key-based authentication pattern. Never commit this key. |

No GitHub repository variables are required. The root `cloudbuild.yaml` contains the deployment defaults: project `agm-datalake`, region `us-central1`, registry repository `cloud-run-source-deploy`, service `agm-trader-pwa`, runtime identity `agm-trader-web@agm-datalake.iam.gserviceaccount.com`, and API URL `https://trader-api.agmtechnology.com`. Override its Cloud Build substitutions only when changing the deployment target.

The two Trader identities exist, but permissions are not inferred from their names. The build identity needs Cloud Build submission, logging, registry write, staging-bucket access, permission to act as the runtime identity, and Cloud Run deployment permissions, following the dashboard's setup. The web runtime needs no database or Secret Manager permissions. Configure `AGM_TRADER_SERVICE_ACCOUNT_KEY` in this repository using the same secure key-based setup as the other AGM deployments.

The CLI account now has Project IAM Admin and the original project-policy grant succeeds. The Trader build identity has Cloud Build Editor, Logs Writer, bucket-scoped object access, project-level Artifact Registry Writer, matching the existing build identity pattern, and permission to act as the two Trader identities. The real build-credential check also required Service Usage Consumer on the project and bucket-scoped Storage Bucket Viewer for staging-bucket metadata; these grants are now applied. The workflow explicitly specifies the verified staging bucket, avoiding the SDK's project-wide bucket listing for automatic bucket discovery. After the first successful deployment, the temporary project-wide Cloud Run Admin grant was removed and replaced with Cloud Run Admin on `agm-trader-pwa` only.

The private key for `AGM_TRADER_SERVICE_ACCOUNT_KEY` has been created at `keys/agm-trader-build.json` (mode 0600). That directory is Git-ignored and excluded from both build upload paths. Its contents have been installed as the GitHub repository secret and only the secret name/update time were read back; never paste the key into chat. The CLI deployment test uses a per-command credential override, preserving the operator's active gcloud login.

Automatic image tags use the compiled Git commit SHA, making the build and deployed revision traceable to the checked source. If branch protection requires the former `validate` job, update that required check to `compile` when adopting the rename.

### Direct Cloud Build submission

Replace every `YOUR_…` value with the chosen deployment settings, then run from the repository root:

```sh
gcloud builds submit . \
  --project=YOUR_PROJECT_ID \
  --region=YOUR_REGION \
  --config=cloudbuild.yaml \
  --gcs-source-staging-dir=gs://agm-datalake_cloudbuild/source \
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
