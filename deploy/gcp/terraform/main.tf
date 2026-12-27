locals {
  use_cloud_sql = trimspace(var.external_database_url) == ""

  base_apis = [
    "run.googleapis.com",
    "artifactregistry.googleapis.com",
    "cloudbuild.googleapis.com",
    "secretmanager.googleapis.com",
    "cloudscheduler.googleapis.com",
    "storage.googleapis.com",
    "iam.googleapis.com",
  ]

  enabled_apis = local.use_cloud_sql ? concat(local.base_apis, ["sqladmin.googleapis.com"]) : local.base_apis

  database_url = local.use_cloud_sql ? (
    "postgresql://cairn:${random_password.db_password[0].result}@localhost/cairn?host=/cloudsql/${google_sql_database_instance.postgres[0].connection_name}"
  ) : trimspace(var.external_database_url)
}

resource "google_project_service" "apis" {
  for_each           = toset(local.enabled_apis)
  project            = var.project_id
  service            = each.value
  disable_on_destroy = false
}

resource "google_service_account" "cairn_run" {
  project      = var.project_id
  account_id   = "${var.service_name}-sa"
  display_name = "Cairn CMS Cloud Run (${var.service_name})"

  depends_on = [google_project_service.apis]
}

resource "google_artifact_registry_repository" "cairn" {
  project       = var.project_id
  location      = var.region
  repository_id = var.service_name
  description   = "Cairn CMS container images"
  format        = "DOCKER"

  cleanup_policies {
    id     = "keep-recent"
    action = "KEEP"

    most_recent_versions {
      keep_count = 5
    }
  }

  depends_on = [google_project_service.apis]
}

resource "google_storage_bucket" "media" {
  project                     = var.project_id
  name                        = "${var.project_id}-${var.service_name}-media"
  location                    = var.region
  storage_class               = "STANDARD"
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  force_destroy               = var.force_destroy_media_bucket

  versioning {
    enabled = true
  }

  lifecycle_rule {
    condition {
      age        = 30
      with_state = "ARCHIVED"
    }
    action {
      type = "Delete"
    }
  }

  depends_on = [google_project_service.apis]
}

resource "google_storage_bucket_iam_member" "media_object_admin" {
  bucket = google_storage_bucket.media.name
  role   = "roles/storage.objectAdmin"
  member = "serviceAccount:${google_service_account.cairn_run.email}"
}

# ---------------------------------------------------------------------------
# Conditional Managed Cloud SQL PostgreSQL 16 (skipped if external_database_url is set)
# ---------------------------------------------------------------------------

resource "random_password" "db_password" {
  count   = local.use_cloud_sql ? 1 : 0
  length  = 32
  special = false
}

resource "google_sql_database_instance" "postgres" {
  count               = local.use_cloud_sql ? 1 : 0
  project             = var.project_id
  name                = "${var.service_name}-pg"
  database_version    = "POSTGRES_16"
  region              = var.region
  deletion_protection = var.deletion_protection

  settings {
    tier                  = var.db_tier
    edition               = "ENTERPRISE"
    availability_type     = "ZONAL"
    disk_type             = "PD_SSD"
    disk_size             = 10
    disk_autoresize       = true
    disk_autoresize_limit = 50

    database_flags {
      name  = "max_connections"
      value = "60"
    }

    backup_configuration {
      enabled                        = true
      start_time                     = "03:00"
      point_in_time_recovery_enabled = false

      backup_retention_settings {
        retained_backups = 14
        retention_unit   = "COUNT"
      }
    }

    ip_configuration {
      ipv4_enabled = true
      ssl_mode     = "ENCRYPTED_ONLY"
    }
  }

  depends_on = [google_project_service.apis]
}

resource "google_sql_database" "cairn" {
  count    = local.use_cloud_sql ? 1 : 0
  project  = var.project_id
  name     = "cairn"
  instance = google_sql_database_instance.postgres[0].name
}

resource "google_sql_user" "cairn" {
  count    = local.use_cloud_sql ? 1 : 0
  project  = var.project_id
  name     = "cairn"
  instance = google_sql_database_instance.postgres[0].name
  password = random_password.db_password[0].result
}

resource "google_project_iam_member" "cloudsql_client" {
  count   = local.use_cloud_sql ? 1 : 0
  project = var.project_id
  role    = "roles/cloudsql.client"
  member  = "serviceAccount:${google_service_account.cairn_run.email}"
}

# ---------------------------------------------------------------------------
# Secret Manager (user-managed UK GDPR replication in var.region)
# ---------------------------------------------------------------------------

resource "random_password" "session_secret" {
  length  = 48
  special = false
}

resource "random_password" "cron_secret" {
  length  = 48
  special = false
}

resource "google_secret_manager_secret" "database_url" {
  project   = var.project_id
  secret_id = "${var.service_name}-database-url"

  replication {
    user_managed {
      replicas {
        location = var.region
      }
    }
  }

  depends_on = [google_project_service.apis]
}

resource "google_secret_manager_secret_version" "database_url" {
  secret      = google_secret_manager_secret.database_url.id
  secret_data = local.database_url

  depends_on = [
    google_sql_database.cairn,
    google_sql_user.cairn,
  ]
}

resource "google_secret_manager_secret_iam_member" "database_url" {
  project   = var.project_id
  secret_id = google_secret_manager_secret.database_url.secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.cairn_run.email}"
}

resource "google_secret_manager_secret" "session_secret" {
  project   = var.project_id
  secret_id = "${var.service_name}-session-secret"

  replication {
    user_managed {
      replicas {
        location = var.region
      }
    }
  }

  depends_on = [google_project_service.apis]
}

resource "google_secret_manager_secret_version" "session_secret" {
  secret      = google_secret_manager_secret.session_secret.id
  secret_data = random_password.session_secret.result
}

resource "google_secret_manager_secret_iam_member" "session_secret" {
  project   = var.project_id
  secret_id = google_secret_manager_secret.session_secret.secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.cairn_run.email}"
}

resource "google_secret_manager_secret" "cron_secret" {
  project   = var.project_id
  secret_id = "${var.service_name}-cron-secret"

  replication {
    user_managed {
      replicas {
        location = var.region
      }
    }
  }

  depends_on = [google_project_service.apis]
}

resource "google_secret_manager_secret_version" "cron_secret" {
  secret      = google_secret_manager_secret.cron_secret.id
  secret_data = random_password.cron_secret.result
}

resource "google_secret_manager_secret_iam_member" "cron_secret" {
  project   = var.project_id
  secret_id = google_secret_manager_secret.cron_secret.secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.cairn_run.email}"
}

# ---------------------------------------------------------------------------
# Cloud Run v2 Service
# ---------------------------------------------------------------------------

resource "google_cloud_run_v2_service" "cairn" {
  project             = var.project_id
  name                = var.service_name
  location            = var.region
  ingress             = "INGRESS_TRAFFIC_ALL"
  deletion_protection = var.deletion_protection

  template {
    service_account                  = google_service_account.cairn_run.email
    max_instance_request_concurrency = 80
    timeout                          = "60s"

    scaling {
      min_instance_count = var.min_instances
      max_instance_count = var.max_instances
    }

    dynamic "volumes" {
      for_each = local.use_cloud_sql ? [1] : []
      content {
        name = "cloudsql"
        cloud_sql_instance {
          instances = [google_sql_database_instance.postgres[0].connection_name]
        }
      }
    }

    containers {
      image = var.image

      ports {
        container_port = 8080
      }

      resources {
        limits = {
          cpu    = var.cloud_run_cpu
          memory = var.cloud_run_memory
        }
        cpu_idle          = true
        startup_cpu_boost = true
      }

      # Note: PORT is reserved and injected automatically by Cloud Run from container_port = 8080.
      env {
        name  = "NODE_ENV"
        value = "production"
      }

      env {
        name  = "CAIRN_MODE"
        value = var.cairn_mode
      }

      env {
        name  = "STORAGE_DRIVER"
        value = "gcs"
      }

      env {
        name  = "GCS_BUCKET"
        value = google_storage_bucket.media.name
      }

      env {
        name  = "INTERNAL_SCHEDULER_ENABLED"
        value = "false"
      }

      env {
        name  = "AUTO_MIGRATE"
        value = "true"
      }

      env {
        name  = "WEBHOOK_ALLOW_PRIVATE_URLS"
        value = "false"
      }

      env {
        name  = "TRUST_PROXY_HOPS"
        value = "1"
      }

      env {
        name  = "DEFAULT_SPACE_SLUG"
        value = var.default_space_slug
      }

      env {
        name  = "DEFAULT_SPACE_NAME"
        value = var.default_space_name
      }

      # Only set APP_URL when explicitly configured (never pass empty string).
      dynamic "env" {
        for_each = trimspace(var.app_url) != "" ? [trimspace(var.app_url)] : []
        content {
          name  = "APP_URL"
          value = env.value
        }
      }

      env {
        name = "DATABASE_URL"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.database_url.secret_id
            version = "latest"
          }
        }
      }

      env {
        name = "SESSION_SECRET"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.session_secret.secret_id
            version = "latest"
          }
        }
      }

      env {
        name = "CRON_SECRET"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.cron_secret.secret_id
            version = "latest"
          }
        }
      }

      dynamic "volume_mounts" {
        for_each = local.use_cloud_sql ? [1] : []
        content {
          name       = "cloudsql"
          mount_path = "/cloudsql"
        }
      }

      startup_probe {
        initial_delay_seconds = 2
        timeout_seconds       = 5
        period_seconds        = 5
        failure_threshold     = 12

        http_get {
          path = "/healthz"
          port = 8080
        }
      }

      liveness_probe {
        timeout_seconds   = 5
        period_seconds    = 30
        failure_threshold = 3

        http_get {
          path = "/healthz"
          port = 8080
        }
      }
    }
  }

  depends_on = [
    google_project_service.apis,
    google_storage_bucket_iam_member.media_object_admin,
    google_project_iam_member.cloudsql_client,
    google_secret_manager_secret_version.database_url,
    google_secret_manager_secret_version.session_secret,
    google_secret_manager_secret_version.cron_secret,
    google_secret_manager_secret_iam_member.database_url,
    google_secret_manager_secret_iam_member.session_secret,
    google_secret_manager_secret_iam_member.cron_secret,
  ]
}

resource "google_cloud_run_v2_service_iam_member" "public" {
  project  = var.project_id
  location = google_cloud_run_v2_service.cairn.location
  name     = google_cloud_run_v2_service.cairn.name
  role     = "roles/run.invoker"
  member   = "allUsers"
}

# ---------------------------------------------------------------------------
# Cloud Scheduler — Scheduled Publish / Unpublish (Bearer CRON_SECRET, no OIDC)
# ---------------------------------------------------------------------------

resource "google_cloud_scheduler_job" "publish_scheduled" {
  project          = var.project_id
  name             = "${var.service_name}-publish-scheduled"
  description      = "Triggers Cairn CMS scheduled entry publish/unpublish processing."
  region           = var.region
  schedule         = var.scheduler_schedule
  time_zone        = var.scheduler_time_zone
  attempt_deadline = "60s"

  retry_config {
    retry_count = 2
  }

  http_target {
    http_method = "POST"
    uri         = "${google_cloud_run_v2_service.cairn.uri}/api/internal/cron/publish-scheduled"

    headers = {
      "Authorization" = "Bearer ${random_password.cron_secret.result}"
      "Content-Type"  = "application/json"
    }
  }

  depends_on = [
    google_project_service.apis,
    google_cloud_run_v2_service_iam_member.public,
  ]
}
