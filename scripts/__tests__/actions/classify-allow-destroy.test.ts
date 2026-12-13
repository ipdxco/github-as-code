import 'reflect-metadata'

import {describe, it, mock} from 'node:test'
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import assert from 'node:assert'
import {
  describeWorkspaceClassification,
  classifyWorkspaces,
  getEnvironment,
  getAllowDestroyReasons,
  hasAllowDestroyChange,
  validateRemovedMembersHaveNoDanglingAccess
} from '../../src/actions/classify-allow-destroy.js'
import {Config} from '../../src/yaml/config.js'
import {State} from '../../src/terraform/state.js'
import {Locals} from '../../src/terraform/locals.js'

function setManagedResourceTypes(resourceTypes: string[]): void {
  Locals.locals = {
    resource_types: resourceTypes,
    ignore: {
      repositories: [],
      teams: [],
      users: []
    }
  }
}

function state(source: object): State {
  return new State(JSON.stringify(source))
}

describe('allow destroy classification', () => {
  it('routes repository deletes to allow-destroy environments', async () => {
    setManagedResourceTypes(['github_repository', 'github_membership'])

    const allowDestroy = await hasAllowDestroyChange(
      new Config(`
repositories:
  kept: {}
`),
      state({
        values: {
          root_module: {
            resources: [
              {
                mode: 'managed',
                type: 'github_repository',
                values: {name: 'kept'}
              },
              {
                mode: 'managed',
                type: 'github_repository',
                values: {name: 'removed'}
              }
            ]
          }
        }
      })
    )

    assert.equal(allowDestroy, true)
    assert.equal(getEnvironment('read', allowDestroy), 'read-allow-destroy')
    assert.equal(getEnvironment('write', allowDestroy), 'write-allow-destroy')
  })

  it('routes membership deletes to allow-destroy environments', async () => {
    setManagedResourceTypes(['github_repository', 'github_membership'])

    const allowDestroy = await hasAllowDestroyChange(
      new Config(`
members:
  admin:
    - kept
`),
      state({
        values: {
          root_module: {
            resources: [
              {
                mode: 'managed',
                type: 'github_membership',
                values: {username: 'kept', role: 'admin'}
              },
              {
                mode: 'managed',
                type: 'github_membership',
                values: {username: 'removed', role: 'admin'}
              }
            ]
          }
        }
      })
    )

    assert.equal(allowDestroy, true)
  })

  it('describes why allow-destroy environments are selected', async () => {
    setManagedResourceTypes(['github_repository', 'github_membership'])

    const reasons = await getAllowDestroyReasons(
      new Config(`
members:
  admin:
    - kept
repositories:
  kept: {}
`),
      state({
        values: {
          root_module: {
            resources: [
              {
                mode: 'managed',
                type: 'github_membership',
                values: {username: 'kept', role: 'admin'}
              },
              {
                mode: 'managed',
                type: 'github_membership',
                values: {username: 'removed', role: 'admin'}
              },
              {
                mode: 'managed',
                type: 'github_repository',
                values: {name: 'kept'}
              },
              {
                mode: 'managed',
                type: 'github_repository',
                values: {name: 'removed'}
              }
            ]
          }
        }
      })
    )
    const summary = describeWorkspaceClassification({
      include: [
        {
          workspace: 'default',
          environment: 'read-allow-destroy',
          environmentReasons: reasons
        }
      ]
    })

    assert.deepEqual(reasons, [
      'removes organization member removed',
      'removes repository removed'
    ])
    assert.match(summary, /Workspace classification/)
    assert.match(summary, /read-allow-destroy/)
    assert.match(summary, /removes organization member removed/)
    assert.match(summary, /removes repository removed/)
  })

  it('keeps repository and membership updates in normal environments', async () => {
    setManagedResourceTypes(['github_repository', 'github_membership'])

    const allowDestroy = await hasAllowDestroyChange(
      new Config(`
members:
  member:
    - octocat
repositories:
  github:
    description: updated
`),
      state({
        values: {
          root_module: {
            resources: [
              {
                mode: 'managed',
                type: 'github_repository',
                values: {name: 'github', description: 'old'}
              },
              {
                mode: 'managed',
                type: 'github_membership',
                values: {username: 'octocat', role: 'member'}
              }
            ]
          }
        }
      })
    )

    assert.equal(allowDestroy, false)
    assert.equal(getEnvironment('read', allowDestroy), 'read')
    assert.equal(getEnvironment('write', allowDestroy), 'write')
  })

  it('ignores deletes for other resource types', async () => {
    setManagedResourceTypes(['github_team'])

    const allowDestroy = await hasAllowDestroyChange(
      new Config('{}'),
      state({
        values: {
          root_module: {
            resources: [
              {
                mode: 'managed',
                type: 'github_team',
                values: {name: 'removed'}
              }
            ]
          }
        }
      })
    )

    assert.equal(allowDestroy, false)
  })

  it('ignores repository and membership types that are not managed', async () => {
    setManagedResourceTypes([])

    const allowDestroy = await hasAllowDestroyChange(
      new Config('{}'),
      state({
        values: {
          root_module: {
            resources: [
              {
                mode: 'managed',
                type: 'github_repository',
                values: {name: 'removed'}
              },
              {
                mode: 'managed',
                type: 'github_membership',
                values: {username: 'removed', role: 'member'}
              }
            ]
          }
        }
      })
    )

    assert.equal(allowDestroy, false)
  })

  it('fails when removing a member who remains in a team', async () => {
    setManagedResourceTypes(['github_membership'])

    await assert.rejects(
      validateRemovedMembersHaveNoDanglingAccess(
        new Config(`
teams:
  maintainers:
    members:
      member:
        - removed
`),
        state({
          values: {
            root_module: {
              resources: [
                {
                  mode: 'managed',
                  type: 'github_membership',
                  values: {username: 'removed', role: 'member'}
                }
              ]
            }
          }
        })
      ),
      /removed is still a member of team maintainers/
    )
  })

  for (const mode of ['read', 'write'] as const) {
    for (const visibility of ['private', undefined]) {
      it(`fails in ${mode} for retained ${visibility ?? 'unspecified visibility'} repository access`, async () => {
        setManagedResourceTypes(['github_membership'])

        await assert.rejects(
          validateRemovedMembersHaveNoDanglingAccess(
            new Config(`
repositories:
  private-repo:
    collaborators:
      pull:
        - removed
${visibility === undefined ? '' : `    visibility: ${visibility}`}
`),
            state({
              values: {
                root_module: {
                  resources: [
                    {
                      mode: 'managed',
                      type: 'github_membership',
                      values: {username: 'removed', role: 'member'}
                    }
                  ]
                }
              }
            }),
            mode
          ),
          /removed still has direct access to private repository private-repo/
        )
      })
    }
  }

  it('rejects private access before offering a workaround for public access', async () => {
    setManagedResourceTypes(['github_membership'])
    const config = new Config(`
repositories:
  private-repo:
    visibility: private
    collaborators:
      pull: [alice]
  public-repo:
    visibility: public
    collaborators:
      push: [bob]
`)
    const before = state({
      values: {
        root_module: {
          resources: ['alice', 'bob'].map(username => ({
            mode: 'managed',
            type: 'github_membership',
            values: {username, role: 'member'}
          }))
        }
      }
    })
    for (const mode of ['read', 'write'] as const) {
      await assert.rejects(
        validateRemovedMembersHaveNoDanglingAccess(config, before, mode),
        (error: Error) => {
          assert.match(
            error.message,
            /alice still has direct access to private repository private-repo/
          )
          assert.doesNotMatch(
            error.message,
            /conversion|usernames input|Run Sync/
          )
          return true
        }
      )
    }
  })

  it('allows member removal when all team and direct access are removed too', async () => {
    setManagedResourceTypes(['github_membership'])

    await validateRemovedMembersHaveNoDanglingAccess(
      new Config(`
repositories:
  public-repo:
    visibility: public
`),
      state({
        values: {
          root_module: {
            resources: [
              {
                mode: 'managed',
                type: 'github_membership',
                values: {username: 'removed', role: 'member'}
              },
              {
                mode: 'managed',
                type: 'github_repository',
                values: {name: 'private-repo', visibility: 'private'}
              },
              {
                mode: 'managed',
                type: 'github_repository_collaborator',
                values: {
                  username: 'removed',
                  repository: 'private-repo',
                  permission: 'pull'
                }
              }
            ]
          }
        }
      })
    )
  })

  it('warns on Plan and blocks Apply for retained public access', async () => {
    setManagedResourceTypes(['github_membership'])
    const config = new Config(
      'repositories:\n  retained:\n    visibility: public\n    collaborators:\n      push: [alice]\n'
    )
    const before = state({
      values: {
        root_module: {
          resources: [
            {
              mode: 'managed',
              type: 'github_membership',
              values: {username: 'Alice', role: 'member'}
            },
            {
              mode: 'managed',
              type: 'github_repository',
              values: {name: 'retained', visibility: 'private'}
            }
          ]
        }
      }
    })
    const warning = await validateRemovedMembersHaveNoDanglingAccess(
      config,
      before,
      'read',
      'example'
    )
    assert.match(warning ?? '', /alice: retained/)
    assert.match(warning ?? '', /organization=example/)
    assert.match(warning ?? '', /Run Sync/)
    assert.match(warning ?? '', /fresh Plan/)
    await assert.rejects(
      validateRemovedMembersHaveNoDanglingAccess(
        config,
        before,
        'write',
        'example'
      ),
      /Sync rewrites YAML from live GitHub.*can be lost/
    )
    const synced = state({values: {root_module: {resources: []}}})
    assert.equal(
      await validateRemovedMembersHaveNoDanglingAccess(config, synced, 'write'),
      undefined
    )
    setManagedResourceTypes([])
    assert.equal(
      await validateRemovedMembersHaveNoDanglingAccess(config, before, 'write'),
      undefined
    )
  })

  it('publishes conversion instructions before routing Plan and before failing Apply', async () => {
    setManagedResourceTypes(['github_membership'])
    const config = new Config(
      'repositories:\n  retained:\n    visibility: public\n    collaborators:\n      push: [alice]\n'
    )
    const before = state({
      values: {
        root_module: {
          resources: [
            {
              mode: 'managed',
              type: 'github_membership',
              values: {username: 'alice', role: 'member'}
            }
          ]
        }
      }
    })
    const configMock = mock.method(Config, 'FromPath', () => config)
    const stateMock = mock.method(State, 'New', async () => before)
    const dir = mkdtempSync(join(tmpdir(), 'classification-'))
    const originalSummary = process.env.GITHUB_STEP_SUMMARY
    const originalOutput = process.env.GITHUB_OUTPUT
    try {
      process.env.GITHUB_STEP_SUMMARY = join(dir, 'summary')
      process.env.GITHUB_OUTPUT = join(dir, 'output')
      writeFileSync(process.env.GITHUB_OUTPUT, '')
      const matrix = await classifyWorkspaces({
        mode: 'read',
        workspaces: ['example'],
        githubDir: dir
      })
      assert.equal(matrix.include[0].environment, 'read-allow-destroy')
      assert.match(
        readFileSync(process.env.GITHUB_STEP_SUMMARY, 'utf8'),
        /Convert Member to Outside Collaborator/
      )
      assert.match(
        readFileSync(process.env.GITHUB_OUTPUT, 'utf8'),
        /warnings[\s\S]*alice: retained/
      )
      await assert.rejects(
        classifyWorkspaces({
          mode: 'write',
          workspaces: ['example'],
          githubDir: dir
        }),
        /Apply is blocked/
      )
      assert.match(
        readFileSync(process.env.GITHUB_STEP_SUMMARY, 'utf8'),
        /Classification blocked: example[\s\S]*unapplied changes/
      )
    } finally {
      configMock.mock.restore()
      stateMock.mock.restore()
      if (originalSummary === undefined) delete process.env.GITHUB_STEP_SUMMARY
      else process.env.GITHUB_STEP_SUMMARY = originalSummary
      if (originalOutput === undefined) delete process.env.GITHUB_OUTPUT
      else process.env.GITHUB_OUTPUT = originalOutput
      rmSync(dir, {recursive: true, force: true})
    }
  })

  it('provides a copyable batch containing only removed members retaining direct access', async () => {
    setManagedResourceTypes(['github_membership'])
    const config = new Config(
      'members:\n  member: [kept]\nrepositories:\n  retained:\n    visibility: public\n    collaborators:\n      push: [bob, alice, kept, external]\n'
    )
    const before = state({
      values: {
        root_module: {
          resources: ['Bob', 'Alice', 'kept', 'removed'].map(username => ({
            mode: 'managed',
            type: 'github_membership',
            values: {username, role: 'member'}
          }))
        }
      }
    })
    const warning = await validateRemovedMembersHaveNoDanglingAccess(
      config,
      before,
      'read',
      'example'
    )
    assert.match(
      warning ?? '',
      /usernames input:\n\n {3}```text\n {3}alice bob\n {3}```/
    )
    await assert.rejects(
      validateRemovedMembersHaveNoDanglingAccess(
        config,
        before,
        'write',
        'example'
      ),
      /usernames input:\n\n {3}```text\n {3}alice bob\n {3}```/
    )
  })
})
