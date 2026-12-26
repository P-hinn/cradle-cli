import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { cli, scratch } from '../support/cli.js'
import { fixture } from '../support/fixtures.js'
import { fakeOsv } from '../support/osv.js'

const project = fixture('npm-vulnerable')

describe('reliable gate decisions', () => {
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
