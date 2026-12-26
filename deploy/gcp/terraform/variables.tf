variable "project_id" {
  description = "Google Cloud project ID."
  type        = string
}

variable "region" {
  description = "Google Cloud region for all resources (defaults to europe-west2 London for UK GDPR residency)."
  type        = string
  default     = "europe-west2"
}

variable "service_name" {
  description = "Cloud Run service name and prefix for related GCP resources (3-27 lowercase alphanumeric/hyphen chars)."
  type        = string
  default     = "cairn-cms"

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{1,25}[a-z0-9]$", var.service_name))
    error_message = "service_name must be 3-27 lowercase letters, digits, or hyphens, starting with a letter and ending with a letter or digit."
  }
}

variable "cairn_mode" {
  description = "Cairn tenancy mode: single-tenant (default) or multi-tenant (hosted SaaS)."
  type        = string
  default     = "single-tenant"

  validation {
    condition     = contains(["single-tenant", "multi-tenant"], var.cairn_mode)
    error_message = "cairn_mode must be either 'single-tenant' or 'multi-tenant'."
  }
}

variable "image" {
  description = "Container image URI in Artifact Registry (e.g. europe-west2-docker.pkg.dev/<project>/cairn-cms/cairn-cms:latest)."
  type        = string
}

variable "app_url" {
  description = "Optional public base URL for Cairn (e.g. Cloud Run service_url or custom domain). Leave empty on first apply, then set to service_url or your custom domain."
  type        = string
  default     = ""

  validation {
    condition     = trimspace(var.app_url) == "" || can(regex("^https?://", trimspace(var.app_url)))
    error_message = "app_url must be empty or start with http:// or https://."
  }
}

variable "external_database_url" {
  description = "Optional external PostgreSQL 16 connection URL (e.g. Neon or Supabase with ?sslmode=require). When set, Cloud SQL is skipped completely."
  type        = string
  default     = ""
  sensitive   = true
}

variable "db_tier" {
  description = "Cloud SQL machine tier when managed Cloud SQL is enabled."
  type        = string
  default     = "db-f1-micro"
}

variable "cloud_run_memory" {
  description = "Memory limit for the Cloud Run container."
  type        = string
  default     = "512Mi"
}

variable "cloud_run_cpu" {
  description = "CPU limit for the Cloud Run container."
  type        = string
  default     = "1"
}

variable "min_instances" {
  description = "Minimum Cloud Run instances (0 enables scale-to-zero)."
  type        = number
  default     = 0

  validation {
    condition     = var.min_instances >= 0
    error_message = "min_instances must be >= 0."
  }
}

variable "max_instances" {
  description = "Maximum Cloud Run instances."
  type        = number
  default     = 5

  validation {
    condition     = var.max_instances >= 1
    error_message = "max_instances must be >= 1."
  }
}

variable "scheduler_schedule" {
  description = "Cron schedule for Cloud Scheduler calling POST /api/internal/cron/publish-scheduled."
  type        = string
  default     = "*/5 * * * *"
}

variable "scheduler_time_zone" {
  description = "IANA timezone for Cloud Scheduler."
  type        = string
  default     = "Europe/London"
}

variable "default_space_slug" {
  description = "Default space slug auto-bootstrapped in single-tenant mode."
  type        = string
  default     = "forth-community-pantry"
}

variable "default_space_name" {
  description = "Default space display name auto-bootstrapped in single-tenant mode."
  type        = string
  default     = "Forth Community Pantry"
}

variable "deletion_protection" {
  description = "Enable deletion protection on Cloud SQL and Cloud Run resources (recommended true for long-lived production)."
  type        = bool
  default     = false
}

variable "force_destroy_media_bucket" {
  description = "Allow Terraform to destroy the GCS media bucket even if it contains objects."
  type        = bool
  default     = false
}
