import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { cli, scratch } from '../support/cli.js'
import { fixture } from '../support/fixtures.js'

describe('cradle diff', () => {
  it('gates only selected changes and never fetches anything', async () => {
    const dir = await scratch()
    const file = join(dir, 'sbom.cdx.json')
    const previous = join(dir, 'sbom.spdx.json')
    const scan = await cli([
      'scan',
      fixture('npm-basic'),
      '--output-dir',
      dir,
      '--offline',
      '--sbom-format',
      'both',
    ])
    expect(scan.err).toBe('')
    expect((await cli(['diff', previous, file, '--fail-on', 'any'])).code).toBe(0)
    const doc = JSON.parse(await readFile(file, 'utf8'))
    doc.components[0].licenses = [{ license: { name: '<img> | test' } }]
    await writeFile(file, JSON.stringify(doc))
    const result = await cli([
      'diff',
      previous,
      file,
      '--fail-on',
      'license,major',
      '--format',
      'json',
    ])
    expect(result.calls).toEqual([])
    expect(result.code).toBe(1)
    expect(JSON.parse(result.out).failures).toEqual(['license'])
    const md = await cli(['diff', previous, file, '--lang', 'de', '--format', 'markdown'])
    expect(md.code).toBe(0)
    expect(md.out).toContain('SBOM-Vergleich')
    expect(md.out).not.toContain('<img>')
    expect((await cli(['diff', previous, file, '--fail-on', 'anything'])).code).toBe(2)
    expect((await cli(['diff', previous, 'absent'])).code).toBe(2)
  })
  it('reads the previous scan before replacing it and embeds the diff', async () => {
    const dir = await scratch()
    const args = ['--output-dir', dir, '--offline', '--lang', 'de']
    await cli(['scan', fixture('npm-basic'), ...args])
    const result = await cli([
      'scan',
      fixture('npm-vulnerable'),
      ...args,
      '--compare',
      join(dir, 'sbom.cdx.json'),
    ])
    expect(result.code).toBe(0)
    expect(JSON.parse(await readFile(join(dir, 'diff.json'), 'utf8')).added.length).toBeGreaterThan(
      0,
    )
    expect(await readFile(join(dir, 'report.html'), 'utf8')).toContain('SBOM-Vergleich')
  })
  it('checks a frozen SPDX document with the production and dev graph intact', async () => {
    const dir = await scratch()
    await cli([
      'scan',
      fixture('npm-vulnerable'),
      '--output-dir',
      dir,
      '--include-dev',
      '--offline',
      '--sbom-format',
      'spdx',
    ])
    const result = await cli([
      'check',
      dir,
      '--from-sbom',
      join(dir, 'sbom.spdx.json'),
      '--format',
      'json',
    ])
    expect(result.code).toBe(1)
    expect(JSON.parse(result.out)).toMatchObject({ scope: 'all', status: 'failed' })
  })
})
