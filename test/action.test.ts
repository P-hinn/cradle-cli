import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { COMMENT_MARKER } from '../src/report/markdown.js'

interface ActionStep {
  id?: string
  name?: string
  uses?: string
  shell?: string
  run?: string
  if?: string
  env?: Record<string, string>
  with?: Record<string, unknown>
}

interface Action {
  name: string
  description: string
  inputs: Record<string, { description: string; default?: string }>
  outputs: Record<string, { description: string; value: string }>
  runs: { using: string; steps: ActionStep[] }
}

const RAW = readFileSync(new URL('../action.yml', import.meta.url), 'utf8')
const RELEASE_RAW = readFileSync(
  new URL('../.github/workflows/release.yml', import.meta.url),
  'utf8',
)
const ACTION = parse(RAW) as Action
const SCRIPTS = ACTION.runs.steps.map((step) => step.run ?? '').join('\n')

/**
 * The action cannot be executed here, so these guard the mistakes that would
 * only show up in someone else's pipeline: a typo in an input reference, a shell
 * step without a shell, a marker that drifted away from the one the tool writes.
 */
describe('action.yml', () => {
  it('is a composite action', () => {
    expect(ACTION.runs.using).toBe('composite')
  })

  it('gives every input a description and a default', () => {
    for (const [name, input] of Object.entries(ACTION.inputs)) {
      expect(input.description, name).toBeTruthy()
      expect(input.default, name).toBeDefined()
    }
  })

  it('declares a shell for every run step, which composite actions require', () => {
    for (const step of ACTION.runs.steps) {
      if (step.run === undefined) continue
      expect(step.shell, step.name).toBe('bash')
    }
  })

  it('references only inputs that exist', () => {
    // A typo in ${{ inputs.fail-onn }} expands to an empty string, silently
    // changing behaviour rather than failing.
    const referenced = [...RAW.matchAll(/inputs\.([a-z-]+)/g)].map((match) => match[1])
    for (const name of referenced) {
      expect(Object.keys(ACTION.inputs), `inputs.${name}`).toContain(name)
    }
  })

  it('references only steps that exist', () => {
    const ids = new Set(ACTION.runs.steps.map((step) => step.id).filter(Boolean))
    for (const match of RAW.matchAll(/steps\.([a-z-]+)\./g)) {
      expect([...ids], match[0]).toContain(match[1])
    }
  })

  it('uses the same comment marker the tool writes', () => {
    // If these drift apart the action posts a fresh comment on every push.
    expect(SCRIPTS).toContain(COMMENT_MARKER)
  })

  it('edits an existing comment instead of adding one', () => {
    expect(SCRIPTS).toContain('PATCH')
    expect(SCRIPTS).toContain('POST')
  })

  it('only comments on pull requests', () => {
    const step = ACTION.runs.steps.find((candidate) => candidate.name?.includes('Comment'))
    expect(step?.if).toContain("github.event_name == 'pull_request'")
  })

  it('treats exit code 2 as a broken run, not as a security result', () => {
    expect(SCRIPTS).toContain('-ge 2')
  })

  it('quotes every interpolation into the shell through the environment', () => {
    // ${{ }} pasted straight into a run block is a script-injection hole; every
    // value has to arrive as an environment variable instead.
    for (const step of ACTION.runs.steps) {
      if (step.run === undefined) continue
      expect(step.run, step.name).not.toMatch(/\$\{\{/)
    }
  })

  it('defaults to the cradle-cli version it ships with', () => {
    // A pinned action tag has to mean a pinned tool, or `uses: ...@v0.1.0` would
    // silently start running a different release.
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      version: string
    }
    expect(ACTION.inputs.version?.default).toBe(pkg.version)
  })

  it('uploads only explicit generated evidence, including hidden .cradle files', () => {
    const upload = ACTION.runs.steps.find((step) => step.uses?.includes('upload-artifact'))
    expect(upload).toBeDefined()
    const options = upload?.with ?? {}
    const path = String(options.path)
    expect(options['include-hidden-files']).toBe(true)
    const paths = [...path.matchAll(/\.cradle\/([a-z.]+)/g)].map((match) => match[1])
    expect(paths.sort()).toEqual([
      'diff.json',
      'findings.json',
      'licenses.json',
      'plan.json',
      'report.html',
      'sbom.cdx.json',
      'sbom.spdx.json',
    ])
    expect(path).not.toContain('*')
  })

  it.skipIf(process.platform === 'win32')(
    'forwards the requested evidence options without splitting paths',
    () => {
      const scan = ACTION.runs.steps.find((step) => step.id === 'scan')
      const result = spawnSync(
        'bash',
        [
          '-e',
          '-c',
          `
      GITHUB_OUTPUT=/dev/null
      npx() { printf '%s\\n' "$@"; }
      ${scan?.run ?? ''}
    `,
        ],
        {
          env: {
            ...process.env,
            ...scan?.env,
            CRADLE_COMPARE: 'previous report.json',
            CRADLE_PLAN: 'true',
            CRADLE_SBOM_FORMAT: 'both',
            CRADLE_LICENSE_POLICY: 'my policy.json',
          },
          encoding: 'utf8',
        },
      )
      expect(result.status, result.error?.message ?? result.stderr).toBe(0)
      expect(result.stdout.trim().split('\n')).toEqual(
        expect.arrayContaining([
          '--compare',
          'previous report.json',
          '--plan',
          '--sbom-format',
          'both',
          '--license-policy',
          'my policy.json',
        ]),
      )
    },
  )

  it.skipIf(process.platform === 'win32').each([0, 1, 2])(
    'captures exit %i under the runner’s bash -e and uses one check',
    (code) => {
      const check = ACTION.runs.steps.find((step) => step.id === 'check')
      const script = check?.run ?? ''
      const result = spawnSync(
        'bash',
        [
          '-e',
          '-c',
          `
      GITHUB_OUTPUT=$(mktemp)
      trap 'cat "$GITHUB_OUTPUT"; rm -f "$GITHUB_OUTPUT"' EXIT
      npx() { printf 'args %s\\n' "$*"; return ${code}; }
      ${script}
    `,
        ],
        {
          env: {
            ...process.env,
            ...check?.env,
            RUNNER_TEMP: '/tmp',
            CRADLE_KEV: 'true',
            CRADLE_EPSS: '0.3',
            CRADLE_LICENSE_POLICY: 'policy.json',
            CRADLE_COMMENT: 'true',
          },
          encoding: 'utf8',
        },
      )
      expect(result.status, result.error?.message ?? result.stderr).toBe(code === 2 ? 1 : 0)
      expect(result.stdout).toContain(`exit-code=${code}`)
      expect(result.stdout.match(/args /g)).toHaveLength(1)
      expect(result.stdout).toContain('--comment-file')
      expect(result.stdout).toContain('--fail-on-kev --fail-on-epss 0.3')
      expect(result.stdout).toContain('--license-policy policy.json')
    },
  )

  it('pins the action versions it depends on', () => {
    // A major tag or a full version; see the note in test/workflows.test.ts.
    for (const step of ACTION.runs.steps) {
      if (step.uses === undefined) continue
      expect(step.uses, step.name).toMatch(/@v\d+(\.\d+\.\d+)?$/)
    }
  })
})

interface Workflow {
  on: { push?: { tags?: string[] } }
  permissions: Record<string, string>
  jobs: Record<string, { permissions?: Record<string, string>; steps: ActionStep[] }>
}

const RELEASE = parse(RELEASE_RAW) as Workflow
const RELEASE_JOB = RELEASE.jobs.release

/**
 * The release workflow cannot be exercised here either, and it is the one place
 * that publishes. These guard the mistakes that would only surface at a tag.
 */
describe('release workflow', () => {
  it('runs only on a version tag, never on a push or a pull request', () => {
    expect(RELEASE.on.push?.tags).toEqual(['v*.*.*'])
    expect(Object.keys(RELEASE.on)).toEqual(['push'])
  })

  it('asks for the OIDC token provenance needs, and nothing broader', () => {
    // id-token: write is what lets npm attest that this tarball came from this
    // commit. Without it the publish succeeds and proves nothing.
    expect(RELEASE_JOB?.permissions?.['id-token']).toBe('write')
    expect(RELEASE.permissions.contents).toBe('read')
  })

  it('publishes with provenance', () => {
    const scripts = (RELEASE_JOB?.steps ?? []).map((step) => step.run ?? '').join('\n')
    expect(scripts).toContain('npm publish --provenance --access public')
  })

  it('refuses a tag that disagrees with package.json', () => {
    // Publishing them out of step puts a version on npm that no tag points at.
    const scripts = (RELEASE_JOB?.steps ?? []).map((step) => step.run ?? '').join('\n')
    expect(scripts).toContain('does not match package.json version')
  })

  it('runs the full gate before publishing', () => {
    const runs = (RELEASE_JOB?.steps ?? []).map((step) => step.run)
    for (const script of [
      'npm run lint',
      'npm run typecheck',
      'npm test',
      'npm run build',
      'npm run test:package',
    ]) {
      expect(runs, script).toContain(script)
    }
  })

  it('never interpolates into a shell', () => {
    for (const step of RELEASE_JOB?.steps ?? []) {
      if (step.run === undefined) continue
      expect(step.run, step.name).not.toMatch(/\$\{\{/)
    }
  })

  it('pins every action it uses', () => {
    // A major tag or a full version; see the note in test/workflows.test.ts.
    for (const step of RELEASE_JOB?.steps ?? []) {
      if (step.uses === undefined) continue
      expect(step.uses, step.uses).toMatch(/@v\d+(\.\d+\.\d+)?$/)
    }
  })

  it("attaches cradle's own SBOM to the release, under distinct names", () => {
    // A tool that asks people to keep an SBOM should ship one. Both SBOMs are
    // written as sbom.cdx.json where they are generated, and release assets are
    // keyed by filename — uploading them as-is is what broke the 0.1.3 release.
    const scripts = (RELEASE_JOB?.steps ?? []).map((step) => step.run ?? '').join('\n')
    expect(scripts).toContain('-sbom.cdx.json')
    expect(scripts).toContain('-sbom-with-dev.cdx.json')

    // Each name appears twice: once copied into place, once uploaded. What has
    // to be true is that the distinct names are as many as the files.
    const referenced = [...scripts.matchAll(/\$\{assets\}\/([^"'\s]+)/g)].map(
      (match) => match[1] ?? '',
    )
    const distinct = new Set(referenced)
    expect(scripts).toContain('-sbom.spdx.json')
    expect(scripts).toContain('-sbom-with-dev.spdx.json')
    expect(distinct.size).toBe(5)
    for (const name of distinct) {
      expect(referenced.filter((candidate) => candidate === name)).toHaveLength(2)
    }
  })

  it('can be run again after a partial failure', () => {
    // 0.1.3 published and then the release step failed. Fixing that should be a
    // re-run, not a burnt version number.
    const scripts = (RELEASE_JOB?.steps ?? []).map((step) => step.run ?? '').join('\n')
    expect(scripts).toContain('already on the registry')
    expect(scripts).toContain('skipping publish')
    expect(scripts).toContain('gh release view')
    expect(scripts).toContain('--clobber')
  })

  it('refuses to re-run against a commit other than the one it published', () => {
    // The re-run above is only safe when it is the same code. If the tag has
    // moved since the publish, rebuilding the assets would attach an SBOM and a
    // report describing the new commit to a tarball built from the old one -
    // evidence about something other than what shipped. npm records the
    // publishing commit as gitHead, and that is what gets compared.
    const scripts = (RELEASE_JOB?.steps ?? []).map((step) => step.run ?? '').join('\n')
    expect(scripts).toContain('gitHead')
    expect(scripts).toContain('GITHUB_SHA')
  })

  it('proves the evidence files exist before anything is published', () => {
    // Each SBOM must exist and describe the same packages in both formats.
    const steps = RELEASE_JOB?.steps ?? []
    const scanIndex = steps.findIndex((step) => step.name?.includes('Scan cradle'))
    const publishIndex = steps.findIndex((step) => step.name?.includes('Publish'))

    expect(scanIndex).toBeGreaterThanOrEqual(0)
    expect(scanIndex).toBeLessThan(publishIndex)
    expect(steps[scanIndex]?.run).toContain('did not write')
    expect(steps[scanIndex]?.run).toContain('--fail-on any')
    expect(steps[scanIndex]?.run).not.toContain('|| true')
    const smoke = steps.findIndex((step) => step.run === 'npm run test:package')
    expect(smoke).toBeGreaterThan(steps.findIndex((step) => step.run === 'npm run build'))
    expect(smoke).toBeLessThan(publishIndex)
  })
})
