import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { buildBom, buildSpdx, readSbom, resolvePnpm, sliceWorkspace } from '../dist/index.js'

// Deterministic peer graphs, including cycles, conflicting snapshots and
// development-only roots. Follow the generated edges before looking at
// Cradle's result. The oracle never reads the serialized pnpm lockfile.
let state = 0x5e401077
const stats = { seed: state, cases: 0, scopes: 0, decisions: 0, edges: 0 }
const checkRoles = process.argv.includes('--roles')
// A separate sequence keeps every vertex and edge of the original control.
let roleState = 0x37534b19
const roles = {
  seed: roleState,
  optional: 0,
  mixed: 0,
  documents: 0,
  wrongKinds: 0,
  wrongOptional: 0,
  wrongCdx: 0,
  wrongSpdx: 0,
}
const optionalOnly = (c) => c.kinds.length === 1 && c.kinds[0] === 'optional'
function chooseOptional() {
  if (!checkRoles) return false
  roleState = (Math.imul(roleState, 1664525) + 1013904223) >>> 0
  return roleState % 5 < 2
}
const options = {
  timestamp: '2026-12-28T00:00:00Z',
  serialNumber: 'urn:uuid:11111111-2222-4333-8444-555555555555',
  specVersion: '1.6',
}
function checkDocuments(graph, expected) {
  for (const doc of [buildBom(graph, options), buildSpdx(graph, options)]) {
    const restored = readSbom(JSON.stringify(doc), { projectDir: dir, path: 'report.json' })
    assert.equal(restored.components.length, expected.size)
    for (const c of restored.components) {
      const kinds = expected.get(c.purl)
      if (optionalOnly(c) !== (kinds.size === 1 && kinds.has('optional'))) {
        if (doc.spdxVersion) roles.wrongSpdx++
        else roles.wrongCdx++
      }
    }
    roles.documents++
  }
}
function random(max) {
  state = (Math.imul(state, 1664525) + 1013904223) >>> 0
  return (state >>> 9) % max
}
const list = (n, fn) => Array.from({ length: n }, (_, i) => fn(i))
const write = (dir, file, data) => writeFileSync(join(dir, file), JSON.stringify(data))
const dir = mkdtempSync(join(tmpdir(), 'cradle-pnpm-oracle-'))
try {
  for (let round = 0; round < 240; round++) {
    const names = list(2 + random(7), (i) => `lib${i}`)
    const versions = list(2 + random(3), (i) => `1.${i}.0`)
    const members = list(2 + random(4), (i) => `member${i}`)
    const version = '1.0.0'
    const pick = (arr) => arr[random(arr.length)]
    const plain = (key) => key.split('(')[0]
    const dep = (name, ver) => `${name}@${version}(runtime@${ver})`
    const vertex = (name) => dep(name, pick(versions))
    const versionOf = (key) => key.slice(key.indexOf('@') + 1)
    const purl = (key) => `pkg:npm/${plain(key)}`
    const packages = {}
    const snapshots = {}
    const importers = { '.': {} }
    const allEdges = {}
    const optionalEdges = new Map()
    const memberDeps = {}
    for (const peer of versions) {
      const key = `runtime@${peer}`
      packages[key] = {}
      snapshots[key] = {}
      allEdges[key] = []
    }
    for (const name of names) {
      packages[`${name}@${version}`] = { peerDependencies: { runtime: '1' } }
      for (const v of versions) {
        const edges = new Map([['runtime', `runtime@${v}`]])
        const fanout = random(5)
        for (let i = 0; i < fanout; i++) {
          const next = pick(names)
          if (next !== name) edges.set(next, vertex(next))
        }
        const key = dep(name, v)
        allEdges[key] = [...edges.values()]
        const optional = new Set()
        optionalEdges.set(key, optional)
        const snapshot = { dependencies: {} }
        for (const [n, target] of edges) {
          if (n !== 'runtime' && chooseOptional()) {
            optional.add(target)
            snapshot.optionalDependencies ??= {}
            snapshot.optionalDependencies[n] = versionOf(target)
          } else snapshot.dependencies[n] = versionOf(target)
        }
        snapshots[key] = snapshot
      }
    }
    write(dir, 'package.json', { name: 'qa', private: true })
    for (const name of members) {
      const path = `apps/${name}`
      const spec = { name, version: '1.0.0' }
      mkdirSync(join(dir, path), { recursive: true })
      const meta = {}
      const assigned = { prod: [], dev: [], optional: new Set() }
      importers[path] = meta
      memberDeps[name] = assigned
      for (const n of names) {
        const group = pick(['prod', 'prod', 'dev', 'none'])
        if (group === 'none') continue
        const target = vertex(n)
        const isOptional = group === 'prod' && chooseOptional()
        if (isOptional) assigned.optional.add(target)
        const field =
          group === 'dev' ? 'devDependencies' : isOptional ? 'optionalDependencies' : 'dependencies'
        assigned[group].push(target)
        meta[field] ??= {}
        spec[field] ??= {}
        meta[field][n] = { specifier: version, version: versionOf(target) }
        spec[field][n] = version
      }
      write(dir, `${path}/package.json`, spec)
    }
    write(dir, 'pnpm-lock.yaml', { lockfileVersion: '9.0', importers, packages, snapshots })
    // Collapse by release only after walking the exact instances.
    function expected(roots, declarations = [], includeDev = false) {
      const reached = new Set(roots)
      const refs = new Set()
      const edges = new Map()
      const kinds = new Map()
      function record(target, kind) {
        const id = purl(target)
        if (!kinds.has(id)) kinds.set(id, new Set())
        kinds.get(id).add(kind)
      }
      for (const member of declarations) {
        for (const target of member.prod)
          record(target, member.optional.has(target) ? 'optional' : 'workspace')
        if (includeDev) for (const target of member.dev) record(target, 'dev')
      }
      for (const node of reached) {
        const id = purl(node)
        refs.add(id)
        if (!edges.has(id)) edges.set(id, new Set())
        for (const next of allEdges[node]) {
          reached.add(next)
          edges.get(id).add(purl(next))
          record(next, optionalEdges.get(node).has(next) ? 'optional' : 'prod')
        }
      }
      return { refs, edges, kinds }
    }
    for (const includeDev of [false, true]) {
      const union = Object.values(memberDeps)
      const prodRepo = expected(union.flatMap((input) => input.prod))
      const roots = (input) => (includeDev ? [...input.prod, ...input.dev] : input.prod)
      const allRepo = expected(union.flatMap(roots), union, includeDev)
      const scopes = Object.entries(memberDeps).map(([member, inputs]) => ({
        member,
        prod: expected(inputs.prod),
        selected: expected(roots(inputs), [inputs], includeDev),
      }))
      const graph = await resolvePnpm({ projectDir: dir, includeDev })
      assert.deepEqual(graph.notes, [])
      const projected = graph.components.filter((c) => !c.workspace)
      assert.deepEqual(projected.map((c) => c.purl).sort(), [...allRepo.refs].sort())
      for (const component of projected) {
        assert.equal(component.dev, !prodRepo.refs.has(component.purl))
        if (checkRoles)
          assert.deepEqual(component.kinds, [...allRepo.kinds.get(component.purl)].sort())
        assert.deepEqual(
          graph.edges.get(component.bomRef),
          [...allRepo.edges.get(component.purl)].sort(),
        )
      }
      for (const { member, prod, selected } of scopes) {
        const slice = sliceWorkspace(graph, member)
        assert.deepEqual(
          slice.components.map((c) => c.purl).sort(),
          [...selected.refs].sort(),
          `nodes ${[round, member, includeDev]}`,
        )
        for (const c of slice.components) {
          assert.equal(c.dev, !prod.refs.has(c.purl), `dev ${[round, member, c.purl]}`)
          if (checkRoles) {
            const kinds = selected.kinds.get(c.purl)
            if (!isDeepStrictEqual(c.kinds, [...kinds].sort())) roles.wrongKinds++
            if (optionalOnly(c) !== (kinds.size === 1 && kinds.has('optional')))
              roles.wrongOptional++
            if (kinds.has('optional')) {
              if (kinds.size > 1) roles.mixed++
              else roles.optional++
            }
          }
          const edges = [...selected.edges.get(c.purl)].sort()
          assert.deepEqual(slice.edges.get(c.bomRef), edges, `edges ${[round, member, c.purl]}`)
          stats.edges += edges.length
          stats.decisions++
        }
        if (checkRoles) checkDocuments(slice, selected.kinds)
        stats.scopes++
      }
    }
    stats.cases++
  }
  console.log(JSON.stringify(checkRoles ? { ...stats, roles } : stats))
  if (checkRoles)
    assert.equal(roles.wrongKinds + roles.wrongOptional + roles.wrongCdx + roles.wrongSpdx, 0)
} finally {
  rmSync(dir, { recursive: true, force: true })
}
