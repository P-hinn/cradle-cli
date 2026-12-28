import assert from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'
import { buildBom, buildSpdx, diffSboms, readSbom } from '../dist/index.js'

// Compare frequencies of generated claims, without calling any Cradle
// reader or resolver to compute the expected categories. Each input uses
// independent reference IDs and an independent component order.
let seed = 0xdecafbad
const stats = { seed, pairs: 0, reordered: 0, components: 0, changes: 0 }
function next(limit) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  return (seed >>> 8) % limit
}

function shuffled(items) {
  for (let i = items.length - 1; i > 0; i--) {
    const j = next(i + 1)
    ;[items[i], items[j]] = [items[j], items[i]]
  }
  return items
}

function graph(copies) {
  const edges = new Map()
  const components = copies.map(([license, hash, role, edge], i) => {
    const bomRef = `copy:${i}:${next(10000)}`
    edges.set(bomRef, edge === 0 ? [] : [edge === 1 ? 'a' : 'b'])
    return {
      bomRef,
      name: 'lib',
      version: '1.0.0',
      purl: 'pkg:npm/lib@1.0.0',
      licenses: [{ kind: 'id', id: ['MIT', 'ISC'][license] }],
      hashes: [{ alg: 'SHA-256', content: String(hash).repeat(64) }],
      direct: role === 1,
      dev: role === 2,
    }
  })
  for (const name of ['a', 'b'])
    components.push({
      name,
      bomRef: name,
      purl: `pkg:npm/${name}@1.0.0`,
      version: '1.0.0',
      licenses: [],
      hashes: [],
      direct: true,
      dev: false,
    })
  return {
    root: { name: 'demo', version: '1' },
    notes: [],
    includeDev: true,
    components: shuffled(components),
    edges,
  }
}

const claims = [
  ['license', (row) => row[0]],
  ['integrity', (row) => row[1]],
  ['relationship', (row) => row[2] * 10 + row[3]],
]
for (let i = 0; i < 10000; i++) {
  const copies = Array.from({ length: 3 + next(10) }, () => [next(2), next(2), next(3), next(3)])
  const changed = shuffled(structuredClone(copies))
  if (i % 5 === 0) stats.reordered++
  else
    for (let j = next(4) + 1; j > 0; j--) {
      const field = next(4),
        row = changed[next(changed.length)]
      row[field] = (row[field] + 1) % (field < 2 ? 2 : 3)
    }

  const before = graph(copies),
    after = graph(changed)
  const expected = []
  for (const [kind, project] of claims) {
    if (copies.map(project).sort().join(';') !== changed.map(project).sort().join(';'))
      expected.push(kind)
  }
  for (const [a, b] of [
    [before, after],
    [after, before],
  ]) {
    assert.deepEqual(diffSboms(a, b).kinds, expected, `Pair ${i}, generator state ${seed}`)
  }
  stats.pairs++
  stats.components += before.components.length + after.components.length
  stats.changes += expected.length
}
// Materialize enough versions of one name to exceed V8's function
// argument limit. The regular copy test intentionally uses small graphs.
if (process.argv.includes('--large')) {
  const versions = 131072
  const small = graph([])
  const large = {
    ...small,
    components: [
      ...small.components,
      ...Array.from({ length: versions }, (_, index) => {
        const version = `1.0.${index}`
        const purl = `pkg:npm/lib@${version}`
        return {
          name: 'lib',
          version,
          purl,
          bomRef: purl,
          licenses: [],
          hashes: [],
          direct: true,
          dev: false,
        }
      }),
    ],
  }
  for (const [before, after, key] of [
    [small, large, 'added'],
    [large, small, 'removed'],
  ]) {
    const diff = diffSboms(before, after)
    assert.deepEqual(diff.kinds, [key])
    assert.equal(diff.unchanged, small.components.length)
    assert.equal(diff[key].length, versions)
    assert.equal(new Set(diff[key].map((c) => c.version)).size, versions)
  }
  stats.versions = versions
}

// Each two-bit value labels the edges of a single parent to x and y.
// The graph stays fixed. Only the optional labels may change.
if (process.argv.includes('--optional')) {
  const options = {
    timestamp: '2026-12-28T00:00:00Z',
    serialNumber: 'urn:uuid:11111111-2222-4333-8444-555555555555',
    specVersion: '1.7',
  }
  const read = (file) => readSbom(JSON.stringify(file), { projectDir: '.', path: 'input.json' })
  const names = ['x', 'y']
  const owners = ['product', 'first', 'second']
  function views(mask, repeated) {
    const roles = owners.map((_name, i) => (mask >> (i * 2)) & 3)
    const id = (name) => `id-${mask}-${name}`
    const pkg = (name) => ({
      'bom-ref': id(name),
      name,
      version: '1.0.0',
      purl: `pkg:npm/${name}@1.0.0`,
    })
    const graph = read({
      bomFormat: 'CycloneDX',
      metadata: { component: pkg(owners[0]) },
      components: [
        ...owners.slice(1).map((owner) => ({
          ...pkg(repeated ? 'parent' : owner),
          'bom-ref': id(owner),
        })),
        ...names.map((name, bit) => {
          const optional = owners.filter((_, i) => roles[i] & (1 << bit))
          return {
            ...pkg(name),
            ...(optional.length === owners.length
              ? { scope: 'optional' }
              : {
                  properties: optional.map((from) => ({
                    name: 'cradle:optionalFor',
                    value: id(from),
                  })),
                }),
          }
        }),
      ],
      dependencies: owners.map((name, i) => ({
        ref: id(name),
        dependsOn: (i ? names : [...names, ...owners.slice(1)]).map(id),
      })),
    })
    return { roles, cdx: read(buildBom(graph, options)), spdx: read(buildSpdx(graph, options)) }
  }
  const optional = { documents: 0, pairs: 0, different: 0, changed: 0, errors: 0 }
  for (const repeated of [false, true]) {
    const inputs = Array.from({ length: 64 }, (_, i) => views(i, repeated))
    optional.documents += 2 * inputs.length
    for (const a of inputs)
      for (const b of inputs) {
        const expected = names.filter((_, bit) => (a.roles[0] ^ b.roles[0]) & (1 << bit))
        if (repeated) {
          if (!isDeepStrictEqual(a.roles.slice(1).sort(), b.roles.slice(1).sort()))
            expected.push('parent')
        } else {
          for (const i of [1, 2]) if (a.roles[i] !== b.roles[i]) expected.push(owners[i])
        }
        const diff = diffSboms(a.cdx, b.spdx)
        const changed = diff.changed.map((entry) => entry.before.name).sort()
        if (
          !isDeepStrictEqual(changed, expected.sort()) ||
          !isDeepStrictEqual(diff.kinds, expected.length ? ['relationship'] : [])
        )
          optional.errors++
        optional.pairs++
        if (expected.length) optional.different++
        optional.changed += expected.length
      }
  }
  stats.optional = optional
}
console.log(JSON.stringify(stats))
if (stats.optional) assert.equal(stats.optional.errors, 0)
