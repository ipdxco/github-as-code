import assert from 'node:assert'
import {existsSync, readFileSync, mkdtempSync, rmSync} from 'node:fs'
import {execFileSync, spawnSync} from 'node:child_process'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {describe, it} from 'node:test'
import * as YAML from 'yaml'

type WorkflowStep = {
  name?: string
  if?: string
  uses?: string
  run?: string
  env?: Record<string, string>
  with?: Record<string, unknown>
}

type Workflow = {
  on: {
    workflow_dispatch?: unknown
    workflow_call?: {
      secrets?: Record<string, {required: boolean}>
    }
  }
  jobs: Record<
    string,
    {
      permissions?: Record<string, string>
      environment?: string
      needs?: string[]
      outputs?: Record<string, string>
      steps: WorkflowStep[]
    }
  >
}

function workflow(path: string): Workflow {
  return YAML.parse(readFileSync(`../.github/workflows/${path}`, 'utf8'))
}

describe('workflows', () => {
  it('uses the official app token action with the existing credentials in Fix, Sync, and Upgrade', () => {
    const cases = [
      {file: 'fix.yml', job: 'push', prefix: 'RW_'},
      {file: 'sync.yml', job: 'push', prefix: 'RW_'},
      {file: 'upgrade_reusable.yml', job: 'upgrade', prefix: ''}
    ]
    const expectedAction = workflow(
      'update-members.yml'
    ).jobs.update.steps.find(step => step.name === 'Generate app token')!.uses
    assert.match(
      expectedAction ?? '',
      /^actions\/create-github-app-token@[a-f0-9]{40}$/
    )
    for (const {file, job, prefix} of cases) {
      const steps = workflow(file).jobs[job].steps
      const token = steps.find(step => step.name === 'Generate app token')!
      assert.equal(token.uses, expectedAction)
      assert.equal(
        token.with?.['app-id'],
        `\${{ secrets.${prefix}GITHUB_APP_ID }}`
      )
      assert.equal(
        token.with?.['private-key'],
        `\${{ secrets.${prefix}GITHUB_APP_PEM_FILE }}`
      )
      assert.equal(token.with?.owner, '${{ github.repository_owner }}')
      assert.equal(token.with?.installation_retrieval_payload, undefined)
      assert.equal(
        token.with?.repositories,
        file === 'fix.yml' ? undefined : '${{ github.event.repository.name }}'
      )
      assert.ok(
        steps.some(
          step =>
            step.uses?.startsWith('actions/checkout@') &&
            step.with?.token === '${{ steps.token.outputs.token }}'
        )
      )
      assert.ok(steps.some(step => step.uses?.endsWith('/git-config-user')))
    }
  })

  it('keeps Fix fork checkout separate from base-owner token selection', () => {
    const steps = workflow('fix.yml').jobs.push.steps
    const token = steps.find(step => step.name === 'Generate app token')!
    const checkout = steps.find(step => step.with?.path === 'head')!
    assert.equal(token.with?.owner, '${{ github.repository_owner }}')
    assert.equal(token.with?.repositories, undefined)
    assert.doesNotMatch(JSON.stringify(token.with), /pull_request/)
    assert.equal(
      checkout.with?.repository,
      '${{ github.event.pull_request.head.repo.full_name || github.repository }}'
    )
    assert.equal(
      checkout.with?.ref,
      '${{ github.event.pull_request.head.sha || github.sha }}'
    )
    assert.equal(checkout.with?.token, '${{ steps.token.outputs.token }}')
  })

  it('accepts legacy Upgrade callers with or without the installation-ID secret', () => {
    const secrets = workflow('upgrade_reusable.yml').on.workflow_call?.secrets
    assert.ok(secrets)
    assert.equal(secrets.GITHUB_APP_INSTALLATION_ID.required, false)
    assert.equal(secrets.GITHUB_APP_ID.required, true)
    assert.equal(secrets.GITHUB_APP_PEM_FILE.required, true)
    const caller = YAML.parse(
      readFileSync('../.github/workflows/upgrade.yml', 'utf8')
    )
    for (const name of Object.keys(caller.jobs.upgrade.secrets)) {
      assert.ok(name in secrets)
    }
  })

  it('guards allow-destroy override steps with an environment variable', () => {
    const plan = workflow('plan.yml')
    const apply = workflow('apply.yml')
    const planStep = plan.jobs.plan.steps.find(
      step => step.name === 'Allow destroy in guarded environment'
    )
    const applyStep = apply.jobs.apply.steps.find(
      step => step.name === 'Allow destroy in guarded environment'
    )

    assert.ok(planStep)
    assert.ok(applyStep)
    assert.equal(planStep.env?.ALLOW_DESTROY, '${{ vars.ALLOW_DESTROY }}')
    assert.match(planStep.run ?? '', /ALLOW_DESTROY.*true/)
    assert.match(planStep.run ?? '', /allow_destroy_override\.tf\.disabled/)
    assert.equal(applyStep.env?.ALLOW_DESTROY, '${{ vars.ALLOW_DESTROY }}')
    assert.match(applyStep.run ?? '', /ALLOW_DESTROY.*true/)
    assert.match(applyStep.run ?? '', /allow_destroy_override\.tf\.disabled/)
  })

  it('provides a manual access report workflow through the shared formatter helper', () => {
    assert.equal(existsSync('../.github/workflows/access-report.yml'), true)

    const accessReport = workflow('access-report.yml')
    const reportJob = accessReport.jobs.report
    const steps = reportJob.steps
    const generateStep = steps.find(
      step => step.name === 'Generate access report'
    )
    const publishStep = steps.find(
      step => step.name === 'Publish access report summary'
    )
    const uploadStep = steps.find(step => step.name === 'Upload access report')

    assert.ok(accessReport.on.workflow_dispatch)
    assert.equal(reportJob.environment, 'read')
    assert.ok(generateStep)
    assert.equal(generateStep.env?.ACCESS_REPORT_PATH, '../ACCESS_REPORT.md')
    assert.match(generateStep.run ?? '', /runDescribeAccessChanges/)
    assert.doesNotMatch(generateStep.run ?? '', /access-report\.js/)
    assert.ok(publishStep)
    assert.equal(
      publishStep.run,
      'cat ACCESS_REPORT.md >> "$GITHUB_STEP_SUMMARY"'
    )
    assert.ok(uploadStep)
    assert.equal(uploadStep.with?.name, 'access-report-${{ env.TF_WORKSPACE }}')
    assert.equal(uploadStep.with?.path, 'ACCESS_REPORT.md')
  })

  it('publishes the full access report from the fix workflow', () => {
    const fix = workflow('fix.yml')
    const steps = fix.jobs.fix.steps.map(step => step.name)

    assert.ok(steps.includes('Publish access report summary'))
    assert.ok(steps.includes('Upload access report'))
  })

  it('downloads only fixed YAML config artifacts before pushing fix changes', () => {
    const fix = workflow('fix.yml')
    const fixSteps = fix.jobs.fix.steps
    const pushSteps = fix.jobs.push.steps
    const uploadYamlStep = fixSteps.find(
      step => step.name === 'Upload YAML config'
    )
    const downloadYamlStep = pushSteps.find(
      step => step.name === 'Download YAML configs'
    )
    const copyYamlStep = pushSteps.find(
      step => step.name === 'Copy YAML configs'
    )

    assert.ok(uploadYamlStep)
    assert.ok(downloadYamlStep)
    assert.ok(copyYamlStep)
    assert.equal(
      uploadYamlStep.with?.name,
      'fixed-config-${{ env.TF_WORKSPACE }}'
    )
    assert.equal(downloadYamlStep.with?.pattern, 'fixed-config-*')
    assert.equal(downloadYamlStep.with?.['merge-multiple'], true)
    assert.equal(copyYamlStep.run, 'cp artifacts/*.yml head/github')
  })

  it('publishes planned terraform targets and rendered plan summaries', () => {
    const plan = workflow('plan.yml')
    const planSteps = plan.jobs.plan.steps
    const commentSteps = plan.jobs.comment.steps
    const targetStep = planSteps.find(
      step => step.name === 'Summarize plan target'
    )
    const publishStep = commentSteps.find(
      step => step.name === 'Publish terraform plans summary'
    )
    const uploadStep = commentSteps.find(
      step => step.name === 'Upload terraform plans summary'
    )

    assert.ok(targetStep)
    assert.equal(
      targetStep.env?.ENVIRONMENT_REASONS,
      '${{ toJson(matrix.environmentReasons) }}'
    )
    assert.match(targetStep.run ?? '', /## Plan target/)
    assert.match(targetStep.run ?? '', /Pull request/)
    assert.match(targetStep.run ?? '', /Source SHA/)
    assert.match(targetStep.run ?? '', /Environment reason/)
    assert.match(targetStep.run ?? '', /Terraform plan artifact/)
    assert.ok(publishStep)
    assert.equal(
      publishStep.run,
      'cat TERRAFORM_PLANS.md >> "$GITHUB_STEP_SUMMARY"'
    )
    assert.ok(uploadStep)
    assert.equal(
      uploadStep.with?.name,
      'terraform-plans-${{ github.event.pull_request.head.sha || github.sha }}'
    )
    assert.equal(uploadStep.with?.path, 'terraform/TERRAFORM_PLANS.md')
    assert.equal(
      plan.jobs.classify.outputs?.warnings,
      '${{ steps.classify.outputs.warnings }}'
    )
    assert.ok(plan.jobs.comment.needs?.includes('classify'))
    const showStep = commentSteps.find(
      step => step.name === 'Show terraform plans'
    )!
    assert.equal(
      showStep.env?.CLASSIFICATION_WARNINGS,
      '${{ needs.classify.outputs.warnings }}'
    )
    assert.match(
      showStep.run ?? '',
      /printf.*CLASSIFICATION_WARNINGS.*TERRAFORM_PLANS\.md/
    )
  })

  it('publishes apply targets and reviewed plan summaries', () => {
    const apply = workflow('apply.yml')
    const steps = apply.jobs.apply.steps
    const targetStep = steps.find(
      step => step.name === 'Summarize apply target'
    )
    const reviewedStep = steps.find(
      step => step.name === 'Show reviewed terraform plan'
    )
    const mergedStep = steps.find(
      step => step.name === 'Show merged terraform plan'
    )
    const uploadStep = steps.find(
      step => step.name === 'Upload apply plan summaries'
    )
    const compareStep = steps.find(
      step => step.name === 'Compare reviewed and merged plans'
    )

    assert.ok(targetStep)
    assert.equal(
      targetStep.env?.ENVIRONMENT_REASONS,
      '${{ toJson(matrix.environmentReasons) }}'
    )
    assert.match(targetStep.run ?? '', /## Apply target/)
    assert.match(targetStep.run ?? '', /Reviewed SHA/)
    assert.match(targetStep.run ?? '', /Environment reason/)
    assert.match(targetStep.run ?? '', /Reviewed plan artifact/)
    assert.ok(reviewedStep)
    assert.match(reviewedStep.run ?? '', /## Reviewed Terraform plan/)
    assert.match(reviewedStep.run ?? '', /\.reviewed\.txt/)
    assert.ok(mergedStep)
    assert.match(mergedStep.run ?? '', /## Merged Terraform plan/)
    assert.match(mergedStep.run ?? '', /\.merged\.txt/)
    assert.ok(uploadStep)
    assert.equal(
      uploadStep.with?.name,
      'apply-plans-${{ env.TF_WORKSPACE }}-${{ needs.prepare.outputs.sha }}'
    )
    assert.match(String(uploadStep.with?.path), /\.reviewed\.txt/)
    assert.match(String(uploadStep.with?.path), /\.merged\.txt/)
    assert.ok(compareStep)
    assert.equal(
      compareStep.run,
      'diff -u "${TF_WORKSPACE}.reviewed.txt" "${TF_WORKSPACE}.merged.txt"\n'
    )
  })

  it('creates update-members pull requests with the GitHub App token', () => {
    const updateMembers = workflow('update-members.yml')
    const job = updateMembers.jobs.update
    const steps = job.steps
    const generateTokenStep = steps.find(
      step => step.name === 'Generate app token'
    )
    const checkoutStep = steps.find(
      step => step.name === 'Checkout with app token'
    )
    const configureGitStep = steps.find(
      step => step.name === 'Configure git user'
    )
    const createPullRequestStep = steps.find(
      step => step.name === 'Create draft pull request'
    )

    assert.equal(job.permissions?.contents, 'read')
    assert.equal(job.permissions?.['pull-requests'], 'read')
    assert.ok(generateTokenStep)
    assert.equal(
      generateTokenStep.if,
      "github.event.inputs['draft-run'] != 'true'"
    )
    assert.equal(
      generateTokenStep.with?.['app-id'],
      '${{ secrets.RW_GITHUB_APP_ID }}'
    )
    assert.ok(checkoutStep)
    assert.equal(checkoutStep.if, "github.event.inputs['draft-run'] != 'true'")
    assert.equal(checkoutStep.with?.token, '${{ steps.token.outputs.token }}')
    assert.ok(configureGitStep)
    assert.equal(
      configureGitStep.if,
      "steps.config-modified.outputs.this == 'true' && github.event.inputs['draft-run'] != 'true'"
    )
    assert.equal(
      configureGitStep.env?.APP_SLUG,
      '${{ steps.token.outputs.app-slug }}'
    )
    assert.match(configureGitStep.run ?? '', /gh api/)
    assert.ok(createPullRequestStep)
    assert.equal(
      createPullRequestStep.env?.GITHUB_TOKEN,
      '${{ steps.token.outputs.token }}'
    )
  })

  it('supports update-members draft runs without creating pull requests', () => {
    const updateMembers = workflow('update-members.yml')
    const workflowDispatch = updateMembers.on.workflow_dispatch as {
      inputs: Record<string, {default?: boolean; type?: string}>
    }
    const job = updateMembers.jobs.update
    const steps = job.steps
    const checkoutStep = steps.find(step => step.name === 'Checkout')
    const summaryStep = steps.find(
      step => step.name === 'Summarize member update'
    )
    const createPullRequestStep = steps.find(
      step => step.name === 'Create draft pull request'
    )

    assert.equal(workflowDispatch.inputs['draft-run'].default, false)
    assert.equal(workflowDispatch.inputs['draft-run'].type, 'boolean')
    assert.equal(
      job.environment,
      "${{ github.event.inputs['draft-run'] == 'true' && 'read' || 'push' }}"
    )
    assert.ok(checkoutStep)
    assert.equal(checkoutStep.if, "github.event.inputs['draft-run'] == 'true'")
    assert.ok(summaryStep)
    assert.match(summaryStep.run ?? '', /## Update members/)
    assert.match(
      summaryStep.run ?? '',
      /Pull request: not created because draft run is enabled/
    )
    assert.match(
      summaryStep.run ?? '',
      /git diff -- "github\/\$\{ORGANIZATION\}\.yml"/
    )
    assert.ok(createPullRequestStep)
    assert.equal(
      createPullRequestStep.if,
      "steps.config-modified.outputs.this == 'true' && github.event.inputs['draft-run'] != 'true'"
    )
  })

  it('configures the actual app bot user ID in commit identity', () => {
    const step = workflow('update-members.yml').jobs.update.steps.find(
      step => step.name === 'Configure git user'
    )!
    const dir = mkdtempSync(join(tmpdir(), 'bot-identity-'))
    const env = {
      ...process.env,
      APP_SLUG: 'custom-management',
      GIT_CONFIG_GLOBAL: join(dir, 'gitconfig')
    }
    try {
      execFileSync(
        'bash',
        [
          '-e',
          '-c',
          `gh() { [[ "$*" == 'api users/custom-management[bot] --jq .id' ]] || return 1; echo 12345; };\n${step.run}`
        ],
        {env}
      )
      assert.equal(
        execFileSync('git', ['config', '--global', 'user.email'], {
          env,
          encoding: 'utf8'
        }).trim(),
        '12345+custom-management[bot]@users.noreply.github.com'
      )
      assert.equal(
        execFileSync('git', ['config', '--global', 'user.name'], {
          env,
          encoding: 'utf8'
        }).trim(),
        'custom-management[bot]'
      )
    } finally {
      rmSync(dir, {recursive: true, force: true})
    }
  })

  it('validates and converts a batch, reporting partial failures', () => {
    const report = workflow('convert-member-to-outside-collaborator.yml')
    assert.deepEqual(Object.keys(report.on), ['workflow_dispatch'])
    const job = report.jobs.convert
    assert.equal(job.environment, 'write-allow-destroy')
    const validateStep = job.steps.find(
      step => step.name === 'Validate conversion request'
    )!
    assert.equal(validateStep.env?.ALLOW_DESTROY, '${{ vars.ALLOW_DESTROY }}')
    const step = job.steps.find(step => step.name === 'Convert members')!
    assert.equal(step.env?.USERNAMES, '${{ steps.validate.outputs.usernames }}')
    const dir = mkdtempSync(join(tmpdir(), 'conversion-'))
    const env = {
      ...process.env,
      ORGANIZATION: 'example',
      USERNAMES: 'alice bob carol',
      GITHUB_OUTPUT: join(dir, 'output'),
      GITHUB_STEP_SUMMARY: join(dir, 'summary')
    }
    const api = `gh() {
      case "$*" in
        'api orgs/example/memberships/alice --jq .state'|'api orgs/example/memberships/carol --jq .state') echo active ;;
        'api orgs/example/memberships/bob --jq .state') echo "$MEMBERSHIP_STATE" ;;
        'api --method PUT orgs/example/outside_collaborators/alice -F async=false') echo CONVERTED-alice ;;
        'api --method PUT orgs/example/outside_collaborators/bob -F async=false') [[ "$FAIL_BOB" != true ]] || return 1; echo CONVERTED-bob ;;
        'api --method PUT orgs/example/outside_collaborators/carol -F async=false') echo CONVERTED-carol ;;
        *) return 1 ;;
      esac
    };\n`
    try {
      for (const value of ['', 'false', 'TRUE']) {
        const invalid = spawnSync('bash', ['-e', '-c', validateStep.run!], {
          env: {...env, ALLOW_DESTROY: value}
        })
        assert.notEqual(invalid.status, 0)
      }
      execFileSync('bash', ['-e', '-c', validateStep.run!], {
        env: {
          ...env,
          ALLOW_DESTROY: 'true',
          USERNAMES: 'Bob,alice\nALICE\tcarol'
        }
      })
      assert.equal(
        readFileSync(env.GITHUB_OUTPUT, 'utf8'),
        'usernames=alice bob carol\n'
      )
      for (const usernames of [
        '',
        ' , \n\t',
        'alice bad/name',
        'alice $(whoami)'
      ]) {
        const invalid = spawnSync('bash', ['-e', '-c', validateStep.run!], {
          env: {...env, ALLOW_DESTROY: 'true', USERNAMES: usernames}
        })
        assert.notEqual(invalid.status, 0)
      }
      const result = execFileSync('bash', ['-e', '-c', api + step.run], {
        env: {...env, MEMBERSHIP_STATE: 'active'},
        encoding: 'utf8'
      })
      assert.equal(
        result.trim(),
        'CONVERTED-alice\nCONVERTED-bob\nCONVERTED-carol'
      )
      assert.match(
        readFileSync(env.GITHUB_STEP_SUMMARY, 'utf8'),
        /Sync.*workspaces=example/
      )
      rmSync(env.GITHUB_STEP_SUMMARY)
      const pending = spawnSync('bash', ['-e', '-c', api + step.run], {
        env: {...env, MEMBERSHIP_STATE: 'pending'},
        encoding: 'utf8'
      })
      assert.notEqual(pending.status, 0)
      assert.doesNotMatch(pending.stdout, /CONVERTED/)
      assert.equal(existsSync(env.GITHUB_STEP_SUMMARY), false)
      const denied = spawnSync('bash', ['-e', '-c', api + step.run], {
        env: {...env, MEMBERSHIP_STATE: 'active', FAIL_BOB: 'true'},
        encoding: 'utf8'
      })
      assert.notEqual(denied.status, 0)
      assert.equal(denied.stdout.trim(), 'CONVERTED-alice')
      const summary = readFileSync(env.GITHUB_STEP_SUMMARY, 'utf8')
      assert.match(summary, /Converted: alice/)
      assert.match(summary, /Failed: bob.*later users were not attempted/)
      assert.doesNotMatch(summary, /Converted: bob|Converted: carol/)
    } finally {
      rmSync(dir, {recursive: true, force: true})
    }
  })

  it('loads the access report helper in a fresh process without a preloaded metadata polyfill', () => {
    execFileSync(
      process.execPath,
      [
        '--import',
        'tsx/esm',
        '--input-type=module',
        '--eval',
        "await import('./src/actions/shared/describe-access-changes.ts')"
      ],
      {stdio: 'pipe'}
    )
  })
})
