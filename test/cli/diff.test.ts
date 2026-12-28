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

it('explains changed checksums, directness and dependencies in both directions', async () => {
  const dir = await scratch()
  const file = async (switched: boolean) => {
    const target = join(dir, switched ? 'next.json' : 'before.json')
    const child = switched ? 'a' : 'b'
    await writeFile(
      target,
      JSON.stringify({
        bomFormat: 'CycloneDX',
        metadata: { component: { name: 'demo', version: '1', 'bom-ref': 'root' } },
        components: ['app', 'a', 'b'].map((name) => ({
          name,
          version: '1.0.0',
          purl: `pkg:npm/${name}@1.0.0`,
          'bom-ref': name,
          ...(name === 'app'
            ? {
                properties: [
                  { name: 'cradle:workspace', value: 'true' },
                  { name: 'cradle:devDependency', value: child },
                  { name: 'cradle:dev', value: String(switched) },
                ],
                hashes: [{ alg: 'SHA-256', content: (switched ? 'f' : 'e').repeat(64) }],
              }
            : {}),
        })),
        dependencies: [
          { ref: 'root', dependsOn: switched ? ['app'] : ['a'] },
          { ref: 'app', dependsOn: [child] },
        ],
      }),
    )
    return target
  }
  const a = await file(false),
    b = await file(true)
  const gate = ['--fail-on', 'integrity,relationship']
  const result = await cli(['diff', a, b, ...gate, '--format', 'markdown'])
  expect(result.code).toBe(1)
  for (const item of [
    'Review hashes',
    'now direct',
    'development only',
    '− dev pkg:npm/b@1.0.0',
    '+ dev pkg:npm/a@1.0.0',
    '+ pkg:npm/a@1.0.0',
  ])
    expect(result.out).toContain(item)
  const reverse = await cli(['diff', b, a, ...gate, '--lang', 'de'])
  for (const item of ['Prüfsummen', 'jetzt transitiv', 'jetzt Produktion', '− dev pkg:npm/a@1.0.0'])
    expect(reverse.out).toContain(item)
  expect(reverse.code).toBe(result.code)
})
