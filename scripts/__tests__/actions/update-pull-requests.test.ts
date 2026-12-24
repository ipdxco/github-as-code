import {it, mock} from 'node:test'
import assert from 'node:assert/strict'

it('updates remaining PRs after a conflict, comparing heads with the current base branch', async () => {
  const repo = {owner: 'ipdxco', repo: 'github-as-code'}
  const pulls = Array.from({length: 9}, (_, index) => ({
    number: index + 1,
    html_url: `https://github.com/ipdxco/github-as-code/pull/${index + 1}`,
    draft: false,
    user: {type: 'User'},
    // A PR's reported base SHA may lag the current base branch tip.
    base: {ref: 'master', sha: 'reported-base'},
    head: {sha: `head-${index + 1}`}
  }))
  pulls[0].base.sha = 'earlier-base'
  pulls[4].draft = true
  pulls[5].user.type = 'Bot'
  pulls[6].base.ref = 'other-branch'

  const compareCommits = mock.fn(
    async ({base, head}: {base: string; head: string}) => {
      // PR 2 contains its reported base SHA, but is behind the current master tip.
      if (head === 'head-2' && base === 'reported-base') {
        return {data: {behind_by: 0}}
      }
      if (head === 'head-8') throw new Error('comparison failed')
      // PRs 3 and 4 are respectively ahead of and identical to the base.
      return {data: {behind_by: ['head-3', 'head-4'].includes(head) ? 0 : 1}}
    }
  )
  const updateBranch = mock.fn(async ({pull_number}: {pull_number: number}) => {
    if (pull_number === 1) {
      throw Object.assign(new Error('merge conflict between base and head'), {
        status: 422
      })
    }
  })
  const list = mock.fn()
  const paginate = mock.fn(async () => pulls)
  const warning = mock.fn()
  mock.module('../../src/github.js', {
    namedExports: {
      GitHub: {
        getGitHub: async () => ({
          client: {
            paginate,
            pulls: {list, updateBranch},
            repos: {compareCommits}
          }
        })
      }
    }
  })
  mock.module('@actions/github', {
    namedExports: {context: {repo, sha: 'workflow-base'}}
  })
  mock.module('@actions/core', {
    namedExports: {info: mock.fn(), warning}
  })
  const originalRef = process.env.GITHUB_REF_NAME
  process.env.GITHUB_REF_NAME = 'master'
  try {
    await import('../../src/actions/update-pull-requests.js')
    assert.deepEqual(paginate.mock.calls[0].arguments, [
      list,
      {...repo, state: 'open'}
    ])
    assert.deepEqual(
      updateBranch.mock.calls.map(call => call.arguments),
      [1, 2, 9].map(number => [{...repo, pull_number: number}])
    )
    assert.deepEqual(
      compareCommits.mock.calls.map(call => call.arguments),
      [1, 2, 3, 4, 8, 9].map(number => [
        {...repo, base: pulls[number - 1].base.ref, head: `head-${number}`}
      ])
    )
    assert.equal(warning.mock.callCount(), 2)
    assert.match(
      String(warning.mock.calls[0].arguments[0]),
      /pull\/1: merge conflict/
    )
    assert.match(
      String(warning.mock.calls[1].arguments[0]),
      /pull\/8: comparison failed/
    )
  } finally {
    if (originalRef === undefined) delete process.env.GITHUB_REF_NAME
    else process.env.GITHUB_REF_NAME = originalRef
    mock.restoreAll()
  }
})
