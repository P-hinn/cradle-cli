import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  analyzeBuild,
  buildBom,
  buildSpdx,
  npmPurl,
  readSbom,
  resolveNpm,
  verifyArtifact,
} from '../../src/index.js'
import { buildInput } from '../build/support.js'
import { cli, scratch } from '../support/cli.js'
import { validateBom, validateSpdx } from '../support/schema.js'

const options = { path: 'supplier.json', projectDir: '.' }
const metadata = {
  timestamp: '2026-02-01T10:00:00Z',
  serialNumber: 'urn:uuid:11111111-2222-4333-8444-555555555555',
}
const inventory = (...components: unknown[]) =>
  JSON.stringify({
    bomFormat: 'CycloneDX',
    specVersion: '1.6',
    version: 1,
    metadata: { component: { name: 'example', version: '1' } },
    components,
  })

describe('npm identities in external SBOMs', () => {
  it.each([
    ['widget', '1.0.0', 'pkg:npm/widget@1.0.1'],
    ['widget', '1.0.0', 'pkg:npm/Widget@1.0.0'],
    ['widget', '1.0.0', 'pkg:Npm/Widget@1.0.0'],
    ['widget', '1.0.0', 'pkg:npm/another@1.0.0'],
    ['@team/widget', '1.0.0', 'pkg:npm/%40other/widget@1.0.0'],
  ])('refuses competing product names or versions for %s@%s and %s', (name, version, purl) => {
    const doc = JSON.parse(inventory())
    doc.metadata.component = { name, version, purl }
    expect(() => readSbom(JSON.stringify(doc), options)).toThrow('Conflicting npm identity')
  })

  it.each(['pkg:npm/', 'pkg:NPM/', 'pkg:/npm/', 'pkg://Npm/', 'PKG:///npm/'])(
    'uses the exact scope and version on both sides of the graph with prefix %s',
    (prefix) => {
      const doc = JSON.parse(inventory({ name: 'Lib', purl: `${prefix}%40Team/Lib@4.1` }))
      doc.metadata.component = {
        'bom-ref': 'app',
        group: '@Team',
        name: 'App',
        purl: `${prefix}%40Team/App@1.0.1`,
      }
      const graph = readSbom(JSON.stringify(doc), options)
      expect(graph.root).toMatchObject({
        name: '@Team/App',
        version: '1.0.1',
        purl: 'pkg:npm/%40Team/App@1.0.1',
      })
      expect(graph.components).toMatchObject([
        { name: '@Team/Lib', version: '4.1', purl: 'pkg:npm/%40Team/Lib@4.1' },
      ])
      expect(graph.notes).toEqual([])
    },
  )

  it('keeps an application from another ecosystem as a product', () => {
    const doc = JSON.parse(inventory({ name: 'widget', purl: 'pkg:npm/widget@1' }))
    const root = {
      name: 'Example Suite',
      group: 'org.example',
      version: '3',
      purl: 'pkg:generic/example-suite@3',
    }
    doc.metadata.component = root
    const graph = readSbom(JSON.stringify(doc), options)
    expect(graph.root).toMatchObject({ name: root.name, version: root.version, purl: root.purl })
    expect(graph.components).toHaveLength(1)
  })

  it.each([
    { name: 7, purl: 'pkg:npm/lib@1' },
    { name: 'lib', group: 7, purl: 'pkg:npm/lib@1' },
    { name: 'lib', purl: 'pkg:npm/lib@1%00.0' },
    { purl: 'pkg:npm/lib%00@1' },
    { purl: 'pkg:npm/%40team%00/lib@1' },
    { purl: 'pkg:npm/widget@1 ' },
    { group: '@different', name: 'lib', purl: 'pkg:npm/%40team/lib@1' },
    { group: '@other', name: '@team/lib', purl: 'pkg:npm/%40team/lib@1' },
    { group: '@legacy', name: 'lib', purl: 'pkg:npm/lib@1' },
    { group: '@team', name: 'lib', purl: 'pkg:npm/%40Team/lib@1' },
    { name: 'lib', purl: 'pkg:npm/Lib@1' },
    { name: 'lib', version: '  ', purl: 'pkg:npm/lib' },
    { name: 'lib', version: ' 1', purl: 'pkg:npm/lib' },
    { name: 'lib', version: 2, purl: 'pkg:npm/lib@1' },
    { name: 'lib', purl: 'pkg:npm/department/lib@1' },
    { purl: 'pkg:npm/%40x/more/lib@1' },
    { purl: 'pkg:npm/%40team%20scope/lib@1' },
    { purl: 'pkg:npm/lib%20name@1' },
    { purl: 'pkg:npm/lib@%201' },
  ])('refuses conflicting or invalid release fields %j', (component) => {
    expect(() => readSbom(inventory(component), options)).toThrow(/npm (identity|purl)/)
  })

  it('distinguishes an explicit npm scope from a generic supplier group', () => {
    const read = readSbom(
      inventory(
        { group: '@Team', name: 'Lib', purl: 'pkg:npm/%40Team/Lib@1' },
        { group: 'org.vendor', name: 'lib', purl: 'pkg:npm/lib@1' },
        { name: '@team/lib', purl: 'pkg:npm/@team/lib@1' },
      ),
      options,
    )
    expect(read.components.map((c) => [c.name, c.purl]).sort()).toEqual([
      ['@Team/Lib', 'pkg:npm/%40Team/Lib@1'],
      ['@team/lib', 'pkg:npm/%40team/lib@1'],
      ['lib', 'pkg:npm/lib@1'],
    ])
  })

  it('preserves the case of supplier package URLs when there is no separate name', () => {
    const graph = readSbom(
      inventory({ purl: 'pkg:npm/Lib@1.2.3' }, { purl: 'pkg:npm/lib@1.2.3' }),
      options,
    )
    expect(graph.components.map((c) => c.name).sort()).toEqual(['Lib', 'lib'])
    expect(graph.components.map((c) => c.purl).sort()).toEqual([
      'pkg:npm/Lib@1.2.3',
      'pkg:npm/lib@1.2.3',
    ])
  })

  it('writes and reads both formats without conflating releases that differ in case', async () => {
    const projectDir = await scratch()
    const root = {
      name: 'UpperApp',
      version: '1.0.0',
      dependencies: { Lib: '1.0.0', lib: '1.0.0' },
    }
    await writeFile(join(projectDir, 'package.json'), JSON.stringify(root))
    await writeFile(
      join(projectDir, 'package-lock.json'),
      JSON.stringify({
        ...root,
        lockfileVersion: 3,
        packages: {
          '': root,
          'node_modules/Lib': { version: '1.0.0' },
          'node_modules/lib': { version: '1.0.0' },
        },
      }),
    )
    const graph = await resolveNpm({ projectDir, includeDev: false })
    expect(graph.root.purl).toBe('pkg:npm/UpperApp@1.0.0')
    expect(new Set(graph.components.map((c) => c.purl))).toEqual(
      new Set(['pkg:npm/Lib@1.0.0', 'pkg:npm/lib@1.0.0']),
    )
    const cdx = buildBom(graph, { ...metadata, specVersion: '1.6' })
    const spdx = buildSpdx(graph, metadata)
    expect(validateBom(cdx, '1.6').errors).toEqual([])
    expect(validateSpdx(spdx).errors).toEqual([])
    for (const doc of [cdx, spdx]) {
      const read = readSbom(JSON.stringify(doc), options)
      expect(read.components.map((c) => [c.name, c.purl]).sort()).toEqual([
        ['Lib', 'pkg:npm/Lib@1.0.0'],
        ['lib', 'pkg:npm/lib@1.0.0'],
      ])
    }
    // The v1 helper keeps its documented normalization for existing callers.
    expect(npmPurl('Lib', '1.0.0')).toBe('pkg:npm/lib@1.0.0')
  })

  it('never applies an exact requirement to another spelling', async () => {
    const input = await buildInput()
    const result = verifyArtifact(analyzeBuild(input), input.artifacts, {
      requireConfirmed: ['pkg:npm/ms@2.1.3', 'pkg:npm/MS@2.1.3'],
    })
    expect(result.requirements).toMatchObject([
      { purl: 'pkg:npm/ms@2.1.3', status: 'met' },
      { purl: 'pkg:npm/MS@2.1.3', status: 'missing', matches: [] },
    ])
  })

  it('refuses contradictory group data before advisory lookup', async () => {
    const dir = await scratch()
    const file = join(dir, 'supplier.cdx.json')
    await writeFile(
      file,
      inventory({ name: 'lib', group: '@unrelated', purl: 'pkg:npm/%40team/lib@1.0.0' }),
    )
    const result = await cli(['check', dir, '--from-sbom', file])
    expect(result.calls).toEqual([])
    expect(result.code).toBe(2)
    expect(result.err).toContain('Conflicting npm identity')
  })
})
