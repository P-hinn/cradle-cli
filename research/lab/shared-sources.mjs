// Deliberately change attribution inputs, never the emitted script. Build only
// the controlled fixture below. Neither its entry point nor the output is run.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as current from '../../dist/index.js'
import { bundle } from './bundlers.mjs'
import { bundlers } from './cases.mjs'
import { json, makeFixture, read } from './fixture.mjs'
import { fingerprints, lab, out } from './protocol.mjs'
import { digest } from './scoring.mjs'

const started = new Date().toISOString()
const dist = process.argv[2]
assert(dist, 'Pass the dist directory of the installed cradle-cli@1.1.0 release.')
const { release } = await read(join(lab, '../qa/final-comparison.json'))
for (const [file, hash] of Object.entries(release))
  assert.equal(digest(await readFile(resolve(dist, file))), hash, file)
const before = await import(pathToFileURL(resolve(dist, 'index.js')).href)
const name = '@control/shared'
const bare = `node_modules/${name}/index.js`
const path = {
  genuine: `node_modules/issuer/${bare}`,
  partial: `virtual/${bare}`,
  incompatible: bare,
  indistinguishable: `node_modules/other/${bare}`,
}

function project(change, kind) {
  function library(version, owner) {
    const marker = change === version ? 'changed' : owner ? 'shared' : 'root'
    const literal = JSON.stringify(`marker_${marker}`)
    return {
      name,
      version,
      owner,
      direct: !owner,
      value: kind === 'literal' ? literal : `Object.freeze({entry:${literal}})`,
    }
  }
  function parent(owner, version) {
    return {
      name: owner,
      version: '1.0.0',
      dependencies: { [name]: version },
      body: `export {marker} from '${name}'`,
    }
  }
  return {
    name: 'control-shared',
    entry: "import {marker} from 'issuer';globalThis.control=marker",
    external: [],
    packages: [
      library('1.0.0'),
      parent('issuer', '2.0.0'),
      library('2.0.0', 'issuer'),
      parent('other', '3.0.0'),
      library('3.0.0', 'other'),
    ],
  }
}

async function compile(dir, bundler, minify, kind, change) {
  const fixture = project(change, kind)
  await mkdir(dir, { recursive: true })
  await makeFixture(dir, fixture)
  const metadata = await bundle(bundler, dir, fixture, { minify })
  const files = (await readdir(join(dir, 'dist'), { recursive: true })).filter((f) =>
    f.endsWith('.js'),
  )
  assert.equal(files.length, 1)
  const file = files[0].replaceAll('\\', '/')
  const content = await readFile(join(dir, 'dist', file), 'utf8')
  const observed = content.match(/marker_(?:root|shared|changed)/g)
  assert.deepEqual(observed, [change === '2.0.0' ? 'marker_changed' : 'marker_shared'])
  return { metadata, script: { path: file, content }, marker: observed[0] }
}

async function measure(dir, bundler, minify, kind) {
  const base = join(dir, 'base')
  const { metadata, script, marker } = await compile(base, bundler, minify, kind)
  const controls = { base: marker }
  for (const change of ['1.0.0', '2.0.0', '3.0.0'])
    controls[change] = (await compile(join(dir, change), bundler, minify, kind, change)).marker
  const hash = async (location) => digest(await readFile(join(base, location)))
  const shared = await hash(path.genuine)
  const other = await hash(path.incompatible)
  assert.equal(shared, await hash(path.indistinguishable))
  assert.notEqual(shared, other)
  const mapPath = `${script.path}.map`
  const original = await read(join(base, 'dist', mapPath))
  const source = original.sources.findIndex((s) => s?.endsWith(path.genuine))
  assert.notEqual(source, -1)
  assert.equal(digest(original.sourcesContent[source]), shared)
  const document = await read(join(base, metadata))
  const serialized = JSON.stringify(document)
  const replacements = serialized.split(path.genuine).length - 1
  const inputs = { none: [], original: [{ path: metadata, data: document }] }
  if (replacements)
    for (const kind of ['incompatible', 'indistinguishable']) {
      const wrong = serialized.replaceAll(path.genuine, path[kind])
      inputs[kind] = [{ path: metadata, data: JSON.parse(wrong) }]
    }
  const engines = await Promise.all(
    [before, current].map(async (api) => ({
      api,
      graph: await api.resolveNpm({ projectDir: base, includeDev: true }),
    })),
  )
  engines.push({ ...engines[1], review: true })
  const rows = []
  let originalSignals
  for (const [label, replacement] of Object.entries(path)) {
    const map = structuredClone(original)
    map.sources[source] = map.sources[source].slice(0, -path.genuine.length) + replacement
    const artifacts = [script, { path: mapPath, content: JSON.stringify(map) }]
    for (const [record, metadata] of Object.entries(inputs)) {
      const row = { map: label, metadata: record }
      for (const { api, graph, review } of engines) {
        const input = {
          graph,
          directory: 'dist',
          artifacts,
          metadata,
          lockfile: 'package-lock.json',
          ...(review ? { reviewVersions: true } : {}),
        }
        const snapshot = await api.analyzeBuildWithSources(input)
        const analysis = current.parseBuildAnalysis(JSON.stringify(snapshot))
        const versions = analysis.components.filter((c) => c.name === name)
        assert.equal(versions.length, 3)
        assert(!versions.some((c) => c.delivery === 'excluded'))
        const found = versions.filter((c) => c.delivery === 'confirmed').map((c) => c.version)
        assert(found.length <= 1)
        if (review) {
          row.reviewed = found[0] ?? null
          row.unsupported = analysis.issues.some((i) => i.code === 'uncorroborated-version')
          if (process.argv.includes('--check')) {
            if (row.reviewed) assert.equal(row.reviewed, row.after)
            if (record !== 'indistinguishable') assert.notEqual(row.reviewed, '3.0.0')
            if (record === 'none' || record === 'incompatible') assert.equal(row.reviewed, null)
          }
          continue
        }
        row[api === before ? 'before' : 'after'] = found[0] ?? null
        if (api === current) {
          if (label === 'genuine' && record === 'none')
            originalSignals = versions.flatMap((c) =>
              c.evidence
                .filter((e) => e.provider === 'sourcemap')
                .map((e) => [e.signal, e.positions ?? 0]),
            )
          row.conflict = analysis.issues.some((i) => i.code === 'source-version-conflict')
          if (process.argv.includes('--check')) {
            assert.notEqual(row.after, '1.0.0')
            if (label === 'genuine')
              assert.equal(
                row.after,
                originalSignals.some(([signal]) => signal === 'mapped') ? '2.0.0' : null,
              )
            if (label === 'partial' && record === 'none') assert.equal(row.after, null)
            if (label === 'incompatible' && originalSignals.some(([signal]) => signal === 'mapped'))
              assert(row.conflict)
          }
        }
      }
      rows.push(row)
    }
  }
  return {
    bundler,
    minify,
    kind,
    originalSignals,
    controls,
    script: digest(script.content),
    shared,
    other,
    replacements,
    rows,
  }
}

await mkdir(out, { recursive: true })
const root = await mkdtemp(join(out, 'source-versions-'))
const cwd = process.cwd()
const cases = []
try {
  process.chdir(root)
  for (const bundler of bundlers)
    for (const minify of [true, false])
      for (const kind of ['literal', 'object'])
        cases.push(await measure(join(root, bundler, String(minify), kind), bundler, minify, kind))
} finally {
  process.chdir(cwd)
  await rm(root, { recursive: true, force: true })
}
const rows = cases.flatMap((c) => c.rows)
const counts = (key) =>
  Object.fromEntries(
    ['1.0.0', '2.0.0', '3.0.0', null].map((v) => [
      v ?? 'open',
      rows.filter((r) => r[key] === v).length,
    ]),
  )
const summary = {
  builds: cases.length * 4,
  views: rows.length,
  before: counts('before'),
  after: counts('after'),
  reviewed: counts('reviewed'),
  conflicts: rows.filter((r) => r.conflict).length,
  unsupported: rows.filter((r) => r.unsupported).length,
}
await json(join(out, 'shared-sources.json'), {
  started,
  node: process.version,
  platform: process.platform,
  arch: process.arch,
  engine: (await fingerprints()).engine,
  release,
  procedure: digest(await readFile(new URL(import.meta.url))),
  lock: digest(await readFile(join(lab, 'package-lock.json'))),
  summary,
  cases,
})
console.log(JSON.stringify(summary))
