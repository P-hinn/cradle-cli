// Exhaust every non-empty subset of three peer installations. The expected
// decision comes from the chosen subset, independently of Cradle's graph.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildBom,
  buildSpdx,
  evaluateLicenses,
  readSbom,
  resolvePnpm,
  sliceWorkspace,
} from '../dist/index.js'

const options = {
  timestamp: '2026-01-01T00:00:00Z',
  serialNumber: 'urn:uuid:11111111-2222-4333-8444-555555555555',
}
const stats = {
  graphs: 0,
  views: 0,
  wrongDeclarations: 0,
  wrongObservations: 0,
  wrongPolicies: 0,
  missedDenials: 0,
  falseDenials: 0,
  documents: 0,
  wrongImports: 0,
  wrongImportedObservations: 0,
  wrongImportedPolicies: 0,
}
const licenses = ['MIT', 'Apache-2.0', null]
const policy = { deny: ['Apache-2.0'], unknown: 'warn' }
const peers = ['18.2.0', '18.3.0', '18.3.1']
const store = (root, location, data) => {
  mkdirSync(join(root, location), { recursive: true })
  writeFileSync(join(root, location, 'package.json'), JSON.stringify(data))
}

function fixture(dir, values, reverse) {
  store(dir, '.', { name: 'example', private: true })
  const importers = { '.': {} }
  const packages = { 'react-dom@18.2.0': { peerDependencies: { react: '^18.2.0' } } }
  const snapshots = {}
  for (const [i, peer] of peers.entries()) {
    const version = `18.2.0(react@${peer})`
    const shim = `wrapper-${i}@1.0.0`
    packages[`react@${peer}`] = {}
    snapshots[`react@${peer}`] = {}
    packages[shim] = {}
    snapshots[shim] = { dependencies: { 'react-dom': version } }
    snapshots[`react-dom@${version}`] = { dependencies: { react: peer } }
    if (values[i])
      store(dir, `node_modules/.pnpm/react-dom@18.2.0_react@${peer}/node_modules/react-dom`, {
        name: 'react-dom',
        version: '18.2.0',
        license: values[i],
      })
  }
  const views = new Map()
  for (let mask = 1; mask < 8; mask++) {
    const name = `w${mask}`
    const indices = [0, 1, 2].filter((i) => mask & (1 << i))
    views.set(
      name,
      indices.map((i) => values[i]),
    )
    const dependencies = Object.fromEntries(indices.map((i) => [`wrapper-${i}`, '1.0.0']))
    store(dir, name, { name, version: '1.0.0', dependencies })
    importers[name] = {
      dependencies: Object.fromEntries(
        Object.entries(dependencies).map(([key, version]) => [
          key,
          { specifier: version, version },
        ]),
      ),
    }
  }
  writeFileSync(
    join(dir, 'pnpm-lock.yaml'),
    JSON.stringify({
      lockfileVersion: '9.0',
      importers,
      packages,
      snapshots: reverse ? Object.fromEntries(Object.entries(snapshots).reverse()) : snapshots,
    }),
  )
  return views
}

const isTarget = (c) => c.name === 'react-dom'
function declaration(graph) {
  const targets = graph.components.filter(isTarget)
  assert.equal(targets.length, 1)
  const [pkg] = targets
  return pkg.licenseUnknown ? null : pkg.licenses[0]?.id
}
const entry = (graph) => evaluateLicenses(graph, policy).entries.find(isTarget)
function check(projectDir, scope, terms) {
  const common = new Set(terms).size === 1 ? terms[0] : null
  const expected = terms.includes('Apache-2.0') ? 'blocked' : common ? 'allowed' : 'review'
  const labels = [...new Set(terms.filter(Boolean))].sort()
  const missingTerms = (row) =>
    JSON.stringify(row.licenses) !== JSON.stringify(labels) ||
    Boolean(row.partial) !== (!common && labels.length > 0)
  const row = entry(scope)
  const actual = row.decision
  stats.views++
  if (declaration(scope) !== common) stats.wrongDeclarations++
  if (missingTerms(row)) stats.wrongObservations++
  if (actual !== expected) stats.wrongPolicies++
  if (actual !== 'blocked' && expected === 'blocked') stats.missedDenials++
  if (actual === 'blocked' && expected !== 'blocked') stats.falseDenials++
  for (const doc of [
    buildBom(scope, { ...options, specVersion: '1.6' }),
    buildBom(scope, { ...options, specVersion: '1.7' }),
    buildSpdx(scope, options),
  ]) {
    const imported = readSbom(JSON.stringify(doc), { projectDir, path: 'test.json' })
    stats.documents++
    if (declaration(imported) !== common) stats.wrongImports++
    const restored = entry(imported)
    if (missingTerms(restored)) stats.wrongImportedObservations++
    if (restored.decision !== expected) stats.wrongImportedPolicies++
  }
}

for (const reverse of [false, true])
  for (const a of licenses)
    for (const b of licenses)
      for (const c of licenses) {
        const projectDir = mkdtempSync(join(tmpdir(), 'cradle-peer-licenses-'))
        try {
          const views = fixture(projectDir, [a, b, c], reverse)
          const graph = await resolvePnpm({ projectDir, includeDev: false })
          assert.deepEqual(graph.notes, [])
          stats.graphs++
          for (const [member, terms] of views)
            check(projectDir, sliceWorkspace(graph, member), terms)
        } finally {
          rmSync(projectDir, { recursive: true, force: true })
        }
      }
console.log(JSON.stringify(stats))
assert.equal(stats.graphs, 54)
assert.equal(stats.views, 378)
assert.equal(stats.documents, 1134)
assert.equal(
  stats.wrongDeclarations +
    stats.wrongPolicies +
    stats.wrongImports +
    stats.wrongImportedPolicies +
    stats.wrongObservations +
    stats.wrongImportedObservations,
  0,
)
