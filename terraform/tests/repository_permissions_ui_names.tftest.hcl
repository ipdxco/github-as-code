# GitHub UI role names (read, write) are not API permissions, so plan fails.

mock_provider "github" {}

run "rejects_ui_role_names" {
  command = plan

  expect_failures = [
    github_repository_collaborator.this,
    github_team_repository.this,
  ]
}
