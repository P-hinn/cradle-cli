import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildBom, buildSpdx, diffSboms, readSbom } from '../../src/index.js'
import { cli, scratch } from '../support/cli.js'

const meta = {
  timestamp: '2026-11-01T00:00:00Z',
  serialNumber: 'urn:uuid:11111111-2222-4333-8444-555555555555',
}
const read = (file: unknown) =>
  readSbom(JSON.stringify(file), { projectDir: '.', path: 'input.json' })
const pkg = (name: string, ref = name) => ({
  'bom-ref': ref,
  version: '1.0.0',
  name,
  purl: `pkg:npm/${name}@1.0.0`,
})
function catalogue(parents: string[], optional: string[], flat = false, copies = false) {
  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.6',
    metadata: { component: pkg('product') },
    components: [
      ...parents.filter((p) => p !== 'product').map((p) => pkg(copies ? 'consumer' : p, p)),
      {
        ...pkg('lib'),
        scope: optional.includes('*') ? 'optional' : 'required',
        properties: optional
          .filter((p) => p !== '*')
          .map((value) => ({ name: 'cradle:optionalFor', value })),
      },
    ],
    dependencies: flat ? [] : parents.map((ref) => ({ ref, dependsOn: ['lib'] })),
  }
}
function convert(data: unknown, format: string) {
  const graph = read(data)
  return read(
    format === 'spdx' ? buildSpdx(graph, meta) : buildBom(graph, { ...meta, specVersion: '1.7' }),
  )
}

describe('optional relationships in SBOM differences', () => {
  it.each(['spdx', 'cdx'])('preserves flat and direct optional declarations in %s', (format) => {
    for (const flat of [false, true]) {
      const first = catalogue(['product'], ['*'], flat)
      const second = catalogue(['product'], [], flat)
      const a = convert(first, format)
      const b = convert(second, format)
      expect(a.components[0]?.kinds).toEqual(['optional'])
      expect(a.components[0]?.direct).toBe(!flat)
      expect(diffSboms(a, read(first)).kinds).toEqual([])
      const diff = diffSboms(a, b)
      expect(diff.kinds).toEqual(['relationship'])
      expect(diff.changed).toMatchObject([{ before: { name: 'lib', optional: true } }])
      expect(diff.changed[0]?.after).not.toHaveProperty('optional')
      expect(diffSboms(b, a).kinds).toEqual(['relationship'])
    }
  })

  it('distinguishes the root from a second parent of the same release', () => {
    const parents = ['product', 'plugin']
    const a = read(catalogue(parents, ['product']))
    const b = convert(catalogue(parents, ['plugin']), 'spdx')
    expect(diffSboms(a, b).changed).toMatchObject([
      { before: { name: 'lib', optional: true }, kinds: ['relationship'] },
      {
        after: { name: 'plugin', optionalDependencies: [pkg('lib').purl] },
        kinds: ['relationship'],
      },
    ])
    expect(diffSboms(a, convert(catalogue(parents, ['product']), 'spdx')).kinds).toEqual([])
  })

  it('compares edges at the declaring package and ignores supplier reference renames', () => {
    const a = read(catalogue(['first'], ['*']))
    const b = read(catalogue(['first'], []))
    const result = diffSboms(a, b)
    expect(result.unchanged).toBe(1)
    expect(result.changed).toMatchObject([
      {
        before: { name: 'first', optionalDependencies: [pkg('lib').purl] },
        kinds: ['relationship'],
      },
    ])
    expect(result.changed[0]?.after).not.toHaveProperty('optionalDependencies')
    const renamed = catalogue(['newId'], ['*'])
    renamed.components[0] = pkg('first', 'newId')
    expect(diffSboms(a, read(renamed)).kinds).toEqual([])
  })

  it('counts changed optional relationships across copies with equal aggregate dependencies', () => {
    const parents = ['one', 'two', 'three']
    const graph = (...optional: string[]) => read(catalogue(parents, optional, false, true))
    const a = graph('two', 'three')
    const b = graph('one')
    const result = diffSboms(a, b)
    expect(result.changed).toMatchObject([
      {
        before: { name: 'consumer', optionalDependencies: [pkg('lib').purl] },
        after: { name: 'consumer', optionalDependencies: [pkg('lib').purl] },
        kinds: ['relationship'],
      },
    ])
    expect(result.changed[0]?.before.variants).toHaveLength(2)
    expect(diffSboms(a, graph('one', 'three')).kinds).toEqual([])
    expect(diffSboms(b, graph('two')).kinds).toEqual([])
  })

  it('ignores a parent annotation without a corresponding dependency edge', () => {
    const parents = ['first', 'second']
    expect(
      diffSboms(read(catalogue(parents, ['missing'])), read(catalogue(parents, []))).kinds,
    ).toEqual([])
  })

  it('tracks direct optional copies even if one of the other copies is still required', () => {
    const graph = (count: number) => {
      const parts = catalogue(['product'], [])
      return read({
        ...parts,
        components: ['a', 'b', 'c'].map((ref, i) => ({
          ...pkg('lib', ref),
          scope: i < count ? 'optional' : 'required',
        })),
        dependencies: [{ ref: 'product', dependsOn: ['a', 'b', 'c'] }],
      })
    }
    const diff = diffSboms(graph(1), graph(2))
    expect(diff.changed).toMatchObject([
      { before: { optional: true }, after: { optional: true }, kinds: ['relationship'] },
    ])
    expect(diff.changed[0]?.after.variants?.find((v) => v.optional)?.copies).toBe(2)
    expect(diffSboms(graph(1), graph(1)).kinds).toEqual([])
  })

  it('reports the change from an archived SPDX scan to a current lockfile in JSON and HTML', async () => {
    const dir = await scratch()
    const snapshot = join(dir, '.cradle', 'sbom.spdx.json')
    for (const field of ['optionalDependencies', 'dependencies']) {
      const root = { name: 'product', version: '1.0.0', [field]: { lib: '1.0.0' } }
      const packages = { '': root, 'node_modules/lib': { version: '1.0.0' } }
      await writeFile(join(dir, 'package.json'), JSON.stringify(root))
      await writeFile(
        join(dir, 'package-lock.json'),
        JSON.stringify({ lockfileVersion: 3, packages }),
      )
      const flags = field === 'dependencies' ? ['--compare', snapshot] : []
      const report = await cli(['scan', dir, '--offline', '--sbom-format', 'both', ...flags])
      expect(report.code, report.err).toBe(0)
    }
    const diff = JSON.parse(await readFile(join(dir, '.cradle', 'diff.json'), 'utf8'))
    expect(diff.changed).toMatchObject([{ before: { optional: true }, kinds: ['relationship'] }])
    expect(await readFile(join(dir, '.cradle', 'report.html'), 'utf8')).toContain(
      'no longer marked optional',
    )
  })

  it('describes a changed distribution even when both sets of edges are unchanged', async () => {
    const dir = await scratch()
    const a = join(dir, 'a.json')
    const b = join(dir, 'b.json')
    const parents = ['a', 'b', 'c']
    await writeFile(a, JSON.stringify(catalogue(parents, ['a'], false, true)))
    await writeFile(b, JSON.stringify(catalogue(parents, ['b', 'c'], false, true)))
    const diff = await cli(['diff', a, b, '--format', 'markdown'])
    expect(diff.code, diff.err).toBe(0)
    expect(diff.out).toContain('Dependencies or scope changed across copies')
  })

  it('blocks a cross-format CI gate and explains the changed relationships', async () => {
    const dir = await scratch()
    const before = join(dir, 'first.json')
    const after = join(dir, 'second.json')
    const parents = ['product', 'plugin']
    await writeFile(before, JSON.stringify(catalogue(parents, ['product'])))
    await writeFile(after, JSON.stringify(buildSpdx(read(catalogue(parents, ['plugin'])), meta)))
    const args = ['diff', before, after, '--fail-on', 'relationship']
    const json = await cli([...args, '--format', 'json'])
    expect(json.code, json.err).toBe(1)
    expect(JSON.parse(json.out)).toMatchObject({ failures: ['relationship'] })
    const text = await cli([...args, '--format', 'markdown'])
    expect(text.code).toBe(1)
    expect(text.out).toContain('no longer marked optional')
    expect(text.out).toContain('+ optional pkg:npm/lib@1.0.0')
    const reverse = await cli(['diff', after, before, '--lang', 'de', '--format', 'markdown'])
    expect(reverse.code).toBe(0)
    expect(reverse.out).toContain('jetzt als optional markiert')
    expect(reverse.out).toContain('− optional pkg:npm/lib@1.0.0')
  })
})
