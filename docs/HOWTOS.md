## How to...

### ...convert a member to an outside collaborator while retaining repository access?

The current Terraform provider deletes memberships without preserving repository access. Keeping a collaborator entry in YAML alone is not sufficient. Both Plan and Apply first reject membership removals that retain team membership or direct private repository access in the desired configuration. Once those checks pass, retained direct public repository grants produce a Plan warning; Apply blocks that change until manual conversion and Sync have completed. The workaround is not an alternative to resolving the private-access or team-membership errors.

1. Keep the proposed PR open and save its diff. Review which access should remain. Avoid concurrent Apply or Sync runs during conversion.
2. Run **Convert Member to Outside Collaborator (temporary)** from Actions with `organization` and paste the copyable list from the Plan warning into `usernames`. Comma- or whitespace-separated usernames are accepted and duplicates are removed. This runs in `write-allow-destroy`, which must have `ALLOW_DESTROY=true`, and uses the RW GitHub App installed in that organization with Members write permission.
3. The workflow checks that all listed users are active members before calling GitHub's conversion API for each user; pending invitations must be accepted first. GitHub removes team membership and preserves repository access where its policies permit. The workflow does not selectively revoke grants, change YAML or Terraform state, run Sync, or create a PR. If a conversion fails partway through, the summary lists successful conversions and the failed user; later users are not attempted. Check live membership before retrying, omit users already converted, and run Sync for successful conversions.
4. Run **Sync**, setting `workspaces` to the organization. Check that membership is gone and the intended repository grants remain in the synchronized state/config.
5. Update/rebase the original PR on the synced default branch. Keep or restore the desired repository-access removals, get a fresh Plan, review it, and merge. Conversion may preserve more access than the PR intends; that PR can still remove the extra grants.

If the PR was already merged and Apply failed, **save that merged PR diff and any other unapplied changes before running Sync**. Sync rewrites YAML from live GitHub and can discard intended changes that never reached GitHub. After conversion and Sync, restore those changes in a new PR and obtain a fresh Plan. Do not rerun the old Apply using its pre-conversion plan.

This workaround can be removed after [provider PR #3608](https://github.com/integrations/terraform-provider-github/pull/3608) is released and adopted here. Migration must persist `downgrade_on_destroy = true` and `downgrade_to = "outside_collaborator"` in membership state before destroying the resources; upgrading the provider alone is insufficient. Verify access preservation with an integration test before removing the guard and temporary workflow.

### ...create a new resource?

*NOTE*: You do not have to specify all the attributes when creating a new resource. If you don't, defaults as defined by the [GitHub Provider](https://registry.terraform.io/providers/integrations/github/latest/docs) will be used. The next `Sync` will fill out the remaining attributes in the YAML configuration file.

*NOTE*: When creating a new resource, you can specify all the attributes that the resource supports even if changes to them are ignored. If you do specify attributes to which changes are ignored, their values are going to be applied during creation but a future `Sync` will remove them from YAML configuration file.

- Add a new entry to the YAML configuration file - see [EXAMPLE.yml](EXAMPLE.yml) for inspiration
- Follow [How to apply GitHub Management changes to GitHub?](#apply-github-management-changes-to-github) to create your newly added resource

*Example*

I want to invite `galargh` as an admin to `ipdxco` organization through GitHub Management.

I ensure the YAML configuration file has the following entry:
```yaml
members:
  admin:
    - galargh
```

I push my changes to a new branch and create a PR. An admin reviews the PR and merges it if everything looks OK.

### ...modify an existing resource?

- Change the value of an attribute in the YAML configuration file - see [EXAMPLE.yml](EXAMPLE.yml) for inspiration
- Follow [How to apply GitHub Management changes to GitHub?](#apply-github-management-changes-to-github) to create your newly added resource

*Example*

I want to demote `galargh` from being an `admin` of `ipdxco` organization to a regular `member` through GitHub Management.

I change the entry for `galargh` in the YAML configuration file from:
```yaml
members:
  admin:
    - galargh
```
to:
```yaml
members:
  member:
    - galargh
```

I push my changes to a new branch and create a PR. An admin reviews the PR and merges it if everything looks OK.

### ...start managing new resource type with GitHub Management?

- Add one of the [supported resources](ABOUT.md#supported-resources) names to the `resource_types` array in [terraform/locals_override.tf](../terraform/locals_override.tf)
- Follow [How to apply GitHub Management changes to GitHub?](#apply-github-management-changes-to-github) - *the plan should not contain any changes*
- Follow [How to synchronize GitHub Management with GitHub?](#synchronize-github-management-with-github) to import all the resources you want to manage for the organization

*Example*

I want to be able to configure who the member of the `ipdxco` organization is through GitHub Management.

I add `github_membership` to `resource_types` array in [terraform/locals_override.tf](../terraform/locals_override.tf). I push my changes to a new branch and create a PR. An admin reviews the PR and merges the PR if everything looks OK. Then, they synchronize GitHub Management with GitHub configuration.

### ...stop managing a resource attribute through GitHub Management?

- If it doesn't exist yet, create an entry for the resource in [terraform/resources_override.tf](../terraform/resources_override.tf) and copy the `lifecycle.ignore_changes` block from the corresponding resource in [terraform/resources.tf](../terraform/resources.tf)
- Add the attribute name to the `lifecycle.ignore_changes` block of the resource
- Follow [How to apply GitHub Management changes to GitHub?](#apply-github-management-changes-to-github) - *the plan should not contain any changes*
- Follow [How to synchronize GitHub Management with GitHub?](#synchronize-github-management-with-github) to remove all the resource attributes you do not want to manage for the organization anymore

*Example*

I do not want to configure the roles of `ipdxco` organization members through GitHub Management anymore.

I ensure that `terraform/resources_override.tf` contains the following entry:
```tf
resource "github_membership" "this" {
  lifecycle {
    # @resources.membership.ignore_changes
    ignore_changes = [
      role
    ]
  }
}
```

I push my changes to a new branch and create a PR. An admin reviews the PR and merges the PR if everything looks OK. Then, they synchronize GitHub Management with GitHub configuration.

### ...apply GitHub Management changes to GitHub?

- [Create a pull request](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/proposing-changes-to-your-work-with-pull-requests/creating-a-pull-request) from the branch to the default branch
- Merge the pull request once the `Comment` check passes and you verify the plan posted as a comment
- Confirm that the `Apply` GitHub Action workflow run applied the plan by inspecting the output

### ...synchronize GitHub Management with GitHub?

*NOTE*: Remember that the `Sync` operation modifes terraform state. Even if you run it from a branch, it modifies the global state that is shared with other branches. There is only one terraform state per organization.

*NOTE*: `Sync` will force push changes directly to the branch you run it from.

- Run `Sync` GitHub Action workflow from your desired `branch` - *this will import all the resources from the actual GitHub configuration state into GitHub Management*

### ...upgrade GitHub Management?

- Run `Upgrade` GitHub Action workflow
- Merge the pull request that the workflow created once the `Comment` check passes and you verify the plan posted as a comment - *the plan should not contain any changes*

### ...remove resources from GitHub Management state?

- Run `Clean` GitHub Action workflow with a chosen regex
- Follow [How to synchronize GitHub Management with GitHub?](#synchronize-github-management-with-github)

### ...add a new config fix rule?

- Create or modify `scripts/src/actions/fix-yaml-config.ts` file

*Example*

I want to ensure that all the public repositories in my organization have their default branches protected.

To do that, I ensure the following content is present in `scripts/src/actions/fix-yaml-config.ts`:
```ts
import 'reflect-metadata'
import { runProtectDefaultBranches } from './shared/protect-default-branches'

runProtectDefaultBranches()
```
