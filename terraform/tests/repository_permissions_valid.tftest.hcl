# Built-in permissions in the YAML, plus grants on an archived repository that
# come from Terraform state (which has team_id but no team name), plan cleanly.

mock_provider "github" {}

run "accepts_builtin_permissions" {
  command = plan

  assert {
    condition     = length(github_repository_collaborator.this) == 7
    error_message = "Expected 6 collaborators from the YAML and 1 from the archived repository's state."
  }

  assert {
    condition     = length(github_team_repository.this) == 7
    error_message = "Expected 6 team grants from the YAML and 1 from the archived repository's state."
  }
}
