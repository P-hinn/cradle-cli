import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildHistory, parseSnapshot, type ScanSnapshot } from '../../src/index.js'
import { cli, scratch } from '../support/cli.js'
import { fixture } from '../support/fixtures.js'

function snapshot(day: number, active: number | null): ScanSnapshot {
  return {
    schemaVersion: 1,
    timestamp: `2026-02-0${day}T08:00:00Z`,
    project: { name: 'demo', version: '1' },
    scope: 'production',
    source: 'lockfile',
    components: 3,
    missingLicenses: 0,
    openChecks: 1,
    vulnerabilities:
      active === null ? null : { active, high: 0, critical: 0, fixable: 0, suppressed: 0 },
  }
}

describe('scan history', () => {
  it('validates existing history before replacing saved findings or SBOMs', async () => {
    const dir = await scratch()
    await mkdir(join(dir, 'history'))
    await writeFile(join(dir, 'history', 'scan-broken.json'), '{')
    await writeFile(join(dir, 'findings.json'), 'previous')
    const result = await cli([
      'scan',
      fixture('npm-vulnerable'),
      '--history',
      '--offline',
      '--output-dir',
      dir,
    ])
    expect(result.code).toBe(2)
    expect(result.err).toContain('scan-broken.json')
    expect(await readFile(join(dir, 'findings.json'), 'utf8')).toBe('previous')
    expect((await readdir(dir)).sort()).toEqual(['findings.json', 'history'])
    const retry = await cli(['scan', fixture('npm-vulnerable'), '--offline', '--output-dir', dir])
    expect(retry.code).toBe(0)
  })

  it('orders by time, keeping project, scope and source separate and skipping gaps', () => {
    const rows = buildHistory([
      snapshot(7, 3),
      snapshot(2, null),
      snapshot(1, 8),
      { ...snapshot(3, 10), project: { name: 'other', version: '1' } },
      { ...snapshot(4, 4), scope: 'all' },
      { ...snapshot(5, 2), source: 'sbom' },
      { ...snapshot(6, 4), project: { name: 'demo', version: '2' } },
    ])
    expect(rows.map((p) => p.activeDelta)).toEqual([null, null, null, null, null, -4, -1])
  })
  it('checks counts and refuses corrupt entries', () => {
    for (const bad of [
      { components: -1 },
      { project: {} },
      { timestamp: 'bad' },
      { scope: 'dev' },
      { vulnerabilities: {} },
      { missingLicenses: 4 },
    ]) {
      expect(() =>
        parseSnapshot(JSON.stringify({ ...snapshot(1, 2), ...bad }), 'scan.json'),
      ).toThrow('scan.json')
    }
  })
  it('keeps only documented aggregate fields from saved records', async () => {
    const dir = await scratch()
    await mkdir(join(dir, 'history'))
    const saved = snapshot(1, 3)
    const raw = JSON.stringify({
      ...saved,
      privateComment: 'private value',
      project: { ...saved.project, maintainer: 'private value' },
      vulnerabilities: { ...saved.vulnerabilities, advisories: ['private value'] },
    })
    await writeFile(join(dir, 'history', 'scan-1.json'), raw)
    const result = await cli(['history', '--output-dir', dir, '--format', 'json'])
    expect(result.out).not.toContain('private value')
    expect(JSON.parse(result.out).scans).toEqual([{ ...saved, activeDelta: null }])
    expect(await readFile(join(dir, 'history', 'scan-1.json'), 'utf8')).toEqual(raw)
  })

  it.each(['2026-02-29T10:00:00Z', '2026-06-31', '0', '4'])(
    'rejects invalid history date %s',
    (timestamp) => {
      expect(() =>
        parseSnapshot(JSON.stringify({ ...snapshot(1, 1), timestamp }), 'entry.json'),
      ).toThrow('entry.json')
    },
  )

  it('selects one product, scope, source and UTC window without losing the previous online scan', async () => {
    const dir = await scratch()
    await mkdir(join(dir, 'history'))
    const saved = [
      snapshot(1, 7),
      snapshot(2, null),
      { ...snapshot(3, 5), timestamp: '2026-02-03T02:00:00+02:00' },
      { ...snapshot(4, 3), timestamp: '2026-02-04T01:59:59.999+02:00' },
      { ...snapshot(4, 1), timestamp: '2026-02-04T02:00:00+02:00' },
      { ...snapshot(3, 15), project: { name: 'demo-other', version: '1' } },
      { ...snapshot(3, 10), scope: 'all' },
      { ...snapshot(3, 20), source: 'sbom' },
    ]
    for (const [id, row] of saved.entries())
      await writeFile(join(dir, 'history', `scan-${id}.json`), JSON.stringify(row))
    const args = [
      'history',
      '--output-dir',
      dir,
      '--project',
      'demo',
      '--scope',
      'production',
      '--source',
      'lockfile',
      '--format',
      'json',
    ]
    const day = await cli([...args, '--since', '2026-02-03', '--until', '2026-02-03'])
    expect(day.code).toBe(0)
    expect(day.calls).toEqual([])
    expect(JSON.parse(day.out).scans).toEqual([
      { ...saved[2], activeDelta: -2 },
      { ...saved[3], activeDelta: -2 },
    ])
    const moment = await cli([
      ...args,
      '--since',
      '2026-02-02T09:00:00Z',
      '--until',
      '2026-02-02T19:00:00-05:00',
      '--limit',
      '1',
    ])
    expect(JSON.parse(moment.out).scans).toEqual([{ ...saved[2], activeDelta: -2 }])
    const subset = await cli([...args, '--since', '2026-02-02', '--limit', '3'])
    expect(JSON.parse(subset.out).scans).toEqual([
      { ...saved[2], activeDelta: -2 },
      { ...saved[3], activeDelta: -2 },
      { ...saved[4], activeDelta: -2 },
    ])
    const none = await cli([
      'history',
      '--output-dir',
      dir,
      '--project',
      'none',
      '--lang',
      'de',
      '--format',
      'markdown',
    ])
    expect(none.code).toBe(0)
    expect(none.out).toContain('Filter')
    expect(none.out).not.toContain('demo')
    const empty = await cli([...args, '--until', '2025-12-31'])
    expect(JSON.parse(empty.out).scans).toEqual([])
  })

  it.each([
    ['--since', '2026-02-29'],
    ['--until', '2026-01-01T12:00:00'],
    ['--since', '2026-02-02', '--until', '2026-02-01'],
    ['--scope', 'development'],
    ['--source', 'project'],
    ['--project', '   '],
  ])('validates history filters %s %s', async (...args) => {
    const result = await cli(['history', '--output-dir', await scratch(), ...args])
    expect(result.code).toBe(2)
    expect(result.err).toContain(args[0])
    expect(result.err).not.toContain('Unknown option')
  })

  it('is opt-in and stores no package list or advisory data', async () => {
    const output = await scratch()
    const args = ['scan', fixture('npm-vulnerable'), '--output-dir', output]
    await cli(args)
    expect(await readdir(output)).not.toContain('history')
    const result = await cli([...args, '--history', '--lang', 'de'])
    expect(result.code).toBe(0)
    const folder = join(output, 'history')
    const files = await readdir(folder)
    expect(files).toHaveLength(1)
    const raw = await readFile(join(folder, files[0] ?? ''), 'utf8')
    expect(raw).not.toMatch(/GHSA|CVE-|lodash|minimist|https:|node_modules/)
    expect(JSON.parse(raw).vulnerabilities.active).toBeGreaterThan(0)
    const html = await readFile(join(output, 'report.html'), 'utf8')
    expect(html).toContain('Scanverlauf')
    expect(html).toContain('trend-bar')
  })
  it('applies the limit after computing deltas and never treats offline as zero', async () => {
    const dir = await scratch()
    const args = ['scan', fixture('npm-vulnerable'), '--history', '--output-dir', dir]
    for (const day of [1, 2, 3]) {
      const result = await cli([
        ...args,
        '--timestamp',
        snapshot(day, 0).timestamp,
        ...(day === 2 ? ['--offline'] : []),
      ])
      expect(result.err).toBe('')
    }
    const result = await cli(['history', '--output-dir', dir, '--format', 'json', '--limit', '2'])
    expect(result.calls).toEqual([])
    expect(JSON.parse(result.out).scans).toMatchObject([
      { vulnerabilities: null, activeDelta: null },
      { activeDelta: 0 },
    ])
    const text = await cli(['history', '--output-dir', dir, '--lang', 'de'])
    expect(text.out).toContain('Mit Fix')
    expect(text.out).toContain('Aktiv offline (Δ —)')
    const md = await cli(['history', '--output-dir', dir, '--format', 'markdown'])
    expect(md.out).toContain('offline')
    expect((await cli(['history', '--limit', '0'])).code).toBe(2)
    await writeFile(join(dir, 'history', 'scan-broken.json'), '{')
    expect((await cli(['history', '--output-dir', dir])).code).toBe(2)
  })
})
