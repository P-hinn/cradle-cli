import { describe, expect, it } from 'vitest'
import {
  buildBom,
  buildSpdx,
  diffFailures,
  diffSboms,
  readSbom,
  resolveNpm,
} from '../../src/index.js'
import { fixture } from '../support/fixtures.js'

const options = { projectDir: '.', path: 'input.json' }
const meta = {
  timestamp: '2026-11-01T00:00:00Z',
  serialNumber: 'urn:uuid:11111111-2222-4333-8444-555555555555',
}

function tree(versions: string[]) {
  return readSbom(
    JSON.stringify({
      bomFormat: 'CycloneDX',
      metadata: { component: { name: 'demo', version: '1', 'bom-ref': 'root' } },
      components: versions.map((version, i) => ({
        'bom-ref': String(i),
        name: 'lib',
        version,
        purl: `pkg:npm/lib@${version}`,
      })),
    }),
    options,
  )
}

describe('SBOM comparison', () => {
  it.each(['npm-basic', 'npm-workspaces', 'npm-duplicates', 'npm-edge-cases'])(
    'round-trips both formats for %s without inventing changes',
    async (name) => {
      const graph = await resolveNpm({ projectDir: fixture(name), includeDev: true })
      const a = readSbom(JSON.stringify(buildBom(graph, { ...meta, specVersion: '1.7' })), options)
      const b = readSbom(JSON.stringify(buildSpdx(graph, meta)), options)
      expect(b.includeDev).toBe(true)
      expect(b.components.length).toBe(graph.components.length)
      expect(diffSboms(a, b).kinds).toEqual([])
    },
  )
  it.each([
    ['1.0.0', '2.1.1', 'major'],
    ['0.1.0', '0.2.0', 'minor'],
    ['1.1.0', '1.1.1', 'patch'],
    ['2.0.0', '1.1.1', 'downgrade'],
    ['dev', 'next', 'version'],
    ['2.0.0-rc.1', '2.0.0', 'version'],
  ])('classifies %s → %s', (from, to, kind) => {
    const diff = diffSboms(tree(['3.0.0', from]), tree([to, '3.0.0']))
    expect(diff.unchanged).toBe(1)
    expect(diff.changed[0]?.kinds).toEqual([kind])
    expect(diffFailures(diff, 'any')).toEqual([kind])
    expect(diffFailures(diff, 'never')).toEqual([])
    expect(diffFailures(diff, 'added,removed')).toEqual([])
    expect(() => diffFailures(diff, 'typo')).toThrow('typo')
  })
  it('compares declared license terms across different SPDX groupings', () => {
    const graph = tree(['1.0.0'])
    graph.components[0]?.licenses.push(
      { kind: 'expression', expression: 'MIT OR ISC' },
      { kind: 'id', id: 'Apache-2.0' },
    )
    const spdx = readSbom(JSON.stringify(buildSpdx(graph, meta)), options)
    expect(diffSboms(graph, spdx).kinds).toEqual([])
    graph.components[0]?.licenses.splice(0, 2, {
      kind: 'expression',
      expression: 'MIT OR (ISC AND Apache-2.0)',
    })
    expect(diffSboms(graph, spdx).kinds).toEqual(['license'])
  })

  it('does not guess pairings between parallel versions', () => {
    const diff = diffSboms(tree(['1', '2', '3']), tree(['4', '3', '5']))
    expect(diff.changed).toEqual([])
    expect(diff.added.map((p) => p.version)).toEqual(['4', '5'])
    expect(diff.removed.map((p) => p.version)).toEqual(['1', '2'])
    expect(diff.unchanged).toBe(1)
  })
  it('tracks copies, hashes, licences and dependency edges', () => {
    const a = tree(['1', '1', '2'])
    const b = tree(['1', '2'])
    b.components[0]?.hashes.push({ alg: 'SHA-256', content: 'f'.repeat(64) })
    b.components[0]?.licenses.push({ kind: 'id', id: 'MIT' })
    b.edges.set('0', ['1'])
    expect(diffSboms(a, b).changed[0]?.kinds).toEqual([
      'integrity',
      'license',
      'copies',
      'relationship',
    ])
    expect(diffSboms(a, a).kinds).toEqual([])
  })
  it('keeps the identity of scoped packages in nested supplier documents', () => {
    const lib = { name: 'lib', purl: 'pkg:npm/%40team/lib@1.2.3' }
    const doc = {
      bomFormat: 'CycloneDX',
      metadata: { component: { name: 'app', components: [lib] } },
    }
    expect(readSbom(JSON.stringify(doc), options).components[0]).toMatchObject({
      name: '@team/lib',
      version: '1.2.3',
    })
    expect(() => readSbom(JSON.stringify({ ...doc, components: [lib] }), options)).toThrow(
      'Duplicate',
    )
    expect(() =>
      readSbom(JSON.stringify({ ...doc, components: [{ ...lib, version: '1.0.0' }] }), options),
    ).toThrow('Conflicting')
  })
  it('rejects packages carrying conflicting SPDX package URLs', () => {
    const doc = buildSpdx(tree(['1.0.0']), meta)
    doc.packages[1]?.externalRefs?.push({
      referenceCategory: 'PACKAGE-MANAGER',
      referenceType: 'purl',
      referenceLocator: 'pkg:npm/other@2',
    })
    expect(() => readSbom(JSON.stringify(doc), options)).toThrow('Conflicting package URLs')
  })

  it('accepts reverse SPDX edges, reports skipped ecosystems and rejects ambiguous roots', () => {
    const doc = {
      spdxVersion: 'SPDX-2.3',
      packages: [
        { SPDXID: 'app', name: 'app' },
        {
          SPDXID: 'lib',
          name: 'lib',
          externalRefs: [{ referenceType: 'purl', referenceLocator: 'pkg:npm/lib@1' }],
        },
        {
          SPDXID: 'py',
          name: 'py',
          externalRefs: [{ referenceType: 'purl', referenceLocator: 'pkg:pypi/py@1' }],
        },
      ],
      relationships: [
        {
          spdxElementId: 'app',
          relationshipType: 'DESCRIBED_BY',
          relatedSpdxElement: 'SPDXRef-DOCUMENT',
        },
        { spdxElementId: 'lib', relationshipType: 'DEPENDENCY_OF', relatedSpdxElement: 'app' },
      ],
    }
    const read = readSbom(JSON.stringify(doc), options)
    expect(read.components[0]?.direct).toBe(true)
    expect(diffFailures(diffSboms(read, read), 'incomplete')).toEqual(['incomplete'])
    expect(() => readSbom(JSON.stringify({ ...doc, documentDescribes: ['lib'] }), options)).toThrow(
      'exactly one',
    )
    expect(() => readSbom(JSON.stringify({ ...doc, spdxVersion: 'SPDX-3.0' }), options)).toThrow(
      'Unsupported',
    )
  })
})
