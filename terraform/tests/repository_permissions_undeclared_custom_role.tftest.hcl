# A custom repository role missing from local.custom_repository_roles fails plan.

mock_provider "github" {}

run "rejects_undeclared_custom_role" {
  command = plan

  expect_failures = [
    github_repository_collaborator.this,
    github_team_repository.this,
  ]
}
