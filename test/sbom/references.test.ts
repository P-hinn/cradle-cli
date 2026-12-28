import { describe, expect, it } from 'vitest'
import { analyzeBuild, readCycloneDx, readSbom, sbomQuality } from '../../src/index.js'
import { buildInput } from '../build/support.js'

const options = { path: 'input.json', projectDir: '.' }
const root = { name: 'app', 'bom-ref': 'app' }
const lib = { name: 'lib', 'bom-ref': 'lib', purl: 'pkg:npm/lib@1' }
const cdx = (changes: object = {}) =>
  JSON.stringify({
    bomFormat: 'CycloneDX',
    specVersion: '1.6',
    version: 1,
    metadata: { component: root },
    components: [lib],
    dependencies: [{ ref: 'app', dependsOn: ['lib'] }],
    ...changes,
  })
const spdx = {
  spdxVersion: 'SPDX-2.3',
  SPDXID: 'SPDXRef-DOCUMENT',
  documentDescribes: ['app'],
  packages: [{ SPDXID: 'app', name: 'app' }],
}

describe('unambiguous SBOM references', () => {
  it.each([readSbom, readCycloneDx])('refuses competing format declarations in %o', (read) => {
    expect(() => read(cdx(spdx), options)).toThrow(/both CycloneDX and SPDX/)
  })

  it.each([
    { SPDXID: 'app' },
    { SPDXID: '' },
    { SPDXID: 0 },
    { SPDXID: null },
    { documentDescribes: 'app' },
    { documentDescribes: ['app', 1] },
    { relationships: [{ spdxElementId: 'app', relatedSpdxElement: true }] },
    {
      packages: [
        { SPDXID: 'app', name: 'app' },
        { SPDXID: 'app', name: 'second' },
      ],
    },
    { packages: [{ name: 'app' }] },
    {
      packages: [
        { SPDXID: 'app', name: 'app' },
        { SPDXID: '  ', name: 'second' },
      ],
    },
    { packages: [{ SPDXID: 'app', name: 'app', externalRefs: [{ referenceType: 'purl' }] }] },
  ])('refuses invalid document and package identifiers %#', (changes) => {
    expect(() => readSbom(JSON.stringify({ ...spdx, ...changes }), options)).toThrow(
      /SPDXID|documentDescribes|relationship|package URL/i,
    )
  })

  it.each([
    { metadata: { component: { ...root, 'bom-ref': '' } } },
    { metadata: { component: { ...root, purl: false } } },
    { metadata: { component: { ...root, version: 0 } } },
    { components: [{ ...lib, 'bom-ref': 1 }] },
    { components: [{ ...lib, 'bom-ref': ' ' }] },
    { components: [{ ...lib, purl: 1 }] },
    { dependencies: [{ ref: '', dependsOn: ['lib'] }] },
    { dependencies: [{ ref: 'app', dependsOn: [''] }] },
  ])('refuses malformed CycloneDX identity fields %#', (changes) => {
    expect(() => readSbom(cdx(changes), options)).toThrow(/reference|identity|package URL/i)
  })

  it('does not equate missing product versions with a release numbered 0.0.0', async () => {
    const analysis = analyzeBuild(await buildInput())
    analysis.project = { name: 'app', version: '0.0.0' }
    for (const raw of [cdx(), JSON.stringify(spdx)]) {
      expect(readSbom(raw, options).root.version).toBe('0.0.0')
      const review = sbomQuality(raw, analysis)
      expect(review.comparison?.projectMatches).toBe(false)
    }
    for (const fields of [{ version: '0.0.0' }, { purl: 'pkg:npm/app@0.0.0' }]) {
      const raw = cdx({ metadata: { component: { ...root, ...fields } } })
      expect(sbomQuality(raw, analysis).comparison?.projectMatches).toBe(true)
    }
  })

  it('retains explicit references and reports dangling ones even behind a skipped component', () => {
    const raw = cdx({
      components: [lib, { name: 'other', 'bom-ref': 'other', purl: 'pkg:pypi/other@1' }],
      dependencies: [
        { ref: 'app', dependsOn: ['lib', 'other'] },
        { ref: 'other', dependsOn: ['missing', 'lib'] },
        { ref: 'outside', dependsOn: ['another-missing'] },
      ],
    })
    const graph = readSbom(raw, options)
    expect(graph.edges.get('app')).toEqual(['lib'])
    expect(graph.notes.map((note) => note.subject).sort()).toEqual([
      'another-missing',
      'missing',
      'other',
      'outside',
    ])
  })
})
