import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { cli, scratch } from '../support/cli.js'
import { fixture } from '../support/fixtures.js'
import { fakeOsv } from '../support/osv.js'

const project = fixture('npm-vulnerable')

describe('reliable gate decisions', () => {
  it.each([
    [
      'EPSS',
      'api.first.org',
      ['--fail-on-epss', '0.2'],
      { total: 3, offset: 0, data: [{ cve: 'CVE-2021-44906', epss: '0.03' }] },
    ],
    [
      'KEV',
      'www.cisa.gov',
      ['--fail-on-kev'],
      { count: 2, vulnerabilities: [{ cveID: 'CVE-2021-44906' }] },
    ],
  ] as const)(
    'rejects a truncated %s feed even after HTTP success',
    async (label, host, gate, partial) => {
      const server = fakeOsv()
      const original = server.fetch
      server.fetch = async (input, init) =>
        new URL(String(input)).hostname === host ? Response.json(partial) : original(input, init)
      const result = await cli(
        ['check', project, '--fail-on', 'never', ...gate, '--format', 'json'],
        server,
      )
      expect(result.code).toBe(2)
      expect(result.err).toContain(label)
      expect(result.out).toBe('')
      const report = await cli(['check', project, '--fail-on', 'never', '--format', 'json'], server)
      expect(report.code).toBe(0)
      expect(JSON.parse(report.out).priorityUnavailable.join(' ')).toContain(label)
    },
  )
  it.each([
    { args: ['--fail-on-kev'], failure: { kevDown: true }, source: 'KEV' },
    { args: ['--fail-on-epss', '0.2'], failure: { epssDown: true }, source: 'EPSS' },
  ])(
    'refuses to pass if the requested $source gate is unavailable',
    async ({ args, failure, source }) => {
      const result = await cli(
        ['check', project, '--fail-on', 'never', ...args, '--format', 'json'],
        fakeOsv(failure),
      )
      expect(result.code).toBe(2)
      expect(result.out).toBe('')
      expect(result.err).toContain(source)
      const advisory = await cli(
        ['check', project, '--fail-on', 'never', '--format', 'json'],
        fakeOsv(failure),
      )
      expect(advisory.code).toBe(0)
      expect(JSON.parse(advisory.out).priorityUnavailable.join(' ')).toContain(source)
    },
  )
  it('passes through workspace signals and anchors annotations in the member manifest', async () => {
    const args = [
      'check',
      fixture('npm-vulnerable-workspaces'),
      '--include-dev',
      '--workspace',
      '@acme/api',
      '--fail-on',
      'never',
      '--fail-on-kev',
    ]
    const result = await cli([...args, '--format', 'github'])
    expect(result.code).toBe(1)
    expect(result.out).toContain('file=packages/api/package.json')
    expect(result.out).toContain('GHSA-p6mc-m468-83gw')
  })
  it('does not request EPSS or KEV under scan --no-priority', async () => {
    const server = fakeOsv()
    const result = await cli(
      ['scan', project, '--no-priority', '--output-dir', await scratch()],
      server,
    )
    expect(result.code).toBe(0)
    expect(server.priorityCalls).toEqual([])
    expect(server.osvCalls.length).toBeGreaterThan(0)
  })
  it('does not reuse a baseline for a different product', async () => {
    const dir = await scratch()
    const output = ['--output-dir', dir]
    expect((await cli(['check', project, '--baseline', ...output])).code).toBe(0)
    const other = ['check', fixture('npm-basic'), ...output]
    expect((await cli(other)).code).toBe(2)
    expect((await cli([...other, '--no-baseline'])).code).toBe(0)
  })
  it('keeps production and development baselines separate', async () => {
    const args = ['check', project, '--output-dir', await scratch()]
    expect((await cli([...args, '--include-dev', '--baseline'])).code).toBe(0)
    const result = await cli(args)
    expect(result.code).toBe(2)
    expect(result.err).toContain('Baseline scope')
    expect((await cli([...args, '--include-dev'])).code).toBe(0)
    expect((await cli([...args, '--no-baseline'])).code).toBe(1)
  })
  it('does not overwrite a supplier file while re-scanning it', async () => {
    const dir = await scratch()
    const file = join(dir, 'sbom.cdx.json')
    const data = JSON.stringify({
      bomFormat: 'CycloneDX',
      metadata: { component: { name: 'example' } },
      components: [],
    })
    await writeFile(file, data)
    const args = ['scan', dir, '--from-sbom', file, '--output-dir', dir]
    const refused = await cli(args)
    expect(refused.code).toBe(2)
    expect(refused.err).toContain('--output-dir')
    expect(refused.calls).toEqual([])
    expect((await cli([...args, '--offline', '--sbom-format', 'spdx'])).code).toBe(0)
    expect(await readFile(file, 'utf8')).toBe(data)
  })
  it('anchors transitive SARIF findings to the shrinkwrap that supplied the dependency', async () => {
    const dir = await scratch()
    const manifest = { name: 'application', dependencies: { parent: '1.0.0' } }
    await writeFile(join(dir, 'package.json'), JSON.stringify(manifest))
    const packages = {
      '': manifest,
      'node_modules/parent': { version: '1.0.0', dependencies: { minimist: '1.2.0' } },
      'node_modules/minimist': { version: '1.2.0' },
    }
    await writeFile(
      join(dir, 'npm-shrinkwrap.json'),
      JSON.stringify({ lockfileVersion: 3, packages }),
    )
    await writeFile(join(dir, 'package-lock.json'), 'invalid and ignored')
    const result = await cli(['check', dir, '--format', 'sarif'])
    expect(result.code, result.err).toBe(1)
    const [run] = JSON.parse(result.out).runs
    expect(run.results[0].locations[0].physicalLocation.artifactLocation.uri).toBe(
      'npm-shrinkwrap.json',
    )
  })

  it('anchors SARIF to the supplied document and flags missing packages in plan and SARIF', async () => {
    const dir = await scratch()
    const file = join(dir, 'supplier release.json')
    await writeFile(
      file,
      JSON.stringify({
        bomFormat: 'CycloneDX',
        metadata: { component: { name: 'demo' } },
        components: [{ name: 'minimist', purl: 'pkg:npm/minimist@1.2.0' }, { name: 'mystery' }],
      }),
    )
    const args = [dir, '--from-sbom', file]
    const result = await cli(['check', ...args, '--format', 'sarif'])
    expect(result.code).toBe(1)
    const [run] = JSON.parse(result.out).runs
    expect(run.results[0].locations[0].physicalLocation.artifactLocation.uri).toBe(
      'supplier%20release.json',
    )
    expect(run.invocations[0].toolExecutionNotifications[0].message.text).toContain('mystery')
    expect((await cli(['plan', ...args])).out).toContain('mystery')
    const plan = JSON.parse((await cli(['plan', ...args, '--format', 'json'])).out)
    expect(plan.notes[0].kind).toBe('unidentified-component')
  })

  it('protects the baseline when the strict inventory check has omissions', async () => {
    const dir = await scratch()
    const path = join(dir, 'product.json')
    await writeFile(
      path,
      JSON.stringify({
        bomFormat: 'CycloneDX',
        metadata: { component: { name: 'example' } },
        components: [{ name: 'mystery' }],
      }),
    )
    const args = ['check', dir, '--from-sbom', path]
    const warning = await cli([...args, '--format', 'github'])
    expect(warning.code).toBe(0)
    expect(warning.out).toContain('::warning title=Inventory::mystery')
    const result = await cli([...args, '--baseline', '--require-complete'])
    expect(result.code).toBe(2)
    expect(result.err).toContain('unidentified-component')
    await expect(readFile(join(dir, '.cradle/baseline.json'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })
  it.each(['2026', '2026-02-29T00:00:00Z', '2026-10-01T10:00:00'])(
    'rejects ambiguous timestamps before network requests (%s)',
    async (timestamp) => {
      const result = await cli([
        'scan',
        project,
        '--timestamp',
        timestamp,
        '--output-dir',
        await scratch(),
      ])
      expect(result.code).toBe(2)
      expect(result.calls).toEqual([])
    },
  )
  it('never derives an output folder from the location in a supplier document', async () => {
    const dir = await scratch()
    const path = join(dir, 'input.json')
    await writeFile(
      path,
      JSON.stringify({
        bomFormat: 'CycloneDX',
        metadata: { component: { name: 'app' } },
        components: [
          {
            name: 'member',
            purl: 'pkg:npm/member@1.2.0',
            properties: [
              { name: 'cradle:workspace', value: 'true' },
              { name: 'cradle:location', value: 'outside' },
            ],
          },
        ],
      }),
    )
    const args = ['scan', dir, '--offline', '--from-sbom', path, '--workspace', 'member']
    expect((await cli(args)).code).toBe(2)
    expect((await cli([...args, '--output-dir', 'saved'])).code).toBe(0)
    expect(await readFile(join(dir, 'saved', 'findings.json'), 'utf8')).toContain('"kind": "sbom"')
  })
})

describe('one triage order across check outputs', () => {
  const known = 'GHSA-p6mc-m468-83gw'
  const args = ['check', project, '--sort', 'exploit']
  it.each(['text', 'json', 'github', 'markdown', 'sarif'])(
    'puts the listed CVE first in %s without changing failure membership',
    async (format) => {
      const result = await cli([...args, '--format', format])
      const baseline = await cli(['check', project, '--format', format])
      expect(result.code).toBe(1)
      expect(result.code).toBe(baseline.code)
      const ids = (out: string) => [...new Set(out.match(/GHSA-[a-z0-9-]+/g) ?? [])]
      expect(ids(result.out)).toEqual(expect.arrayContaining(ids(baseline.out)))
      expect(ids(result.out)[0]).toBe(known)
      expect(ids(baseline.out)[0]).not.toBe(known)
      if (format === 'json') {
        const json = JSON.parse(result.out)
        expect(json.diff.added[0].id).toBe(known)
        expect(json.failures[0].finding.id).toBe(known)
        expect(
          json.failures.map((entry: { finding: { id: string } }) => entry.finding.id).sort(),
        ).toEqual(
          JSON.parse(baseline.out)
            .failures.map((entry: { finding: { id: string } }) => entry.finding.id)
            .sort(),
        )
      }
    },
  )

  it('shows the priority evidence in the saved PR comment in German', async () => {
    const file = join(await scratch(), 'message.md')
    const result = await cli([...args, '--lang', 'de', '--format', 'json', '--comment-file', file])
    expect(result.code).toBe(1)
    const body = await readFile(file, 'utf8')
    expect(body).toContain('Ausnutzung')
    expect(body).toContain('in CISA KEV')
    expect(body).toContain('EPSS 4.581%')
    expect(body).toContain('keine Daten')
    expect(body).toBe((await cli([...args, '--lang', 'de', '--format', 'markdown'])).out)
  })

  it.each(['text', 'github', 'markdown'])(
    'reports missing priority data in %s even with the priority gate off',
    async (format) => {
      const result = await cli(
        [...args, '--format', format, '--fail-on', 'never'],
        fakeOsv({ epssDown: true, kevDown: true }),
      )
      expect(result.code).toBe(0)
      expect(result.out).toContain('api.first.org')
      expect(result.out).toContain('cisa.gov')
      expect(result.out).not.toContain('most likely exploited first')
      expect(result.out).not.toContain('EPSS 0%')
    },
  )

  it('preserves the severity order and labels it when exploit data are disabled', async () => {
    const result = await cli([...args, '--no-priority'])
    expect(result.out).not.toContain('most likely exploited first')
    expect(result.out).toContain('severity')
    expect(result.out).not.toContain('could not reach')
  })
})

describe('CLI option validation before reads, writes or network requests', () => {
  it.each(['check', 'scan', 'licenses'])(
    'offers help for %s and rejects spare positional arguments',
    async (name) => {
      const help = await cli([name, '-h'])
      expect(help).toMatchObject({ code: 0, calls: [] })
      expect(help.out).toContain('Usage:')
      const paths = await cli([name, 'absent', 'also-absent'])
      expect(paths).toMatchObject({ code: 2, calls: [] })
      expect(paths.err).toContain('project directory')
    },
  )
  it.each([
    ['check', '--sort', 'source'],
    ['check', '--lang', 'other'],
    ['scan', '--lang', 'fr'],
    ['check', '--profile', 'other'],
    ['scan', '--profile', 'other'],
    ['scan', '--workspace', 'all', '--compare', 'file.json'],
    ['scan', '--build-analysis', 'analysis.json', '--from-sbom', 'bom.json'],
    ['scan', '--build-analysis', 'analysis.json', '--workspace', 'all'],
    ['check', '--baseline', '--comment-file', 'file.md'],
  ])('stops %s %s %s on a bad option', async (name, ...args) => {
    const result = await cli([name, 'absent', ...args])
    expect(result).toMatchObject({ code: 2, calls: [] })
    expect(result.err).toMatch(/Unknown|Cannot|requires/)
  })
})
