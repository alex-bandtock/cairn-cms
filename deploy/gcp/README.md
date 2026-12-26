# Deploying Cairn CMS on Google Cloud Run (`europe-west2`)

Deploy Cairn CMS as a single lean container (`~147 MiB`, `~40 MB` compressed, `512Mi` RAM, scale-to-zero) on **Google Cloud Run v2** with **London (`europe-west2`)** data residency for UK charities and UK GDPR compliance.

Both the Bash script (`deploy-gcp.sh`) and the Terraform configuration (`terraform/`) share identical architecture and defaults:

- **Default Tenancy:** `CAIRN_MODE=single-tenant` (auto-bootstraps one charity space; ideal for handing off to a charity). Pass `--mode multi-tenant` (or `cairn_mode = "multi-tenant"`) to run a multi-charity hosted SaaS with Super-Admin provisioning and the public charity onboarding queue (`/request-space`).
- **Default Region:** `europe-west2` (London) across Cloud Run, Cloud SQL, Cloud Storage, Secret Manager (`user-managed` replication in `europe-west2`), Artifact Registry, and Cloud Scheduler.
- **Database Choice:** Managed **Cloud SQL PostgreSQL 16** (`db-f1-micro`, `max_connections=60`, `ENCRYPTED_ONLY` SSL, daily automated backups with 14-day retention) **or** any external PostgreSQL 16 URL (Neon / Supabase free tier) via `--external-db` / `external_database_url` to skip Cloud SQL completely.
- **Media Storage:** Private **Google Cloud Storage** bucket (`uniform_bucket_level_access`, `public_access_prevention = enforced`). Cairn authenticates automatically via the Cloud Run metadata server (`roles/storage.objectAdmin`) with zero cloud SDK bloat and delivers WebP/AVIF resized assets through `/api/media/:space/:assetId`.
- **Scheduled Publishing:** Internal in-process ticker is disabled (`INTERNAL_SCHEDULER_ENABLED=false`) so Cloud Run scales cleanly to zero; **Cloud Scheduler** calls `POST /api/internal/cron/publish-scheduled` every 5 minutes (`Europe/London`) authenticated with `Authorization: Bearer <CRON_SECRET>`.

---

## Monthly Cost Breakdown (London `europe-west2`)

| Topology | Tenancy | Database | Estimated Cost | Best For |
|---|---|---|---|---|
| **Ultra-low-cost Charity** | `single-tenant` | External Neon / Supabase free tier (`--external-db`) | **~£0–£1 / mo** (Cloud Run free tier + pennies for GCS/Secrets) | Small Edinburgh/UK charities needing free hosting |
| **Managed Single-Charity** | `single-tenant` | Cloud SQL PG16 `db-f1-micro` (10 GB SSD) | **~£7–£10 / mo** | Charities wanting all data & backups inside one UK GCP project |
| **Hosted Multi-Charity SaaS** | `multi-tenant` | Cloud SQL PG16 `db-f1-micro` or `db-g1-small` | **~£12–£35 / mo** (for 10–30 charities; fits comfortably inside $100/mo GCP credit) | Agency / volunteer offering free or at-cost CMS spaces to local charities |

> Estimates assume typical UK charity editorial and website traffic with Cloud Run `min_instances = 0`, `512Mi` RAM, and CDN/framework caching on public charity sites.

---

## UK GDPR & Data Residency

Keeping all charity supporter, trustee, and editorial data inside the UK is the default:

- **Cloud Run service & Artifact Registry:** `europe-west2` (London)
- **Cloud SQL PostgreSQL 16 & automated backups:** `europe-west2`, `ssl_mode = ENCRYPTED_ONLY`, connected via the Cloud SQL Auth Proxy Unix socket (`/cloudsql/<PROJECT>:<REGION>:<INSTANCE>`)
- **Cloud Storage media bucket:** `europe-west2`, private (`public_access_prevention = enforced`), object versioning enabled
- **Secret Manager (`database-url`, `session-secret`, `cron-secret`):** `user-managed` replication pinned strictly to `europe-west2`
- **Cloud Scheduler:** `europe-west2`, `Europe/London` timezone
- **SSRF & Security defaults:** `WEBHOOK_ALLOW_PRIVATE_URLS=false` blocks access to `169.254.169.254` / `metadata.google.internal` from user-configured webhooks

---

## Option 1: Quick Deploy with `deploy-gcp.sh`

### Prerequisites
- [Google Cloud CLI (`gcloud`)](https://cloud.google.com/sdk/docs/install) authenticated (`gcloud auth login`)
- A GCP project with billing enabled (or free-tier / GCP credits)
- `openssl` installed locally

### Preview the deployment plan offline (`--dry-run`)
```bash
./deploy/gcp/deploy-gcp.sh --project my-charity-project --dry-run
```

### Deploy Single-Tenant Charity Site (Cloud SQL PG16)
```bash
./deploy/gcp/deploy-gcp.sh \
  --project my-charity-project \
  --space-slug forth-community-pantry \
  --space-name "Forth Community Pantry"
```

### Deploy Ultra-Low-Cost Single-Tenant (~£0/mo with Neon or Supabase)
```bash
./deploy/gcp/deploy-gcp.sh \
  --project my-charity-project \
  --external-db "postgresql://user:pass@ep-example.eu-west-2.aws.neon.tech/cairn?sslmode=require"
```

### Deploy Multi-Tenant Hosted SaaS (for multiple UK charities)
```bash
./deploy/gcp/deploy-gcp.sh \
  --project my-cairn-saas \
  --mode multi-tenant \
  --db-tier db-g1-small
```

After deployment finishes, open `<SERVICE_URL>/setup` to create your first admin (or `super_admin` in `multi-tenant` mode).

---

## Option 2: Infrastructure as Code with Terraform (`deploy/gcp/terraform/`)

### 1. Build and push the container image
```bash
export PROJECT_ID="my-charity-project"
export REGION="europe-west2"

gcloud services enable artifactregistry.googleapis.com cloudbuild.googleapis.com --project="$PROJECT_ID"
gcloud artifacts repositories create cairn-cms \
  --project="$PROJECT_ID" \
  --location="$REGION" \
  --repository-format=docker || true

gcloud builds submit . \
  --project="$PROJECT_ID" \
  --region="$REGION" \
  --tag="${REGION}-docker.pkg.dev/${PROJECT_ID}/cairn-cms/cairn-cms:v0.1.0"
```

### 2. Configure variables and apply
```bash
cd deploy/gcp/terraform
cp terraform.tfvars.example terraform.tfvars
# Edit terraform.tfvars with your project_id and image tag

terraform init
terraform plan
terraform apply
```

### 3. Set `app_url` after the first `terraform apply`
Because a Cloud Run service cannot reference its own `.uri` in its own environment variables during creation, `APP_URL` is omitted on the first apply (CSRF and `Secure` cookies still work via Google Front End's `Host` and `X-Forwarded-Proto` headers).

To ensure Magic Links, Space Invites, Google OAuth callbacks, and `/api/v1/openapi.json` emit your live HTTPS domain:
1. Copy the `service_url` output (or your custom domain, e.g. `https://cms.mycharity.org.uk`).
2. Set `app_url = "https://..."` in `terraform.tfvars`.
3. Run `terraform apply` once more.

---

## Custom Domain Mapping

Map a charity domain such as `cms.mycharity.org.uk` directly to Cloud Run (Google provisions and renews TLS automatically):

```bash
gcloud beta run domain-mappings create \
  --service=cairn-cms \
  --domain=cms.mycharity.org.uk \
  --region=europe-west2 \
  --project=my-charity-project
```

Follow the DNS record output (`CNAME` / `A` / `AAAA`), then update `APP_URL`:

```bash
gcloud run services update cairn-cms \
  --region=europe-west2 \
  --project=my-charity-project \
  --update-env-vars="APP_URL=https://cms.mycharity.org.uk"
```

---

## Zero-Downtime Upgrades

Cairn runs Drizzle migrations automatically on startup (`AUTO_MIGRATE=true`) protected by a PostgreSQL advisory lock (`pg_advisory_lock(742019381)`), so rolling Cloud Run revisions migrate cleanly without race conditions:

```bash
# Re-run deploy-gcp.sh with your existing flags (idempotent; preserves secrets & DB)
./deploy/gcp/deploy-gcp.sh --project my-charity-project

# Or deploy a new tagged image directly
gcloud run deploy cairn-cms \
  --project=my-charity-project \
  --region=europe-west2 \
  --image="europe-west2-docker.pkg.dev/my-charity-project/cairn-cms/cairn-cms:v0.2.0"
```
