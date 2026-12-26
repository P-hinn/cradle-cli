import { readdir, readFile, writeFile } from 'node:fs/promises'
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
