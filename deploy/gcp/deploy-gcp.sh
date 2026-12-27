#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"

PROJECT_ID=""
REGION="europe-west2"
MODE="single-tenant"
EXTERNAL_DB=""
EXTERNAL_DB_EXPLICIT="false"
SERVICE_NAME="cairn-cms"
MEMORY="512Mi"
CPU="1"
MIN_INSTANCES="0"
MAX_INSTANCES="5"
DB_TIER="db-f1-micro"
IMAGE_URI=""
APP_URL=""
SPACE_SLUG="forth-community-pantry"
SPACE_NAME="Forth Community Pantry"
SCHEDULER_SCHEDULE="*/5 * * * *"
TIMEZONE="Europe/London"
DRY_RUN="false"

usage() {
  cat <<'EOF'
Cairn CMS — Google Cloud Run Deployment Script (Idempotent)

Deploys Cairn CMS to Google Cloud Run (v2) with UK GDPR data residency in
London (europe-west2) by default:
  - Single-tenant mode by default (or --mode multi-tenant for hosted SaaS)
  - Managed Cloud SQL PostgreSQL 16 (db-f1-micro, max_connections=60, SSL only)
    OR --external-db <DATABASE_URL> for ~£0/mo Neon / Supabase PostgreSQL
  - Private GCS media bucket with uniform bucket-level access & object versioning (no cloud SDK bloat)
  - Secret Manager (user-managed UK replication in --region)
  - Cloud Run scale-to-zero (512Mi RAM, 1 vCPU, port 8080)
  - Cloud Scheduler job triggering POST /api/internal/cron/publish-scheduled

Usage:
  deploy-gcp.sh [options]

Options:
  --project <ID>                GCP Project ID (default: active gcloud project)
  --region <REGION>             GCP region (default: europe-west2 [London, UK GDPR])
  --mode <MODE>                 single-tenant (default) | multi-tenant
  --external-db <DATABASE_URL>  Use an external PostgreSQL 16 URL (skips Cloud SQL)
  --service <NAME>              Cloud Run service & resource prefix (default: cairn-cms)
  --memory <MEM>                Cloud Run memory limit (default: 512Mi)
  --cpu <CPU>                   Cloud Run CPU limit (default: 1)
  --min-instances <N>           Minimum instances (default: 0 for scale-to-zero)
  --max-instances <N>           Maximum instances (default: 5)
  --db-tier <TIER>              Cloud SQL tier when managed DB is used (default: db-f1-micro)
  --image <URI>                 Prebuilt container image URI (skips Cloud Build)
  --app-url <URL>               Public base URL (default: auto-detected Cloud Run URL)
  --space-slug <SLUG>           Default single-tenant space slug (default: forth-community-pantry)
  --space-name <NAME>           Default single-tenant space name (default: "Forth Community Pantry")
  --scheduler-schedule <CRON>   Cloud Scheduler cron expression (default: "*/5 * * * *")
  --timezone <TZ>               Cloud Scheduler timezone (default: Europe/London)
  --dry-run                     Print full deployment plan without calling GCP APIs
  -h, --help                    Show this help message and exit

Examples:
  # Default single-tenant charity site in London with Cloud SQL
  ./deploy/gcp/deploy-gcp.sh --project my-charity-gcp

  # Near-£0/mo single-tenant with Neon / Supabase external PostgreSQL
  ./deploy/gcp/deploy-gcp.sh --project my-charity-gcp \
    --external-db "postgresql://user:pass@ep-example.eu-west-2.aws.neon.tech/cairn?sslmode=require"

  # Multi-tenant hosted SaaS mode (multiple charities + onboarding approval queue)
  ./deploy/gcp/deploy-gcp.sh --project my-saas-gcp --mode multi-tenant

  # Dry-run plan preview (works offline with no GCP credentials)
  ./deploy/gcp/deploy-gcp.sh --project demo-charity --dry-run
EOF
}

die() {
  printf '[cairn:gcp] ERROR: %s\n' "$*" >&2
  exit 1
}

log() {
  printf '[cairn:gcp] %s\n' "$*"
}

require_value() {
  local flag="$1"
  local remaining="$2"
  if [[ "$remaining" -lt 2 ]]; then
    die "Missing value for ${flag}"
  fi
}

# Redact userinfo and sensitive query parameter values from a PostgreSQL URL before displaying.
redact_db_url() {
  local raw="$1"
  if [[ "$raw" == *"://"* ]]; then
    local scheme="${raw%%://*}"
    local rest="${raw#*://}"
    local authority="${rest%%[/?#]*}"
    local suffix="${rest#"$authority"}"
    if [[ "$authority" == *"@"* ]]; then
      local hostport="${authority##*@}"
      local fragment=""
      if [[ "$suffix" == *"#"* ]]; then
        suffix="${suffix%%#*}"
        fragment="#<REDACTED>"
      fi
      if [[ "$suffix" == *"?"* ]]; then
        local path_part="${suffix%%\?*}"
        local query_part="${suffix#*\?}"
        local redacted_query=""
        local pair key val key_lower
        local -a qpairs=()
        IFS='&' read -r -a qpairs <<< "$query_part"
        for pair in "${qpairs[@]}"; do
          [[ -z "$pair" ]] && continue
          if [[ "$pair" == *"="* ]]; then
            key="${pair%%=*}"
            val="${pair#*=}"
            key_lower="${key,,}"
            case "$key_lower" in
              sslmode|host|schema|connect_timeout|application_name|channel_binding|target_session_attrs)
                redacted_query+="${redacted_query:+&}${key}=${val}"
                ;;
              *)
                redacted_query+="${redacted_query:+&}${key}=<REDACTED>"
                ;;
            esac
          else
            redacted_query+="${redacted_query:+&}<REDACTED>"
          fi
        done
        suffix="${path_part}?${redacted_query}"
      fi
      printf '%s://<REDACTED>@%s%s%s' "$scheme" "$hostport" "$suffix" "$fragment"
      return 0
    fi
  fi
  printf '<REDACTED_DATABASE_URL>'
}

yaml_quote() {
  local v="$1"
  v="${v//\\/\\\\}"
  v="${v//\"/\\\"}"
  printf '"%s"' "$v"
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --project)
      require_value "$1" "$#"
      PROJECT_ID="$2"
      shift 2
      ;;
    --region)
      require_value "$1" "$#"
      REGION="$2"
      shift 2
      ;;
    --mode)
      require_value "$1" "$#"
      MODE="$2"
      shift 2
      ;;
    --external-db)
      require_value "$1" "$#"
      EXTERNAL_DB="$2"
      EXTERNAL_DB_EXPLICIT="true"
      shift 2
      ;;
    --service)
      require_value "$1" "$#"
      SERVICE_NAME="$2"
      shift 2
      ;;
    --memory)
      require_value "$1" "$#"
      MEMORY="$2"
      shift 2
      ;;
    --cpu)
      require_value "$1" "$#"
      CPU="$2"
      shift 2
      ;;
    --min-instances)
      require_value "$1" "$#"
      MIN_INSTANCES="$2"
      shift 2
      ;;
    --max-instances)
      require_value "$1" "$#"
      MAX_INSTANCES="$2"
      shift 2
      ;;
    --db-tier)
      require_value "$1" "$#"
      DB_TIER="$2"
      shift 2
      ;;
    --image)
      require_value "$1" "$#"
      IMAGE_URI="$2"
      shift 2
      ;;
    --app-url)
      require_value "$1" "$#"
      APP_URL="$2"
      shift 2
      ;;
    --space-slug)
      require_value "$1" "$#"
      SPACE_SLUG="$2"
      shift 2
      ;;
    --space-name)
      require_value "$1" "$#"
      SPACE_NAME="$2"
      shift 2
      ;;
    --scheduler-schedule)
      require_value "$1" "$#"
      SCHEDULER_SCHEDULE="$2"
      shift 2
      ;;
    --timezone)
      require_value "$1" "$#"
      TIMEZONE="$2"
      shift 2
      ;;
    --dry-run)
      DRY_RUN="true"
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      die "Unknown option: $1 (run with --help for usage)"
      ;;
  esac
done

# Validate inputs early (runs in both --dry-run and live mode)
case "$MODE" in
  single-tenant|multi-tenant) ;;
  *) die "Invalid --mode '${MODE}'. Must be 'single-tenant' or 'multi-tenant'." ;;
esac

if ! [[ "$SERVICE_NAME" =~ ^[a-z][a-z0-9-]{1,25}[a-z0-9]$ ]]; then
  die "Invalid --service '${SERVICE_NAME}'. Use 3-27 lowercase letters, digits, or hyphens (must start with a letter and end with a letter/digit)."
fi

if ! [[ "$MIN_INSTANCES" =~ ^[0-9]+$ ]]; then
  die "--min-instances must be a non-negative integer (got: ${MIN_INSTANCES})"
fi

if ! [[ "$MAX_INSTANCES" =~ ^[0-9]+$ ]] || [[ "$MAX_INSTANCES" -lt 1 ]]; then
  die "--max-instances must be a positive integer (got: ${MAX_INSTANCES})"
fi

if [[ "$MIN_INSTANCES" -gt "$MAX_INSTANCES" ]]; then
  die "--min-instances (${MIN_INSTANCES}) cannot exceed --max-instances (${MAX_INSTANCES})"
fi

if [[ -n "$APP_URL" ]]; then
  if [[ "$APP_URL" =~ [[:cntrl:]] ]]; then
    die "--app-url must not contain control characters."
  fi
  if ! [[ "$APP_URL" =~ ^https?:// ]]; then
    die "--app-url must start with http:// or https:// (got: ${APP_URL})"
  fi
fi

if [[ -z "${SPACE_NAME//[[:space:]]/}" ]]; then
  die "--space-name cannot be empty."
fi

if [[ "$SPACE_NAME" =~ [[:cntrl:]] ]]; then
  die "--space-name must not contain control characters or newlines."
fi

if ! [[ "$SPACE_SLUG" =~ ^[a-z0-9]+(-[a-z0-9]+)*$ ]]; then
  die "Invalid --space-slug '${SPACE_SLUG}'. Use lowercase letters, numbers, and hyphens only."
fi

USE_CLOUD_SQL="true"
if [[ "$EXTERNAL_DB_EXPLICIT" == "true" ]]; then
  EXTERNAL_DB="${EXTERNAL_DB#"${EXTERNAL_DB%%[![:space:]]*}"}"
  EXTERNAL_DB="${EXTERNAL_DB%"${EXTERNAL_DB##*[![:space:]]}"}"
  if [[ -z "$EXTERNAL_DB" ]]; then
    die "--external-db cannot be empty or whitespace-only."
  fi
fi
if [[ -n "$EXTERNAL_DB" ]]; then
  USE_CLOUD_SQL="false"
  if [[ "$EXTERNAL_DB" != *"sslmode="* ]]; then
    log "WARNING: --external-db URL does not include 'sslmode='. For Neon/Supabase, '?sslmode=require' is strongly recommended."
  fi
fi

# Resolve project ID cleanly
if [[ -z "$PROJECT_ID" ]]; then
  if command -v gcloud >/dev/null 2>&1; then
    PROJECT_ID="$(gcloud config get-value project 2>/dev/null || true)"
  fi
  if [[ -z "$PROJECT_ID" || "$PROJECT_ID" == "(unset)" ]]; then
    if [[ "$DRY_RUN" == "true" ]]; then
      PROJECT_ID="example-charity-project"
    else
      die "No GCP project set. Pass --project <PROJECT_ID> or run 'gcloud config set project <PROJECT_ID>'."
    fi
  fi
fi

# Derived GCP resource identifiers
SA_NAME="${SERVICE_NAME}-sa"
SA_EMAIL="${SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"
AR_REPO="${SERVICE_NAME}"
DEFAULT_IMAGE="${REGION}-docker.pkg.dev/${PROJECT_ID}/${AR_REPO}/${SERVICE_NAME}:latest"
RESOLVED_IMAGE="${IMAGE_URI:-$DEFAULT_IMAGE}"
MEDIA_BUCKET="${PROJECT_ID}-${SERVICE_NAME}-media"
SQL_INSTANCE="${SERVICE_NAME}-pg"
SQL_CONNECTION_NAME="${PROJECT_ID}:${REGION}:${SQL_INSTANCE}"
SECRET_DB="${SERVICE_NAME}-database-url"
SECRET_SESSION="${SERVICE_NAME}-session-secret"
SECRET_CRON="${SERVICE_NAME}-cron-secret"
SCHEDULER_JOB="${SERVICE_NAME}-publish-scheduled"

APIS=(
  "run.googleapis.com"
  "artifactregistry.googleapis.com"
  "cloudbuild.googleapis.com"
  "secretmanager.googleapis.com"
  "cloudscheduler.googleapis.com"
  "storage.googleapis.com"
  "iam.googleapis.com"
)
if [[ "$USE_CLOUD_SQL" == "true" ]]; then
  APIS+=("sqladmin.googleapis.com")
fi

if [[ "$DRY_RUN" == "true" ]]; then
  DB_SUMMARY="Managed Cloud SQL PostgreSQL 16 (${SQL_INSTANCE}, tier=${DB_TIER}, max_connections=60, ssl=ENCRYPTED_ONLY, socket=/cloudsql/${SQL_CONNECTION_NAME})"
  if [[ "$USE_CLOUD_SQL" != "true" ]]; then
    DB_SUMMARY="External PostgreSQL ($(redact_db_url "$EXTERNAL_DB")) — managed Cloud SQL skipped"
  fi
  IMAGE_PLAN="Build via Cloud Build from ${REPO_ROOT} -> ${RESOLVED_IMAGE}"
  if [[ -n "$IMAGE_URI" ]]; then
    IMAGE_PLAN="Use prebuilt image ${RESOLVED_IMAGE} (Cloud Build skipped)"
  fi
  APP_URL_PLAN="${APP_URL:-<auto-set to Cloud Run SERVICE_URL after deploy>}"

  PLANNED_BUILD_CMDS=""
  if [[ -z "$IMAGE_URI" ]]; then
    PLANNED_BUILD_CMDS="   gcloud artifacts repositories create ${AR_REPO} --project=${PROJECT_ID} --location=${REGION} --repository-format=docker
   gcloud builds submit ${REPO_ROOT} --project=${PROJECT_ID} --region=${REGION} --tag=${RESOLVED_IMAGE}
"
  fi

  PLANNED_SQL_CMDS=""
  PLANNED_CLOUDSQL_FLAG=""
  if [[ "$USE_CLOUD_SQL" == "true" ]]; then
    PLANNED_SQL_CMDS="   gcloud sql instances create ${SQL_INSTANCE} --project=${PROJECT_ID} --database-version=POSTGRES_16 --tier=${DB_TIER} --edition=ENTERPRISE --region=${REGION} --storage-type=SSD --storage-size=10GB --storage-auto-increase --database-flags=max_connections=60 --ssl-mode=ENCRYPTED_ONLY
   gcloud sql databases create cairn --instance=${SQL_INSTANCE} --project=${PROJECT_ID}
"
    PLANNED_CLOUDSQL_FLAG=" --add-cloudsql-instances=${SQL_CONNECTION_NAME}"
  fi

  cat <<EOF
========================================================================
 Cairn CMS — Google Cloud Run Deployment Plan (--dry-run)
========================================================================
 Project ID        : ${PROJECT_ID}
 Region            : ${REGION} (UK GDPR London default)
 Tenancy Mode      : ${MODE}
 Service Name      : ${SERVICE_NAME}
 Service Account   : ${SA_EMAIL}
 Container Image   : ${IMAGE_PLAN}
 Database          : ${DB_SUMMARY}
 Media Storage     : gs://${MEDIA_BUCKET} (private, uniform access, object versioning enabled, roles/storage.objectAdmin)
 Secret Manager    : ${SECRET_DB}, ${SECRET_SESSION}, ${SECRET_CRON}
                     (user-managed replication in ${REGION}; values <REDACTED>)
 Cloud Run Runtime : port=8080 (PORT env var NOT set), memory=${MEMORY}, cpu=${CPU}
                     min-instances=${MIN_INSTANCES}, max-instances=${MAX_INSTANCES}, cpu-throttling, cpu-boost
 Env Vars          : NODE_ENV=production, CAIRN_MODE=${MODE}, STORAGE_DRIVER=gcs,
                     GCS_BUCKET=${MEDIA_BUCKET}, INTERNAL_SCHEDULER_ENABLED=false,
                     AUTO_MIGRATE=true, WEBHOOK_ALLOW_PRIVATE_URLS=false,
                     TRUST_PROXY_HOPS=1, DEFAULT_SPACE_SLUG=${SPACE_SLUG},
                     DEFAULT_SPACE_NAME=${SPACE_NAME}, APP_URL=${APP_URL_PLAN}
 Cloud Scheduler   : ${SCHEDULER_JOB} (${SCHEDULER_SCHEDULE}, ${TIMEZONE})
                     POST <SERVICE_URL>/api/internal/cron/publish-scheduled
                     Headers: Authorization: Bearer <CRON_SECRET>, Content-Type: application/json
                     (no OIDC token)

 APIs to enable:
   ${APIS[*]}

 Planned Commands:
   gcloud services enable ${APIS[*]} --project=${PROJECT_ID}
   gcloud iam service-accounts create ${SA_NAME} --project=${PROJECT_ID} --display-name="Cairn CMS Cloud Run (${SERVICE_NAME})"
${PLANNED_BUILD_CMDS}   gcloud storage buckets create gs://${MEDIA_BUCKET} --project=${PROJECT_ID} --location=${REGION} --default-storage-class=STANDARD --uniform-bucket-level-access --public-access-prevention
${PLANNED_SQL_CMDS}   gcloud secrets create ${SECRET_DB} --project=${PROJECT_ID} --replication-policy=user-managed --locations=${REGION}
   gcloud secrets create ${SECRET_SESSION} --project=${PROJECT_ID} --replication-policy=user-managed --locations=${REGION}
   gcloud secrets create ${SECRET_CRON} --project=${PROJECT_ID} --replication-policy=user-managed --locations=${REGION}
   gcloud run deploy ${SERVICE_NAME} --project=${PROJECT_ID} --region=${REGION} --image=${RESOLVED_IMAGE} --service-account=${SA_EMAIL} --allow-unauthenticated --port=8080 --memory=${MEMORY} --cpu=${CPU} --cpu-throttling --cpu-boost --min-instances=${MIN_INSTANCES} --max-instances=${MAX_INSTANCES}${PLANNED_CLOUDSQL_FLAG}
   gcloud scheduler jobs create http ${SCHEDULER_JOB} --project=${PROJECT_ID} --location=${REGION} --schedule="${SCHEDULER_SCHEDULE}" --time-zone="${TIMEZONE}" --http-method=POST --uri="<SERVICE_URL>/api/internal/cron/publish-scheduled"

 No GCP API calls were made (--dry-run).
========================================================================
EOF
  exit 0
fi

# Live execution prerequisites
command -v gcloud >/dev/null 2>&1 || die "gcloud CLI not found. Install Google Cloud SDK first."
command -v openssl >/dev/null 2>&1 || die "openssl not found in PATH."

# Under access-token auth (e.g. headless/remote environments), gcloud does not
# automatically bind quota to --project; pass --billing-project for project-scoped
# APIs (omitted on gcloud services and gcloud projects).
gcloud_scoped() {
  if [[ -n "${CLOUDSDK_AUTH_ACCESS_TOKEN:-}${CLOUDSDK_AUTH_ACCESS_TOKEN_FILE:-}" ]]; then
    gcloud "$@" --billing-project="$PROJECT_ID"
  else
    gcloud "$@"
  fi
}

secret_has_enabled_version() {
  local secret_name="$1"
  local versions=""
  versions="$(gcloud_scoped secrets versions list "$secret_name" \
    --project="$PROJECT_ID" \
    --filter="state=ENABLED" \
    --format="value(name)" 2>/dev/null || true)"
  [[ -n "$versions" ]]
}

ensure_secret_exists() {
  local secret_name="$1"
  if ! gcloud_scoped secrets describe "$secret_name" --project="$PROJECT_ID" >/dev/null 2>&1; then
    log "Creating Secret Manager secret '${secret_name}' (user-managed in ${REGION})..."
    gcloud_scoped secrets create "$secret_name" \
      --project="$PROJECT_ID" \
      --replication-policy="user-managed" \
      --locations="$REGION"
  fi
  gcloud_scoped secrets add-iam-policy-binding "$secret_name" \
    --project="$PROJECT_ID" \
    --member="serviceAccount:${SA_EMAIL}" \
    --role="roles/secretmanager.secretAccessor" \
    --quiet >/dev/null
}

log "1/9 Enabling required Google Cloud APIs in project '${PROJECT_ID}'..."
gcloud services enable "${APIS[@]}" --project="$PROJECT_ID"

log "2/9 Ensuring least-privilege service account '${SA_EMAIL}'..."
if ! gcloud_scoped iam service-accounts describe "$SA_EMAIL" --project="$PROJECT_ID" >/dev/null 2>&1; then
  gcloud_scoped iam service-accounts create "$SA_NAME" \
    --project="$PROJECT_ID" \
    --display-name="Cairn CMS Cloud Run (${SERVICE_NAME})"
fi

log "3/9 Ensuring Artifact Registry repository & container image..."
if [[ -z "$IMAGE_URI" ]]; then
  if ! gcloud_scoped artifacts repositories describe "$AR_REPO" \
    --location="$REGION" \
    --project="$PROJECT_ID" >/dev/null 2>&1; then
    gcloud_scoped artifacts repositories create "$AR_REPO" \
      --project="$PROJECT_ID" \
      --location="$REGION" \
      --repository-format=docker \
      --description="Cairn CMS container images"
  fi
  log "Building and pushing container image via Cloud Build -> ${RESOLVED_IMAGE}..."
  gcloud_scoped builds submit "$REPO_ROOT" \
    --project="$PROJECT_ID" \
    --region="$REGION" \
    --tag="$RESOLVED_IMAGE"
else
  log "Using prebuilt container image: ${RESOLVED_IMAGE}"
fi

log "4/9 Ensuring private GCS media bucket 'gs://${MEDIA_BUCKET}' in ${REGION}..."
if ! gcloud_scoped storage buckets describe "gs://${MEDIA_BUCKET}" --project="$PROJECT_ID" >/dev/null 2>&1; then
  gcloud_scoped storage buckets create "gs://${MEDIA_BUCKET}" \
    --project="$PROJECT_ID" \
    --location="$REGION" \
    --default-storage-class=STANDARD \
    --uniform-bucket-level-access \
    --public-access-prevention
fi
gcloud_scoped storage buckets update "gs://${MEDIA_BUCKET}" \
  --project="$PROJECT_ID" \
  --versioning \
  --quiet >/dev/null
gcloud_scoped storage buckets add-iam-policy-binding "gs://${MEDIA_BUCKET}" \
  --project="$PROJECT_ID" \
  --member="serviceAccount:${SA_EMAIL}" \
  --role="roles/storage.objectAdmin" \
  --quiet >/dev/null

log "5/9 Configuring PostgreSQL database..."
ensure_secret_exists "$SECRET_DB"

if [[ "$USE_CLOUD_SQL" == "true" ]]; then
  if ! gcloud_scoped sql instances describe "$SQL_INSTANCE" --project="$PROJECT_ID" >/dev/null 2>&1; then
    log "Creating Cloud SQL PostgreSQL 16 instance '${SQL_INSTANCE}' (${DB_TIER}, ${REGION})..."
    gcloud_scoped sql instances create "$SQL_INSTANCE" \
      --project="$PROJECT_ID" \
      --database-version=POSTGRES_16 \
      --tier="$DB_TIER" \
      --edition=ENTERPRISE \
      --region="$REGION" \
      --storage-type=SSD \
      --storage-size=10GB \
      --storage-auto-increase \
      --backup-start-time=03:00 \
      --retained-backups-count=14 \
      --database-flags=max_connections=60 \
      --ssl-mode=ENCRYPTED_ONLY
  else
    log "Cloud SQL instance '${SQL_INSTANCE}' already exists; ensuring max_connections=60..."
    gcloud_scoped sql instances patch "$SQL_INSTANCE" \
      --project="$PROJECT_ID" \
      --database-flags=max_connections=60 \
      --quiet >/dev/null
  fi

  if ! gcloud_scoped sql databases describe cairn \
    --instance="$SQL_INSTANCE" \
    --project="$PROJECT_ID" >/dev/null 2>&1; then
    gcloud_scoped sql databases create cairn \
      --instance="$SQL_INSTANCE" \
      --project="$PROJECT_ID"
  fi

  gcloud projects add-iam-policy-binding "$PROJECT_ID" \
    --member="serviceAccount:${SA_EMAIL}" \
    --role="roles/cloudsql.client" \
    --quiet >/dev/null

  if ! secret_has_enabled_version "$SECRET_DB"; then
    DB_PASS="$(openssl rand -hex 24)"
    SQL_USERS="$(gcloud_scoped sql users list --instance="$SQL_INSTANCE" --project="$PROJECT_ID" --format="value(name)")"
    if grep -qx "cairn" <<< "$SQL_USERS"; then
      gcloud_scoped sql users set-password cairn \
        --instance="$SQL_INSTANCE" \
        --project="$PROJECT_ID" \
        --password="$DB_PASS" \
        --quiet >/dev/null
    else
      gcloud_scoped sql users create cairn \
        --instance="$SQL_INSTANCE" \
        --project="$PROJECT_ID" \
        --password="$DB_PASS" \
        --quiet >/dev/null
    fi
    DB_URL="postgresql://cairn:${DB_PASS}@localhost/cairn?host=/cloudsql/${SQL_CONNECTION_NAME}"
    printf '%s' "$DB_URL" | gcloud_scoped secrets versions add "$SECRET_DB" \
      --project="$PROJECT_ID" \
      --data-file=- >/dev/null
    unset DB_PASS DB_URL
  else
    log "Reusing existing '${SECRET_DB}' secret version."
  fi
else
  log "Using external PostgreSQL database ($(redact_db_url "$EXTERNAL_DB")); skipping Cloud SQL."
  printf '%s' "$EXTERNAL_DB" | gcloud_scoped secrets versions add "$SECRET_DB" \
    --project="$PROJECT_ID" \
    --data-file=- >/dev/null
fi

log "6/9 Ensuring session and cron secrets in Secret Manager..."
ensure_secret_exists "$SECRET_SESSION"
if ! secret_has_enabled_version "$SECRET_SESSION"; then
  SESSION_VAL="$(openssl rand -hex 32)"
  printf '%s' "$SESSION_VAL" | gcloud_scoped secrets versions add "$SECRET_SESSION" \
    --project="$PROJECT_ID" \
    --data-file=- >/dev/null
  unset SESSION_VAL
fi

ensure_secret_exists "$SECRET_CRON"
if ! secret_has_enabled_version "$SECRET_CRON"; then
  CRON_VAL="$(openssl rand -hex 32)"
  printf '%s' "$CRON_VAL" | gcloud_scoped secrets versions add "$SECRET_CRON" \
    --project="$PROJECT_ID" \
    --data-file=- >/dev/null
  unset CRON_VAL
fi

log "7/9 Deploying Cloud Run service '${SERVICE_NAME}' in ${REGION}..."
# Write Cloud Run env vars to a temporary YAML file (chmod 600) so arbitrary
# characters in SPACE_NAME (such as '@', ',', '"', '&', spaces) are encoded safely
# without delimiter splitting or env-var injection.
ENV_VARS_FILE="$(mktemp "${TMPDIR:-/tmp}/cairn-gcp-env.XXXXXX.yaml")"
chmod 600 "$ENV_VARS_FILE"
cleanup_env_file() {
  if [[ -n "${ENV_VARS_FILE:-}" ]]; then
    rm -f "$ENV_VARS_FILE"
  fi
}
trap cleanup_env_file EXIT

{
  printf 'NODE_ENV: %s\n' "$(yaml_quote "production")"
  printf 'CAIRN_MODE: %s\n' "$(yaml_quote "$MODE")"
  printf 'STORAGE_DRIVER: %s\n' "$(yaml_quote "gcs")"
  printf 'GCS_BUCKET: %s\n' "$(yaml_quote "$MEDIA_BUCKET")"
  printf 'INTERNAL_SCHEDULER_ENABLED: %s\n' "$(yaml_quote "false")"
  printf 'AUTO_MIGRATE: %s\n' "$(yaml_quote "true")"
  printf 'WEBHOOK_ALLOW_PRIVATE_URLS: %s\n' "$(yaml_quote "false")"
  printf 'TRUST_PROXY_HOPS: %s\n' "$(yaml_quote "1")"
  printf 'DEFAULT_SPACE_SLUG: %s\n' "$(yaml_quote "$SPACE_SLUG")"
  printf 'DEFAULT_SPACE_NAME: %s\n' "$(yaml_quote "$SPACE_NAME")"
  if [[ -n "$APP_URL" ]]; then
    printf 'APP_URL: %s\n' "$(yaml_quote "$APP_URL")"
  fi
} > "$ENV_VARS_FILE"

RUN_ARGS=(
  run deploy "$SERVICE_NAME"
  --project="$PROJECT_ID"
  --region="$REGION"
  --image="$RESOLVED_IMAGE"
  --service-account="$SA_EMAIL"
  --allow-unauthenticated
  --port=8080
  --memory="$MEMORY"
  --cpu="$CPU"
  --cpu-throttling
  --cpu-boost
  --min-instances="$MIN_INSTANCES"
  --max-instances="$MAX_INSTANCES"
  --timeout=60s
  --env-vars-file="$ENV_VARS_FILE"
  --set-secrets="DATABASE_URL=${SECRET_DB}:latest,SESSION_SECRET=${SECRET_SESSION}:latest,CRON_SECRET=${SECRET_CRON}:latest"
  --quiet
)
if [[ "$USE_CLOUD_SQL" == "true" ]]; then
  RUN_ARGS+=(--add-cloudsql-instances="$SQL_CONNECTION_NAME")
fi

gcloud_scoped "${RUN_ARGS[@]}"

log "8/9 Resolving live Cloud Run URL and syncing APP_URL..."
SERVICE_URL="$(gcloud_scoped run services describe "$SERVICE_NAME" \
  --project="$PROJECT_ID" \
  --region="$REGION" \
  --format='value(status.url)')"
[[ -n "$SERVICE_URL" ]] || die "Could not resolve Cloud Run service URL."

FINAL_APP_URL="${APP_URL:-$SERVICE_URL}"
if [[ -z "$APP_URL" ]]; then
  CURRENT_APP_URL="$(gcloud_scoped run services describe "$SERVICE_NAME" \
    --project="$PROJECT_ID" \
    --region="$REGION" \
    --format="value(spec.template.spec.containers[0].env[name=APP_URL].value)" 2>/dev/null || true)"
  if [[ "$CURRENT_APP_URL" != "$SERVICE_URL" ]]; then
    log "Setting APP_URL=${SERVICE_URL} on Cloud Run service..."
    gcloud_scoped run services update "$SERVICE_NAME" \
      --project="$PROJECT_ID" \
      --region="$REGION" \
      --update-env-vars="APP_URL=${SERVICE_URL}" \
      --quiet >/dev/null
  fi
fi

log "9/9 Ensuring Cloud Scheduler job '${SCHEDULER_JOB}' for scheduled publishing..."
CRON_SECRET_LIVE="$(gcloud_scoped secrets versions access latest \
  --secret="$SECRET_CRON" \
  --project="$PROJECT_ID")"

SCHEDULER_URI="${SERVICE_URL}/api/internal/cron/publish-scheduled"
if gcloud_scoped scheduler jobs describe "$SCHEDULER_JOB" \
  --location="$REGION" \
  --project="$PROJECT_ID" >/dev/null 2>&1; then
  gcloud_scoped scheduler jobs update http "$SCHEDULER_JOB" \
    --project="$PROJECT_ID" \
    --location="$REGION" \
    --schedule="$SCHEDULER_SCHEDULE" \
    --time-zone="$TIMEZONE" \
    --http-method=POST \
    --uri="$SCHEDULER_URI" \
    --update-headers="Authorization=Bearer ${CRON_SECRET_LIVE},Content-Type=application/json" \
    --quiet >/dev/null
else
  gcloud_scoped scheduler jobs create http "$SCHEDULER_JOB" \
    --project="$PROJECT_ID" \
    --location="$REGION" \
    --schedule="$SCHEDULER_SCHEDULE" \
    --time-zone="$TIMEZONE" \
    --http-method=POST \
    --uri="$SCHEDULER_URI" \
    --headers="Authorization=Bearer ${CRON_SECRET_LIVE},Content-Type=application/json" \
    --quiet >/dev/null
fi
unset CRON_SECRET_LIVE

cat <<EOF

========================================================================
 Cairn CMS deployed to Google Cloud Run!
========================================================================
 Service URL       : ${SERVICE_URL}
 Admin Studio Setup: ${FINAL_APP_URL}/setup
 OpenAPI Spec      : ${FINAL_APP_URL}/api/v1/openapi.json
 Mode              : ${MODE}
 Region            : ${REGION}
 Media Bucket      : gs://${MEDIA_BUCKET}
 Scheduler Job     : ${SCHEDULER_JOB} (${SCHEDULER_SCHEDULE}, ${TIMEZONE})
========================================================================
EOF
