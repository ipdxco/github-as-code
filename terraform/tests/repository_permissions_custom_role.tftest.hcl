# A custom repository role listed in local.custom_repository_roles plans cleanly.

mock_provider "github" {}

run "accepts_declared_custom_role" {
  command = plan
}
