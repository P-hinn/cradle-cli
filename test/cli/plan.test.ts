import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  type Finding,
  MemoryCache,
  planUpgrades,
  readManifest,
  resolveFindings,
  resolveNpm,
  type UpgradePlan,
} from '../../src/index.js'
import { planTable } from '../../src/report/plan.js'
import { renderReviewTable } from '../../src/report/table.js'
import { cli, scratch } from '../support/cli.js'
import { fixture } from '../support/fixtures.js'
import { fakeOsv } from '../support/osv.js'

function serverWithRegistry(deprecated = false) {
  const mock = fakeOsv()
  const base = mock.fetch
  mock.fetch = async (input, init) => {
    const url = new URL(String(input))
    if (url.hostname !== 'registry.npmjs.org') return base(input, init)
    mock.calls.push(url.href)
    const [, name, version] = url.pathname.split('/')
    return Response.json({ name, version, deprecated: deprecated ? 'withdrawn' : undefined })
  }
  return mock
}

const dir = fixture('npm-vulnerable')

describe('upgrade planning', () => {
  it('groups active advisories and checks candidate versions before printing commands', async () => {
    const mock = serverWithRegistry()
    const result = await cli(['plan', dir, '--format', 'json'], mock)
    expect(result.err).toBe('')
    expect(result.code).toBe(0)
    const plan = JSON.parse(result.out) as UpgradePlan
    expect(plan.steps).toHaveLength(2)
    expect(plan.steps[0]).toMatchObject({ name: 'lodash', knownExploited: true, action: 'upgrade' })
    expect(plan.steps[1]?.command).toBe('npm install --save-exact minimist@1.2.6')
    expect(mock.batchBodies).toHaveLength(2)
    expect(plan.steps.flatMap((step) => step.advisories)).toHaveLength(8)
  })
  it('uses the workspace manifest and preserves its exploitation signals', async () => {
    const result = await cli(
      [
        'plan',
        fixture('npm-vulnerable-workspaces'),
        '--include-dev',
        '--workspace',
        '@acme/api',
        '--format',
        'json',
      ],
      serverWithRegistry(),
    )
    expect(result.err).toBe('')
    const report = JSON.parse(result.out)
    expect(report.project.name).toBe('@acme/api')
    expect(report.steps[0].knownExploited).toBe(true)
    expect(report.steps[0].command).toContain('npm install')
  })
  it('withholds commands for unavailable or deprecated registry versions', async () => {
    for (const mock of [fakeOsv(), serverWithRegistry(true)]) {
      const result = await cli(['plan', dir, '--format', 'json'], mock)
      const plan = JSON.parse(result.out) as UpgradePlan
      expect(plan.steps.every((s) => s.command === null && s.action === 'review-registry')).toBe(
        true,
      )
    }
  })
  it('keeps scan output consistent with the checked plan and avoids network in offline mode', async () => {
    const output = await scratch()
    const args = ['scan', dir, '--output-dir', output, '--plan', '--lang', 'de']
    const offline = await cli([...args, '--offline'])
    expect(offline.code).toBe(2)
    expect(offline.calls).toEqual([])
    const result = await cli(args, serverWithRegistry())
    expect(result.err).toBe('')
    const plan = JSON.parse(await readFile(join(output, 'plan.json'), 'utf8'))
    const report = await readFile(join(output, 'report.html'), 'utf8')
    for (const step of plan.steps) {
      expect(report).toContain(step.command)
      expect(result.out).toContain(step.command)
    }
    const supplier = await cli(
      ['plan', '--from-sbom', join(output, 'sbom.cdx.json'), '--format', 'json'],
      serverWithRegistry(),
    )
    expect(JSON.parse(supplier.out).steps[0]).toMatchObject({
      action: 'review-supplier',
      command: null,
    })
  })
})

async function setup() {
  const graph = await resolveNpm({ projectDir: dir, includeDev: false })
  const manifest = await readManifest(dir)
  const findings = resolveFindings(
    graph,
    new Map([
      [
        'minimist@1.2.0',
        [
          {
            id: 'issue-1',
            affected: [
              {
                package: { name: 'minimist', ecosystem: 'npm' },
                ranges: [{ type: 'SEMVER', events: [{ fixed: '1.2.6' }] }],
              },
            ],
          },
        ],
      ],
    ]),
  )
  const finding = findings[0] as Finding
  return { graph, manifest, finding }
}

describe('plan safeguards', () => {
  it('checks a later candidate if the first one introduces a different advisory', async () => {
    const { graph, manifest, finding } = await setup()
    const server = serverWithRegistry()
    const fetch: typeof globalThis.fetch = async (input, init) => {
      if (String(input).endsWith('/querybatch') && String(init?.body).includes('1.2.6'))
        return Response.json({ results: [{ vulns: [{ id: 'later' }] }] })
      if (String(input).endsWith('/later'))
        return Response.json({
          id: 'later',
          affected: [
            {
              package: { name: 'minimist', ecosystem: 'npm' },
              ranges: [{ type: 'SEMVER', events: [{ fixed: '1.2.7' }] }],
            },
          ],
        })
      return server.fetch(input, init)
    }
    const plan = await planUpgrades(graph, [finding], { manifest, fetch, cache: new MemoryCache() })
    const text = renderReviewTable(planTable(plan), 'text')
    expect(text).toContain('OSV findings · 1.2.6 (1) → 1.2.7 (0)')
    expect(text).toContain('1 affected package version · 1 suggested command')
    expect(renderReviewTable(planTable(plan, 'de'), 'html')).toContain(
      'OSV-Befunde · 1.2.6 (1) → 1.2.7 (0)',
    )
    expect(plan.steps[0]).toMatchObject({
      target: '1.2.7',
      command: 'npm install --save-exact minimist@1.2.7',
      checkedTargets: [
        { version: '1.2.6', advisories: ['later'] },
        { version: '1.2.7', advisories: [] },
      ],
    })
  })
  it.each([
    ['npm', 'npm install --save-exact --save-dev'],
    ['pnpm', 'pnpm add --save-exact --save-dev'],
    ['yarn-classic', 'yarn add --exact --dev'],
    ['yarn-berry', 'yarn add --exact --dev'],
  ] as const)('preserves the dev section for %s', async (packageManager, cmd) => {
    const { graph, finding } = await setup()
    const plan = await planUpgrades({ ...graph, packageManager }, [finding], {
      manifest: { devDependencies: { minimist: '^1.2.0' } },
      fetch: serverWithRegistry().fetch,
      cache: new MemoryCache(),
    })
    expect(plan.steps[0]?.command).toBe(`${cmd} minimist@1.2.6`)
  })
  it('does not install a transitive package as a new direct dependency', async () => {
    const { graph, manifest, finding } = await setup()
    graph.edges.set(graph.root.bomRef, [])
    const result = await planUpgrades(
      graph,
      [{ ...finding, path: ['app', 'parent', 'minimist'] }],
      { manifest, fetch: serverWithRegistry().fetch, cache: new MemoryCache() },
    )
    expect(result.steps[0]).toMatchObject({
      command: null,
      via: ['parent'],
      action: 'review-parent',
    })
  })
  it('handles no fix, suppression and non-registry manifests', async () => {
    const { graph, manifest, finding } = await setup()
    const { fixedIn: _, ...unfixed } = finding
    const opts = { manifest, fetch: serverWithRegistry().fetch, cache: new MemoryCache() }
    expect((await planUpgrades(graph, [unfixed], opts)).steps[0]?.action).toBe('no-fix')
    expect(
      (await planUpgrades(graph, [{ ...finding, suppressed: true }], opts)).steps,
    ).toHaveLength(0)
    expect((await planUpgrades(graph, [finding, unfixed], opts)).steps[0]?.command).toBeNull()
    expect(
      (
        await planUpgrades(graph, [finding], {
          ...opts,
          manifest: { dependencies: { minimist: 'file:../minimist' } },
        })
      ).steps[0]?.command,
    ).toBeNull()
  })
})
