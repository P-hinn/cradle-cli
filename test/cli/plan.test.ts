import { readFile, writeFile } from 'node:fs/promises'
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
  it.each(['false', '0', 'null', '"withdrawn","deprecated":""'])(
    'does not confirm a registry target with ambiguous deprecation metadata %s',
    async (value) => {
      const server = serverWithRegistry()
      const base = server.fetch
      server.fetch = async (input, init) => {
        const url = new URL(String(input))
        if (url.hostname !== 'registry.npmjs.org') return base(input, init)
        const [, name, version] = url.pathname.split('/')
        return new Response(`{"name":"${name}","version":"${version}","deprecated":${value}}`)
      }
      const result = await cli(['plan', dir, '--format', 'json'], server)
      expect(result.code).toBe(0)
      const plan = JSON.parse(result.out) as UpgradePlan
      expect(plan.steps).toHaveLength(2)
      for (const row of plan.steps)
        expect(row).toMatchObject({ command: null, action: 'review-registry' })
    },
  )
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
  it('does not propose changing a healthy dependency when the vulnerable copy is an alias', async () => {
    const root = await scratch()
    const manifest = {
      name: 'aliases',
      version: '1.0.0',
      dependencies: { minimist: '^1.2.0', legacy: 'npm:minimist@1.2.0' },
    }
    await writeFile(join(root, 'package.json'), JSON.stringify(manifest))
    await writeFile(
      join(root, 'package-lock.json'),
      JSON.stringify({
        lockfileVersion: 3,
        packages: {
          '': manifest,
          'node_modules/minimist': { version: '1.2.8' },
          'node_modules/legacy': { name: 'minimist', version: '1.2.0' },
        },
      }),
    )
    const server = serverWithRegistry()
    const result = await cli(['plan', root, '--format', 'json'], server)
    expect(result.code, result.err).toBe(0)
    const plan = JSON.parse(result.out) as UpgradePlan
    expect(plan.steps).toMatchObject([
      {
        name: 'minimist',
        from: '1.2.0',
        target: '1.2.6',
        action: 'review-manifest',
        command: null,
      },
    ])
    expect(server.calls.filter((url) => url.includes('registry.npmjs.org'))).toEqual([])
  })

  it.each([
    { workspace: true },
    { localLinks: ['node_modules/minimist'] },
    { localDirectory: 'packages/minimist' },
  ])('withholds install commands for a local resolution of a semver range (%j)', async (fields) => {
    const { graph, manifest, finding } = await setup()
    const item = graph.components.find((c) => c.bomRef === finding.component.bomRef)
    if (!item) throw new Error('Expected installed minimist')
    Object.assign(item, fields)
    const report = await planUpgrades(graph, [finding], {
      manifest,
      fetch: serverWithRegistry().fetch,
      cache: new MemoryCache(),
    })
    expect(report.steps[0]).toMatchObject({ command: null, action: 'review-manifest' })
  })

  it.each([
    'patched-dependency',
    'git-dependency',
    'local-dependency',
    'bundled-dependency',
    'aliased-dependency',
  ] as const)(
    'sends a %s to manual review without blocking ordinary versions of the same package',
    async (kind) => {
      const { graph, manifest, finding } = await setup()
      const opts = { manifest, fetch: serverWithRegistry().fetch, cache: new MemoryCache() }
      const note = {
        kind,
        subject: 'minimist@1.2.8',
        message: 'non-standard source',
        hint: 'review source',
      }
      graph.notes.push(note)
      expect((await planUpgrades(graph, [finding], opts)).steps[0]?.action).toBe('upgrade')
      note.subject = 'minimist@1.2.0'
      expect((await planUpgrades(graph, [finding], opts)).steps[0]).toMatchObject({
        command: null,
        action: 'review-manifest',
      })
    },
  )

  it.each([
    { peerDependencies: { minimist: '' } },
    { optionalDependencies: { minimist: '' } },
    { devDependencies: { minimist: '' } },
  ])('treats a second declaration with an empty range as ambiguous (%j)', async (extra) => {
    const { graph, manifest, finding } = await setup()
    const plan = await planUpgrades(graph, [finding], {
      manifest: { ...manifest, ...extra },
      fetch: serverWithRegistry().fetch,
      cache: new MemoryCache(),
    })
    expect(plan.steps[0]?.command).toBeNull()
  })

  it('does not drop an invalid or obsolete fix from a group with one valid candidate', async () => {
    const { graph, manifest, finding } = await setup()
    const items = [
      finding,
      { ...finding, id: 'stale', fixedIn: '1.2.0' },
      { ...finding, id: 'broken', fixedIn: 'invalid' },
    ]
    const report = await planUpgrades(graph, items, {
      manifest,
      fetch: serverWithRegistry().fetch,
      cache: new MemoryCache(),
    })
    expect(report.steps[0]).toMatchObject({
      action: 'review-target',
      command: null,
      withoutFix: ['broken', 'stale'],
    })
  })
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

it('requires manual review when only the recorded request reveals an alias', async () => {
  const { graph, manifest, finding } = await setup()
  const item = graph.components.find((component) => component.name === 'minimist')
  if (!item) throw new Error('missing fixture')
  item.requests = [{ from: '', name: 'legacy', dev: false }]
  const server = serverWithRegistry()
  const report = await planUpgrades(graph, [finding], {
    manifest,
    fetch: server.fetch,
    cache: new MemoryCache(),
  })
  expect(report.steps[0]).toMatchObject({ action: 'review-manifest', command: null })
  expect(server.calls).toEqual(['https://api.osv.dev/v1/querybatch'])
})

describe('overlapping OSV ranges end to end', () => {
  const advisory = 'GHSA-test-1234-ranges'
  function overlapping(laterFix: boolean) {
    const mock = serverWithRegistry()
    const base = mock.fetch
    const pkg = { name: 'minimist', ecosystem: 'npm' }
    mock.fetch = async (input, init) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/querybatch')) {
        const { queries } = JSON.parse(String(init?.body)) as {
          queries: { package: { name: string }; version: string }[]
        }
        mock.batchBodies.push(queries)
        return Response.json({
          results: queries.map((q) =>
            q.package.name === pkg.name && q.version === '1.2.0'
              ? { vulns: [{ id: advisory }] }
              : {},
          ),
        })
      }
      if (!url.pathname.endsWith(`/${advisory}`)) return base(input, init)
      return Response.json({
        id: advisory,
        affected: [
          {
            package: pkg,
            ranges: [{ type: 'SEMVER', events: [{ introduced: '0' }, { fixed: '1.2.5' }] }],
            severity: [{ type: 'CVSS_V3', score: 'CVSS:3.1/AV:P/AC:H/PR:H/UI:R/S:U/C:L/I:N/A:N' }],
          },
          {
            package: pkg,
            ...(laterFix
              ? {
                  ranges: [
                    { type: 'SEMVER', events: [{ introduced: '1.2.3' }, { fixed: '1.2.7' }] },
                  ],
                }
              : { versions: ['1.2.5'] }),
            severity: [{ type: 'CVSS_V3', score: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H' }],
          },
        ],
      })
    }
    return mock
  }

  it.each([true, false])(
    'uses consistent targets for scan, check and plan (later fix %s)',
    async (laterFix) => {
      const output = await scratch()
      const scan = await cli(
        ['scan', dir, '--no-priority', '--output-dir', output],
        overlapping(laterFix),
      )
      expect(scan.err).toBe('')
      expect(scan.code).toBe(0)
      const { findings } = JSON.parse(await readFile(join(output, 'findings.json'), 'utf8')) as {
        findings: Finding[]
      }
      expect(findings).toMatchObject([{ id: advisory, severity: 'low' }])
      expect(findings[0]?.fixedIn).toBe(laterFix ? '1.2.7' : undefined)
      expect(scan.out).not.toContain('-> 1.2.5')
      expect(scan.out).toContain(laterFix ? '-> 1.2.7' : 'no consistent upgrade candidate')
      for (const [severity, code] of [
        ['low', 1],
        ['high', 0],
      ] as const) {
        const check = await cli(
          ['check', dir, '--no-priority', '--fail-on', severity],
          overlapping(laterFix),
        )
        expect(check.code).toBe(code)
      }
      const server = overlapping(laterFix)
      const plan = await cli(['plan', dir, '--no-priority', '--format', 'json'], server)
      expect(plan.err).toBe('')
      expect(plan.code).toBe(0)
      const { steps } = JSON.parse(plan.out) as UpgradePlan
      expect(steps).toMatchObject([
        {
          target: laterFix ? '1.2.7' : null,
          action: laterFix ? 'upgrade' : 'no-fix',
          checkedTargets: laterFix ? [{ version: '1.2.7', advisories: [] }] : [],
          withoutFix: laterFix ? [] : [advisory],
        },
      ])
      expect(JSON.stringify(server.batchBodies)).not.toContain('1.2.5')
      expect(server.calls.some((url) => url.includes('registry.npmjs.org/minimist/1.2.7'))).toBe(
        laterFix,
      )
    },
  )
})
