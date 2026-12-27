#!/usr/bin/env bash
set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMPOSE_FILE="${COMPOSE_FILE:-${SCRIPT_DIR}/docker-compose.yml}"
ENV_FILE="${ENV_FILE:-${SCRIPT_DIR}/.env}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/cairn}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"
OFFSITE_CMD="${OFFSITE_CMD:-}"

usage() {
  cat <<'EOF'
Cairn CMS — PostgreSQL & Local Uploads Backup Script

Creates verified, timestamped backups of:
  1. PostgreSQL database (pg_dump | gzip -9, verified with gzip -t)
  2. Local uploads Docker volume (tar.gz, verified with tar -tzf; skipped for gcs/s3)
  3. SHA-256 checksum manifest (checksums-<timestamp>.sha256)

Usage:
  backup.sh [options]

Options:
  --backup-dir <DIR>       Destination directory (default: /var/backups/cairn)
  --retention-days <N>     Delete backup files older than N days (default: 14)
  --compose-file <PATH>    Path to docker-compose.yml (default: <script_dir>/docker-compose.yml)
  --env-file <PATH>        Path to .env file (default: <script_dir>/.env)
  --offsite-cmd <CMD>      Optional post-backup shell command (e.g. "rclone copy /var/backups/cairn remote:cairn")
  -h, --help               Show this help message and restore instructions

Environment overrides:
  BACKUP_DIR, RETENTION_DAYS, COMPOSE_FILE, ENV_FILE, OFFSITE_CMD, RCLONE_REMOTE

Restore instructions:
  1. Verify checksums:
       cd /var/backups/cairn && sha256sum -c checksums-<TIMESTAMP>.sha256
  2. Restore PostgreSQL:
       docker compose -f deploy/docker/docker-compose.yml --env-file deploy/docker/.env stop cairn
       gunzip -c /var/backups/cairn/db-<TIMESTAMP>.sql.gz | \
         docker compose -f deploy/docker/docker-compose.yml --env-file deploy/docker/.env \
         exec -T db psql -U cairn -d cairn
  3. Restore local uploads volume (if STORAGE_DRIVER=local):
       docker run --rm \
         -v cairn_uploads:/dst \
         -v /var/backups/cairn:/src:ro \
         alpine:3.21 sh -c 'rm -rf /dst/* && tar -xzf /src/uploads-<TIMESTAMP>.tar.gz -C /dst'
  4. Restart Cairn:
       docker compose -f deploy/docker/docker-compose.yml --env-file deploy/docker/.env start cairn
EOF
}

die() {
  printf '[cairn:backup] ERROR: %s\n' "$*" >&2
  exit 1
}

log() {
  printf '[cairn:backup] %s\n' "$*"
}

require_value() {
  local flag="$1"
  local remaining="$2"
  if [[ "$remaining" -lt 2 ]]; then
    die "Missing value for ${flag}"
  fi
}

# Safely read a single key from a dotenv file without sourcing/executing it.
read_env_var() {
  local key="$1"
  local file="$2"
  local default_val="$3"
  local line=""
  local val=""

  if [[ ! -f "$file" ]]; then
    printf '%s' "$default_val"
    return 0
  fi

  line="$(grep -E "^[[:space:]]*${key}=" "$file" | tail -n 1 || true)"
  if [[ -z "$line" ]]; then
    printf '%s' "$default_val"
    return 0
  fi

  val="${line#*=}"
  # Strip trailing CR first if file has CRLF endings.
  val="${val%$'\r'}"
  # Trim surrounding double or single quotes if present.
  val="${val#\"}"
  val="${val%\"}"
  val="${val#\'}"
  val="${val%\'}"

  if [[ -z "$val" ]]; then
    printf '%s' "$default_val"
  else
    printf '%s' "$val"
  fi
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --backup-dir)
      require_value "$1" "$#"
      BACKUP_DIR="$2"
      shift 2
      ;;
    --retention-days)
      require_value "$1" "$#"
      RETENTION_DAYS="$2"
      shift 2
      ;;
    --compose-file)
      require_value "$1" "$#"
      COMPOSE_FILE="$2"
      shift 2
      ;;
    --env-file)
      require_value "$1" "$#"
      ENV_FILE="$2"
      shift 2
      ;;
    --offsite-cmd)
      require_value "$1" "$#"
      OFFSITE_CMD="$2"
      shift 2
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

if ! [[ "$RETENTION_DAYS" =~ ^[0-9]+$ ]] || [[ "$RETENTION_DAYS" -lt 1 ]]; then
  die "--retention-days must be a positive integer (got: ${RETENTION_DAYS})"
fi

command -v docker >/dev/null 2>&1 || die "docker CLI not found in PATH"
[[ -f "$COMPOSE_FILE" ]] || die "Compose file not found: ${COMPOSE_FILE}"

COMPOSE_ARGS=(-f "$COMPOSE_FILE")
if [[ -f "$ENV_FILE" ]]; then
  COMPOSE_ARGS+=(--env-file "$ENV_FILE")
fi

POSTGRES_USER="$(read_env_var "POSTGRES_USER" "$ENV_FILE" "cairn")"
POSTGRES_DB="$(read_env_var "POSTGRES_DB" "$ENV_FILE" "cairn")"
STORAGE_DRIVER="$(read_env_var "STORAGE_DRIVER" "$ENV_FILE" "local")"
COMPOSE_PROJECT="$(read_env_var "COMPOSE_PROJECT_NAME" "$ENV_FILE" "cairn")"

mkdir -p "$BACKUP_DIR"
BACKUP_DIR="$(cd -- "$BACKUP_DIR" && pwd)"
chmod 700 "$BACKUP_DIR" || true

TS="$(date -u +%Y%m%dT%H%M%SZ)"
DB_FILE="${BACKUP_DIR}/db-${TS}.sql.gz"
DB_TMP="${DB_FILE}.tmp"
UPLOADS_FILE="${BACKUP_DIR}/uploads-${TS}.tar.gz"
UPLOADS_TMP="${UPLOADS_FILE}.tmp"
CHECKSUM_FILE="${BACKUP_DIR}/checksums-${TS}.sha256"
CHECKSUM_TMP="${CHECKSUM_FILE}.tmp"
CREATED_FILES=()
HAS_UPLOADS_BACKUP="false"

cleanup_tmp_backups() {
  rm -f "${DB_TMP:-}" "${UPLOADS_TMP:-}" "${CHECKSUM_TMP:-}"
}
trap cleanup_tmp_backups EXIT

log "Starting PostgreSQL backup (${POSTGRES_DB} as ${POSTGRES_USER})..."
docker compose "${COMPOSE_ARGS[@]}" exec -T db \
  pg_dump -U "$POSTGRES_USER" --no-owner --no-acl --clean --if-exists "$POSTGRES_DB" \
  | gzip -9 > "$DB_TMP"

gzip -t "$DB_TMP" || die "PostgreSQL backup failed gzip integrity check: ${DB_FILE}"
[[ -s "$DB_TMP" ]] || die "PostgreSQL backup file is empty: ${DB_FILE}"
chmod 600 "$DB_TMP"
log "Verified PostgreSQL dump staging archive ($(du -h "$DB_TMP" | awk '{print $1}'))"

if [[ "$STORAGE_DRIVER" == "local" ]]; then
  CAIRN_CID="$(docker compose "${COMPOSE_ARGS[@]}" ps -q cairn || true)"
  UPLOADS_VOLUME=""
  if [[ -n "$CAIRN_CID" ]]; then
    UPLOADS_VOLUME="$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/app/uploads"}}{{.Name}}{{end}}{{end}}' "$CAIRN_CID" 2>/dev/null || true)"
  fi
  if [[ -z "$UPLOADS_VOLUME" ]]; then
    UPLOADS_VOLUME="${COMPOSE_PROJECT}_uploads"
  fi

  if docker volume inspect "$UPLOADS_VOLUME" >/dev/null 2>&1; then
    log "Backing up local uploads volume (${UPLOADS_VOLUME})..."
    # Stream tar.gz over stdout so the host shell creates "$UPLOADS_TMP" under
    # host umask 077 owned by the invoking user (works for both root and non-root
    # docker-group operators without bind-mounting $BACKUP_DIR into a root container).
    docker run --rm \
      -v "${UPLOADS_VOLUME}:/src:ro" \
      alpine:3.21 \
      tar -cz -C /src . > "$UPLOADS_TMP"
    chmod 600 "$UPLOADS_TMP"
    tar -tzf "$UPLOADS_TMP" >/dev/null || die "Uploads archive failed tar integrity check: ${UPLOADS_FILE}"
    HAS_UPLOADS_BACKUP="true"
    log "Verified uploads staging archive ($(du -h "$UPLOADS_TMP" | awk '{print $1}'))"
  else
    log "WARNING: Uploads volume '${UPLOADS_VOLUME}' not found; skipping uploads archive."
  fi
else
  log "STORAGE_DRIVER=${STORAGE_DRIVER} (cloud object storage); skipping local uploads volume backup."
fi

# Only promote verified archives after ALL required backup stages succeed so
# a failure never leaves partial/DB-only artifacts in $BACKUP_DIR.
mv "$DB_TMP" "$DB_FILE"
CREATED_FILES+=("$DB_FILE")
log "Committed PostgreSQL backup: ${DB_FILE} ($(du -h "$DB_FILE" | awk '{print $1}'))"

if [[ "$HAS_UPLOADS_BACKUP" == "true" ]]; then
  mv "$UPLOADS_TMP" "$UPLOADS_FILE"
  CREATED_FILES+=("$UPLOADS_FILE")
  log "Committed uploads backup: ${UPLOADS_FILE} ($(du -h "$UPLOADS_FILE" | awk '{print $1}'))"
fi

log "Writing SHA-256 checksums to ${CHECKSUM_FILE}..."
(
  cd "$BACKUP_DIR"
  BASENAMES=()
  for f in "${CREATED_FILES[@]}"; do
    BASENAMES+=("$(basename "$f")")
  done
  sha256sum "${BASENAMES[@]}" > "$(basename "$CHECKSUM_TMP")"
)
chmod 600 "$CHECKSUM_TMP"
mv "$CHECKSUM_TMP" "$CHECKSUM_FILE"

log "Pruning backups older than ${RETENTION_DAYS} days in ${BACKUP_DIR}..."
find "$BACKUP_DIR" -maxdepth 1 -type f \
  \( -name 'db-*.sql.gz' -o -name 'uploads-*.tar.gz' -o -name 'checksums-*.sha256' \) \
  -mtime "+${RETENTION_DAYS}" -delete

if [[ -n "$OFFSITE_CMD" ]]; then
  log "Running custom offsite sync command..."
  bash -c "$OFFSITE_CMD"
elif [[ -n "${RCLONE_REMOTE:-}" ]]; then
  command -v rclone >/dev/null 2>&1 || die "RCLONE_REMOTE is set but rclone is not installed"
  log "Syncing backups to ${RCLONE_REMOTE} via rclone..."
  rclone copy "$BACKUP_DIR" "$RCLONE_REMOTE"
fi

log "Backup complete (${TS})."
