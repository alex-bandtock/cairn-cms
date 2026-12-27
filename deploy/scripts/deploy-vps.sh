#!/usr/bin/env bash
set -euo pipefail

ORIG_ARGS=("$@")

DOMAIN=""
DOMAIN_EXPLICIT="false"
ACME_EMAIL=""
EMAIL_EXPLICIT="false"
MODE="single-tenant"
MODE_EXPLICIT="false"
INSTALL_DIR="/opt/cairn"
BACKUP_DIR="/var/backups/cairn"
RETENTION_DAYS="14"
REPO_URL="https://github.com/alex-bandtock/cairn-cms.git"
BRANCH="main"
SPACE_SLUG="forth-community-pantry"
SPACE_SLUG_EXPLICIT="false"
SPACE_NAME="Forth Community Pantry"
SPACE_NAME_EXPLICIT="false"
NON_INTERACTIVE="false"
SKIP_FIREWALL="false"
ROTATE_SECRETS="false"

usage() {
  cat <<'EOF'
Cairn CMS — Ubuntu / Debian VPS Bootstrap & Deploy Script

Installs Docker Engine + Compose (if missing), clones/updates Cairn CMS,
generates strong URL-safe secrets (chmod 600), configures UFW firewall rules,
starts PostgreSQL 16 + Cairn CMS + Caddy (automatic HTTPS), waits for /readyz,
and installs a daily 03:00 UTC verified backup cron job.

Usage:
  sudo deploy-vps.sh [options]

Options:
  --domain <FQDN>              Public domain for Caddy HTTPS (e.g. cms.mycharity.org.uk)
  --email <EMAIL>              Optional contact email for ACME / ops notes
  --mode <MODE>                Tenancy mode: single-tenant (default) | multi-tenant
  --install-dir <DIR>          Installation directory (default: /opt/cairn)
  --backup-dir <DIR>           Backup directory (default: /var/backups/cairn)
  --retention-days <N>         Backup retention in days (default: 14)
  --repo-url <URL>             Git repository URL (default: https://github.com/alex-bandtock/cairn-cms.git)
  --branch <BRANCH>            Git branch to deploy (default: main)
  --space-slug <SLUG>          Default space slug for single-tenant mode (default: forth-community-pantry)
  --space-name <NAME>          Default space display name (default: "Forth Community Pantry")
  --non-interactive            Fail instead of prompting for missing values (requires --domain)
  --skip-firewall              Skip UFW firewall configuration
  --rotate-secrets             Regenerate SESSION_SECRET and CRON_SECRET (keeps POSTGRES_PASSWORD if DB exists)
  -h, --help                   Show this help message and exit

Examples:
  # Interactive single-tenant charity install
  sudo ./deploy/scripts/deploy-vps.sh

  # Non-interactive single-tenant install
  sudo ./deploy/scripts/deploy-vps.sh \
    --domain cms.forthpantry.org.uk \
    --space-slug forth-community-pantry \
    --space-name "Forth Community Pantry" \
    --non-interactive
EOF
}

die() {
  printf '[cairn:vps] ERROR: %s\n' "$*" >&2
  exit 1
}

log() {
  printf '[cairn:vps] %s\n' "$*"
}

require_value() {
  local flag="$1"
  local remaining="$2"
  if [[ "$remaining" -lt 2 ]]; then
    die "Missing value for ${flag}"
  fi
}

normalize_domain() {
  local d="$1"
  # Trim leading and trailing whitespace.
  d="${d#"${d%%[![:space:]]*}"}"
  d="${d%"${d##*[![:space:]]}"}"
  # Strip any accidental URL scheme or trailing slash(es).
  d="${d#https://}"
  d="${d#http://}"
  while [[ "$d" == */ ]]; do
    d="${d%/}"
  done
  printf '%s' "$d"
}

quote_env_value() {
  local v="$1"
  v="${v//\\/\\\\}"
  v="${v//\"/\\\"}"
  v="${v//\$/\$\$}"
  printf '"%s"' "$v"
}

validate_domain() {
  local d="$1"
  if [[ -z "$d" ]]; then
    die "Invalid --domain: domain cannot be empty."
  fi
  if [[ "$d" =~ [[:cntrl:]] ]]; then
    die "Invalid --domain: must not contain control characters or newlines."
  fi
  if ! [[ "$d" =~ ^[A-Za-z0-9.-]+(:[0-9]+)?$ ]]; then
    die "Invalid --domain '${d}'. Use a valid hostname or FQDN (optional :port)."
  fi
}

validate_safe_path() {
  local flag="$1"
  local val="$2"
  if [[ -z "$val" || "$val" != /* ]]; then
    die "${flag} must be an absolute path (got: ${val})"
  fi
  if [[ "$val" =~ [[:cntrl:]] ]]; then
    die "${flag} must not contain control characters or newlines."
  fi
  case "$val" in
    *\"*|*\$*|*\`*|*\\*|*%*)
      die "${flag} must not contain double quotes, dollar signs, backticks, backslashes, or percent signs."
      ;;
  esac
}

read_env_var() {
  local key="$1"
  local file="$2"
  local line=""
  local val=""

  if [[ ! -f "$file" ]]; then
    return 0
  fi
  line="$(grep -E "^[[:space:]]*${key}=" "$file" | tail -n 1 || true)"
  if [[ -z "$line" ]]; then
    return 0
  fi
  val="${line#*=}"
  # Strip trailing CR first if file has CRLF endings.
  val="${val%$'\r'}"
  val="${val#\"}"
  val="${val%\"}"
  val="${val#\'}"
  val="${val%\'}"
  printf '%s' "$val"
}

# Atomically update or append KEY=VALUE in a dotenv file without disturbing
# comments or other custom operator settings. Safe for &, /, \, and spaces.
upsert_env_var() {
  local file="$1"
  local key="$2"
  local formatted_value="$3"
  local tmp_file=""
  local found="false"
  local line=""
  local pattern="^[[:space:]]*${key}="

  tmp_file="$(mktemp "${file}.tmp.XXXXXX")"
  chmod 600 "$tmp_file"

  if [[ -f "$file" ]]; then
    while IFS= read -r line || [[ -n "$line" ]]; do
      line="${line%$'\r'}"
      if [[ "$line" =~ $pattern ]]; then
        if [[ "$found" == "false" ]]; then
          printf '%s=%s\n' "$key" "$formatted_value" >> "$tmp_file"
          found="true"
        fi
      else
        printf '%s\n' "$line" >> "$tmp_file"
      fi
    done < "$file"
  fi

  if [[ "$found" == "false" ]]; then
    printf '%s=%s\n' "$key" "$formatted_value" >> "$tmp_file"
  fi

  mv "$tmp_file" "$file"
  chmod 600 "$file"
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --domain)
      require_value "$1" "$#"
      DOMAIN="$2"
      DOMAIN_EXPLICIT="true"
      shift 2
      ;;
    --email)
      require_value "$1" "$#"
      ACME_EMAIL="$2"
      EMAIL_EXPLICIT="true"
      shift 2
      ;;
    --mode)
      require_value "$1" "$#"
      MODE="$2"
      MODE_EXPLICIT="true"
      shift 2
      ;;
    --install-dir)
      require_value "$1" "$#"
      INSTALL_DIR="$2"
      shift 2
      ;;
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
    --repo-url)
      require_value "$1" "$#"
      REPO_URL="$2"
      shift 2
      ;;
    --branch)
      require_value "$1" "$#"
      BRANCH="$2"
      shift 2
      ;;
    --space-slug)
      require_value "$1" "$#"
      SPACE_SLUG="$2"
      SPACE_SLUG_EXPLICIT="true"
      shift 2
      ;;
    --space-name)
      require_value "$1" "$#"
      SPACE_NAME="$2"
      SPACE_NAME_EXPLICIT="true"
      shift 2
      ;;
    --non-interactive)
      NON_INTERACTIVE="true"
      shift
      ;;
    --skip-firewall)
      SKIP_FIREWALL="true"
      shift
      ;;
    --rotate-secrets)
      ROTATE_SECRETS="true"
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

case "$MODE" in
  single-tenant|multi-tenant) ;;
  *) die "Invalid --mode '${MODE}'. Must be 'single-tenant' or 'multi-tenant'." ;;
esac

if ! [[ "$RETENTION_DAYS" =~ ^[0-9]+$ ]] || [[ "$RETENTION_DAYS" -lt 1 ]]; then
  die "--retention-days must be a positive integer (got: ${RETENTION_DAYS})"
fi

if ! [[ "$SPACE_SLUG" =~ ^[a-z0-9]+(-[a-z0-9]+)*$ ]]; then
  die "Invalid --space-slug '${SPACE_SLUG}'. Use lowercase letters, numbers, and hyphens only."
fi

if [[ -z "${SPACE_NAME//[[:space:]]/}" ]]; then
  die "--space-name cannot be empty."
fi

if [[ "$SPACE_NAME" =~ [[:cntrl:]] ]]; then
  die "--space-name must not contain control characters or newlines."
fi

if [[ -n "$ACME_EMAIL" && "$ACME_EMAIL" =~ [[:cntrl:][:space:]] ]]; then
  die "--email must not contain whitespace, control characters, or newlines."
fi

validate_safe_path "--install-dir" "$INSTALL_DIR"
validate_safe_path "--backup-dir" "$BACKUP_DIR"

if [[ "$DOMAIN_EXPLICIT" == "true" ]]; then
  if [[ "$DOMAIN" =~ [[:cntrl:]] ]]; then
    die "Invalid --domain: must not contain control characters or newlines."
  fi
  DOMAIN="$(normalize_domain "$DOMAIN")"
  validate_domain "$DOMAIN"
fi

if [[ "$NON_INTERACTIVE" == "true" && -z "$DOMAIN" ]]; then
  die "--domain is required when running with --non-interactive"
fi

if [[ "${EUID}" -ne 0 ]]; then
  if [[ "${#ORIG_ARGS[@]}" -gt 0 ]]; then
    die "This script must be run as root (try: sudo $0 ${ORIG_ARGS[*]})"
  else
    die "This script must be run as root (try: sudo $0)"
  fi
fi

OS_ID="unknown"
OS_CODENAME=""
if [[ -r /etc/os-release ]]; then
  # shellcheck disable=SC1091
  . /etc/os-release
  OS_ID="${ID:-unknown}"
  OS_CODENAME="${VERSION_CODENAME:-}"
fi

if [[ "$OS_ID" != "ubuntu" && "$OS_ID" != "debian" ]]; then
  log "WARNING: Detected OS '${OS_ID}'. This script is tested on Ubuntu and Debian; continuing best-effort."
fi

if [[ -z "$DOMAIN" ]]; then
  printf 'Enter the public domain for Cairn CMS (e.g. cms.mycharity.org.uk): '
  read -r DOMAIN
  DOMAIN="$(normalize_domain "$DOMAIN")"
  validate_domain "$DOMAIN"
  DOMAIN_EXPLICIT="true"
fi

if [[ -z "$ACME_EMAIL" && "$NON_INTERACTIVE" != "true" ]]; then
  printf 'Enter an optional contact email (press Enter to skip): '
  read -r ACME_EMAIL
  if [[ -n "$ACME_EMAIL" ]]; then
    if [[ "$ACME_EMAIL" =~ [[:cntrl:][:space:]] ]]; then
      die "--email must not contain whitespace, control characters, or newlines."
    fi
    EMAIL_EXPLICIT="true"
  fi
fi

install_docker_if_missing() {
  if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
    log "Docker and Docker Compose plugin are already installed."
    return 0
  fi

  if [[ "$OS_ID" != "ubuntu" && "$OS_ID" != "debian" ]]; then
    die "Docker is not installed and automatic installation is only supported on Ubuntu/Debian."
  fi

  log "Installing Docker Engine and Docker Compose plugin via official apt repository..."
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq ca-certificates curl gnupg git openssl

  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL "https://download.docker.com/linux/${OS_ID}/gpg" -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc

  local arch
  arch="$(dpkg --print-architecture)"
  printf 'deb [arch=%s signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/%s %s stable\n' \
    "$arch" "$OS_ID" "$OS_CODENAME" > /etc/apt/sources.list.d/docker.list

  apt-get update -qq
  apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  systemctl enable --now docker
}

install_prereqs() {
  if command -v git >/dev/null 2>&1 && command -v openssl >/dev/null 2>&1; then
    return 0
  fi
  if command -v apt-get >/dev/null 2>&1; then
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq
    apt-get install -y -qq git openssl ca-certificates
  else
    die "git and openssl are required."
  fi
}

configure_firewall() {
  if [[ "$SKIP_FIREWALL" == "true" ]]; then
    log "Skipping firewall configuration (--skip-firewall)."
    return 0
  fi
  if ! command -v ufw >/dev/null 2>&1; then
    log "ufw not installed; ensure ports 80/tcp, 443/tcp, and 443/udp are open in your VPS firewall."
    return 0
  fi

  log "Allowing SSH (22/tcp) and HTTPS/HTTP (80/tcp, 443/tcp, 443/udp) in UFW..."
  ufw allow 22/tcp >/dev/null
  ufw allow 80/tcp >/dev/null
  ufw allow 443/tcp >/dev/null
  ufw allow 443/udp >/dev/null

  local ufw_status
  ufw_status="$(ufw status)"
  if grep -q "Status: active" <<< "$ufw_status"; then
    log "UFW is active and rules have been updated."
  else
    log "UFW rules added. UFW is currently inactive; enable it manually with 'sudo ufw enable' once SSH access is confirmed."
  fi
}

install_prereqs
install_docker_if_missing
configure_firewall

if [[ -d "${INSTALL_DIR}/.git" ]]; then
  log "Updating existing Cairn CMS checkout in ${INSTALL_DIR} (branch: ${BRANCH})..."
  git -C "$INSTALL_DIR" fetch --prune origin
  git -C "$INSTALL_DIR" checkout "$BRANCH"
  git -C "$INSTALL_DIR" pull --ff-only origin "$BRANCH"
else
  log "Cloning Cairn CMS into ${INSTALL_DIR} (branch: ${BRANCH})..."
  mkdir -p "$(dirname "$INSTALL_DIR")"
  git clone --branch "$BRANCH" --single-branch "$REPO_URL" "$INSTALL_DIR"
fi

DOCKER_DIR="${INSTALL_DIR}/deploy/docker"
COMPOSE_FILE="${DOCKER_DIR}/docker-compose.yml"
ENV_FILE="${DOCKER_DIR}/.env"
BACKUP_SCRIPT="${DOCKER_DIR}/backup.sh"

chmod +x "$BACKUP_SCRIPT"

CAIRN_SCHEME="https"
if [[ "$DOMAIN" == "localhost" || "$DOMAIN" == "127.0.0.1" ]]; then
  CAIRN_SCHEME="http"
fi

if [[ ! -f "$ENV_FILE" ]]; then
  POSTGRES_PASSWORD="$(openssl rand -hex 24)"
  SESSION_SECRET="$(openssl rand -hex 32)"
  CRON_SECRET="$(openssl rand -hex 32)"

  log "Writing production environment file (${ENV_FILE}, chmod 600)..."
  (
    umask 077
    cat > "$ENV_FILE" <<EOF
# Generated by deploy-vps.sh on $(date -u +%Y-%m-%dT%H:%M:%SZ)
CAIRN_DOMAIN=${DOMAIN}
CAIRN_SCHEME=${CAIRN_SCHEME}
ACME_EMAIL=$(quote_env_value "$ACME_EMAIL")
CAIRN_MODE=${MODE}

POSTGRES_USER=cairn
POSTGRES_PASSWORD=${POSTGRES_PASSWORD}
POSTGRES_DB=cairn

SESSION_SECRET=${SESSION_SECRET}
CRON_SECRET=${CRON_SECRET}

STORAGE_DRIVER=local
AUTO_MIGRATE=true
INTERNAL_SCHEDULER_ENABLED=true
SCHEDULER_INTERVAL_MS=60000

DEFAULT_SPACE_SLUG=${SPACE_SLUG}
DEFAULT_SPACE_NAME=$(quote_env_value "$SPACE_NAME")

# Optional: configure Resend or SMTP for Magic Link sign-in
EMAIL_DRIVER=console
EMAIL_FROM="Cairn CMS <noreply@${DOMAIN}>"
EOF
  )
  chmod 600 "$ENV_FILE"
else
  log "Existing environment file found (${ENV_FILE}); preserving custom settings and updating only requested values..."

  EXISTING_PG_PASS="$(read_env_var "POSTGRES_PASSWORD" "$ENV_FILE")"
  EXISTING_SESSION_SECRET="$(read_env_var "SESSION_SECRET" "$ENV_FILE")"
  EXISTING_CRON_SECRET="$(read_env_var "CRON_SECRET" "$ENV_FILE")"

  # Never rotate POSTGRES_PASSWORD on an already-initialized database.
  if [[ -z "$EXISTING_PG_PASS" ]]; then
    upsert_env_var "$ENV_FILE" "POSTGRES_PASSWORD" "$(openssl rand -hex 24)"
  fi

  if [[ -z "$EXISTING_SESSION_SECRET" || "$ROTATE_SECRETS" == "true" ]]; then
    upsert_env_var "$ENV_FILE" "SESSION_SECRET" "$(openssl rand -hex 32)"
  fi

  if [[ -z "$EXISTING_CRON_SECRET" || "$ROTATE_SECRETS" == "true" ]]; then
    upsert_env_var "$ENV_FILE" "CRON_SECRET" "$(openssl rand -hex 32)"
  fi

  if [[ "$DOMAIN_EXPLICIT" == "true" ]]; then
    upsert_env_var "$ENV_FILE" "CAIRN_DOMAIN" "$DOMAIN"
    upsert_env_var "$ENV_FILE" "CAIRN_SCHEME" "$CAIRN_SCHEME"
  fi

  if [[ "$EMAIL_EXPLICIT" == "true" ]]; then
    upsert_env_var "$ENV_FILE" "ACME_EMAIL" "$(quote_env_value "$ACME_EMAIL")"
  fi

  if [[ "$MODE_EXPLICIT" == "true" ]]; then
    upsert_env_var "$ENV_FILE" "CAIRN_MODE" "$MODE"
  fi

  if [[ "$SPACE_SLUG_EXPLICIT" == "true" ]]; then
    upsert_env_var "$ENV_FILE" "DEFAULT_SPACE_SLUG" "$SPACE_SLUG"
  fi

  if [[ "$SPACE_NAME_EXPLICIT" == "true" ]]; then
    upsert_env_var "$ENV_FILE" "DEFAULT_SPACE_NAME" "$(quote_env_value "$SPACE_NAME")"
  fi

  chmod 600 "$ENV_FILE"

  # Refresh display variables from the preserved environment file.
  EFFECTIVE_DOMAIN="$(read_env_var "CAIRN_DOMAIN" "$ENV_FILE")"
  EFFECTIVE_SCHEME="$(read_env_var "CAIRN_SCHEME" "$ENV_FILE")"
  EFFECTIVE_MODE="$(read_env_var "CAIRN_MODE" "$ENV_FILE")"
  [[ -n "$EFFECTIVE_DOMAIN" ]] && DOMAIN="$EFFECTIVE_DOMAIN"
  [[ -n "$EFFECTIVE_SCHEME" ]] && CAIRN_SCHEME="$EFFECTIVE_SCHEME"
  [[ -n "$EFFECTIVE_MODE" ]] && MODE="$EFFECTIVE_MODE"
fi

log "Building and starting Cairn CMS stack (PostgreSQL 16 + Cairn + Caddy)..."
docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" up -d --build

log "Waiting for Cairn CMS /readyz health check (timeout 90s)..."
READY="false"
for _ in $(seq 1 30); do
  if docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" exec -T cairn \
    node -e "fetch('http://127.0.0.1:3000/readyz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))" \
    >/dev/null 2>&1; then
    READY="true"
    break
  fi
  sleep 3
done

if [[ "$READY" != "true" ]]; then
  docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" logs --tail=40 cairn >&2 || true
  die "Cairn CMS did not become ready within 90 seconds. Check logs above."
fi

log "Installing daily backup cron job at /etc/cron.d/cairn-backup (03:00 UTC)..."
mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
cat > /etc/cron.d/cairn-backup <<EOF
# Daily verified PostgreSQL + local uploads backup for Cairn CMS
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
0 3 * * * root "${BACKUP_SCRIPT}" --backup-dir "${BACKUP_DIR}" --retention-days "${RETENTION_DAYS}" --compose-file "${COMPOSE_FILE}" --env-file "${ENV_FILE}" >> /var/log/cairn-backup.log 2>&1
EOF
chmod 644 /etc/cron.d/cairn-backup

cat <<EOF

========================================================================
 Cairn CMS is up and ready!
========================================================================
 Admin Studio Setup : ${CAIRN_SCHEME}://${DOMAIN}/setup
 Mode               : ${MODE}
 Install Directory  : ${INSTALL_DIR}
 Environment File   : ${ENV_FILE} (chmod 600)
 Daily Backups      : ${BACKUP_DIR} (03:00 UTC, ${RETENTION_DAYS}-day retention)

 Useful commands:
   View logs   : docker compose -f ${COMPOSE_FILE} --env-file ${ENV_FILE} logs -f cairn
   Run backup  : ${BACKUP_SCRIPT} --backup-dir "${BACKUP_DIR}" --retention-days "${RETENTION_DAYS}"
   Update app  : sudo $0 --domain "${DOMAIN}" --mode "${MODE}" --non-interactive
========================================================================
EOF
