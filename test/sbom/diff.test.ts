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

describe('same-version copies in an SBOM comparison', () => {
  function copies(split: number, count = 3) {
    const graph = tree([...Array<string>(count).fill('1.0.0'), '2.0.0', '3.0.0'])
    for (const [index, c] of graph.components.slice(0, count).entries()) {
      const first = index < split
      c.licenses = [{ kind: 'id', id: first ? 'MIT' : 'ISC' }]
      c.hashes = [{ alg: 'SHA-256', content: (first ? '1' : '2').repeat(64) }]
      c.direct = first
      c.dev = !first
      graph.edges.set(c.bomRef, [String(first ? count : count + 1)])
    }
    return graph
  }

  it('detects changed frequencies even if every aggregate set and the total count are identical', () => {
    const a = copies(1),
      b = copies(2)
    const result = diffSboms(a, b)
    expect(result.kinds).toEqual(['license', 'integrity', 'relationship'])
    expect(result.changed).toHaveLength(1)
    const change = result.changed[0]
    expect(change?.before.copies).toBe(3)
    expect(change?.before.hashes).toEqual(change?.after.hashes)
    expect(change?.before.licenses).toEqual(change?.after.licenses)
    expect(change?.before.variants?.find((v) => v.direct)?.copies).toBe(1)
    expect(change?.after.variants?.find((v) => v.direct)?.copies).toBe(2)
    expect(diffFailures(result, 'integrity')).toEqual(['integrity'])
  })

  it('distinguishes per-copy license, checksum and relationship changes', () => {
    const a = copies(1),
      b = copies(1)
    const first = b.components[0],
      second = b.components[1]
    if (!first || !second) throw new Error('test setup')
    second.hashes = first.hashes
    expect(diffSboms(a, b).kinds).toEqual(['integrity'])
    second.licenses = first.licenses
    expect(diffSboms(a, b).kinds).toEqual(['license', 'integrity'])
    second.dev = false
    expect(diffSboms(a, b).kinds).toEqual(['license', 'integrity', 'relationship'])
  })

  it('distinguishes joint and separate claims even at the same frequency per digest', () => {
    const a = copies(2),
      b = copies(2)
    const first = b.components[0],
      second = b.components[1],
      third = b.components[2]
    if (!first || !second || !third) throw new Error('test setup')
    // Both documents contain the same individual hash frequencies, grouped differently.
    const extra = { alg: 'SHA-384' as const, content: '3'.repeat(96) }
    a.components[0]?.hashes.push(extra)
    a.components[1]?.hashes.push(extra)
    first.hashes.push(extra)
    third.hashes.push(extra)
    expect(diffSboms(a, b).kinds).toEqual(['integrity'])
  })

  it('ignores order and does not invent a hash change when the only change is copy count', () => {
    const a = copies(1)
    const b = copies(1)
    b.components.reverse()
    expect(diffSboms(a, b).kinds).toEqual([])
    expect(diffSboms(a, copies(1, 4)).kinds).toEqual(['copies'])
    expect(diffSboms(copies(2, 2), copies(3, 3)).changed[0]?.before.variants).toBeUndefined()
    const delta = diffSboms(a, copies(2))
    expect(diffSboms(b, copies(2))).toEqual(delta)
    expect(diffSboms(a, b).kinds).toEqual([])
  })
})
