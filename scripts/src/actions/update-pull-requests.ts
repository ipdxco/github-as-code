import {GitHub} from '../github.js'
import {context} from '@actions/github'
import * as core from '@actions/core'

async function updatePullRequests(): Promise<void> {
  const github = await GitHub.getGitHub()

  const pulls = await github.client.paginate(github.client.pulls.list, {
    ...context.repo,
    state: 'open'
  })

  for (const pull of pulls) {
    if (pull.draft === true) {
      // skip draft pull requests
      continue
    }

    if (pull.user?.type === 'Bot') {
      // skip bot pull requests
      continue
    }

    // replace process.env.GITHUB_REF_NAME with context.refName if it becomes available https://github.com/actions/toolkit/pull/935
    if (pull.base.ref !== (process.env.GITHUB_REF_NAME as string)) {
      // skip pull requests that are not on the target branch
      continue
    }

    try {
      const {data: comparison} = await github.client.repos.compareCommits({
        ...context.repo,
        // A PR's reported base SHA may lag the current branch tip.
        base: pull.base.ref,
        head: pull.head.sha
      })
      if (comparison.behind_by === 0) {
        // The head already contains all commits from the base branch.
        continue
      }

      core.info(`Updating ${pull.html_url}`)
      await github.client.pulls.updateBranch({
        ...context.repo,
        pull_number: pull.number
      })
    } catch (error) {
      // A conflict in one pull request must not block the remaining updates.
      core.warning(
        `Unable to update ${pull.html_url}: ${error instanceof Error ? error.message : String(error)}`
      )
    }
  }
}

await updatePullRequests()
