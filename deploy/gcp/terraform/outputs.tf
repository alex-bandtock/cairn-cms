output "service_url" {
  description = "Live HTTPS URL of the Cloud Run service. Set var.app_url to this value (or your custom domain) after the first apply."
  value       = google_cloud_run_v2_service.cairn.uri
}

output "setup_url" {
  description = "First-run Admin Studio setup wizard URL."
  value       = "${google_cloud_run_v2_service.cairn.uri}/setup"
}

output "media_bucket_name" {
  description = "Private GCS bucket name storing uploaded charity media."
  value       = google_storage_bucket.media.name
}

output "artifact_registry_repo" {
  description = "Artifact Registry Docker repository URI."
  value       = "${var.region}-docker.pkg.dev/${var.project_id}/${google_artifact_registry_repository.cairn.repository_id}"
}

output "cloud_sql_connection_name" {
  description = "Cloud SQL Unix socket connection name (null when external_database_url is used)."
  value       = local.use_cloud_sql ? google_sql_database_instance.postgres[0].connection_name : null
}

output "service_account_email" {
  description = "Least-privilege Cloud Run runtime service account email."
  value       = google_service_account.cairn_run.email
}

output "scheduler_job_name" {
  description = "Cloud Scheduler job triggering scheduled publish/unpublish."
  value       = google_cloud_scheduler_job.publish_scheduled.name
}
