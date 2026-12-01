# Trader API on Cloud Run

The deployment target is Cloud Run, following the AGM dashboard pattern: GitHub Actions authenticates with the deployment service-account key, submits a repository Cloud Build configuration, and Cloud Build builds/pushes the container image for Cloud Run. No VM, Caddy, systemd, or Compute Engine deployment is included.

The backend container is `server/Dockerfile`. It runs Node.js 24, listens on `0.0.0.0`, and uses Cloud Run's `PORT`. `server/cloudbuild.yaml` builds and publishes this image separately from the PWA. The backend's dedicated ignore files keep private credentials and local environment files out of the upload.

From the repository root, after the Trader build account has its permissions:

```sh
gcloud builds submit . \
  --project=agm-datalake \
  --config=server/cloudbuild.yaml \
  --gcs-source-staging-dir=gs://agm-datalake_cloudbuild/source \
  --ignore-file=server/.gcloudignore \
  --service-account=projects/agm-datalake/serviceAccounts/agm-trader-build@agm-datalake.iam.gserviceaccount.com \
  --substitutions=_IMAGE_TAG=YOUR_RELEASE_SHA \
  --quiet
```

The API image is published as `us-central1-docker.pkg.dev/agm-datalake/cloud-run-source-deploy/agm-trader-api:YOUR_RELEASE_SHA`. This build configuration publishes an image; it does not yet deploy a production trading API.

Before enabling the backend on Cloud Run, configure its Secret Manager identity and required production settings from [account access](account-access.md#hosted-configuration), its exact trusted ingress behavior, and durable session/order storage. The current application stores that state in an exclusive local SQLite database. Cloud Run's local filesystem is temporary, so copying the dashboard's stateless deployment command alone does not preserve these records. A Cloud Run-compatible durable state adapter is still required before production order submission; this change does not claim that adapter is implemented.

The selected API hostname is `trader-api.agmtechnology.com`. Configure its Cloud Run custom-domain mapping after the API is ready. Preserve existing AGM domain mappings. Confirm DNS/TLS and `/health`, then complete the existing login, ownership and authorized paper-order acceptance. The PWA can be deployed for phone installation independently; it cannot authenticate or trade until the API is operational.
