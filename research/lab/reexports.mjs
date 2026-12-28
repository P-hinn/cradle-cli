// Supplementary paired comparison. Keep the methodology, programs, oracle
// and archives of the original study unchanged. Only our own fixtures build.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { analyzeBuildWithSources, parseBuildAnalysis, resolveNpm } from '../../dist/index.js'
import { bundlers, prepare } from './cases.mjs'
import { json, read } from './fixture.mjs'
import { fingerprints, lab, out, projects, run } from './protocol.mjs'
import { aggregate, digest, score, unique } from './scoring.mjs'

// An unseen package name, a pure forwarding module, an implemented value
// alongside a re-export, and a dynamic chunk. This is a designed control.
const control = {
  name: 'forwarding-control',
  external: [],
  challenge: 'node_modules/mixed-entry/index.js',
  packages: [
    { name: 'paint-source', version: '4.1.0', direct: false, cjs: true, present: true },
    {
      name: '@sample/through',
      version: '1.2.0',
      dependencies: { 'paint-source': '4.1.0' },
      body: '/* public entry */ export { default as color } from "paint-source";',
      present: false,
    },
    { name: 'pattern-source', version: '1.0.1', direct: false, cjs: true, present: true },
    {
      name: 'mixed-entry',
      version: '2.0.0',
      dependencies: { 'pattern-source': '1.0.1' },
      imports: 'export { default as pattern } from "pattern-source";',
      present: true,
    },
    { name: 'later-shade', version: '0.1.2', present: true },
  ],
  entry: `import {color} from '@sample/through'
import {pattern, marker} from 'mixed-entry'
globalThis.colors=[color,pattern,marker,()=>import('later-shade').then(m=>m.marker)]`,
}

async function inputs({ dir, metadata }) {
  const graph = await resolveNpm({ projectDir: dir, includeDev: true })
  const artifacts = []
  for (const path of (await readdir(join(dir, 'dist'), { recursive: true })).sort()) {
    if (/\.js(?:\.map)?$/.test(path))
      artifacts.push({
        path: path.replaceAll('\\', '/'),
        content: await readFile(join(dir, 'dist', path)),
      })
  }
  return {
    graph,
    directory: 'dist',
    lockfile: 'package-lock.json',
    manifests: [{ path: 'package.json', manifest: await read(join(dir, 'package.json')) }],
    metadata: await Promise.all(
      metadata.map(async (path) => {
        const bytes = await readFile(join(dir, path))
        return { path, data: JSON.parse(bytes.toString('utf8')), sha256: digest(bytes) }
      }),
    ),
    artifacts,
  }
}

function decisions(analysis) {
  const ids = (test) =>
    unique(
      analysis.components.filter((c) => c.version && test(c)).map((c) => `${c.name}@${c.version}`),
    )
  return {
    predicted: ids((c) => c.state === 'BUILD_INCLUDED' || c.delivery === 'confirmed'),
    confirmed: ids((c) => c.delivery === 'confirmed'),
    excluded: ids((c) => c.delivery === 'excluded'),
    conflicts: ids((c) => c.conflicts.length),
    issues: unique(analysis.issues.map((i) => i.code)),
    closed: analysis.completeMetadata,
  }
}

async function pair(input) {
  const evaluate = async (reviewReexports) => {
    const analysis = await analyzeBuildWithSources({ ...input, reviewReexports })
    const raw = JSON.stringify(analysis)
    parseBuildAnalysis(raw)
    return { sha256: digest(raw), decisions: decisions(analysis) }
  }
  const before = await evaluate(false)
  const after = await evaluate(true)
  assert.deepEqual(await evaluate(true), after, 'Repeated review on fixed inputs')
  assert(after.decisions.confirmed.every((id) => before.decisions.confirmed.includes(id)))
  assert.deepEqual(after.decisions.excluded, before.decisions.excluded)
  return { before, after }
}

// A stale map can contain only the forwarding statement of a mixed module.
// Change that text in memory, leaving positions and generated JS untouched.
async function staleSource(input) {
  const inputCopy = { ...input, artifacts: [] }
  let edited = 0
  for (const file of input.artifacts) {
    if (!file.path.endsWith('.map')) {
      inputCopy.artifacts.push(file)
      continue
    }
    const map = JSON.parse(file.content.toString('utf8'))
    for (const [index, path] of map.sources.entries()) {
      if (!path.endsWith('node_modules/mixed-entry/index.js')) continue
      map.sourcesContent[index] = 'export { default as pattern } from "pattern-source";'
      edited++
    }
    inputCopy.artifacts.push({ path: file.path, content: JSON.stringify(map) })
  }
  assert.equal(edited, 1)
  return pair(inputCopy)
}

const started = new Date().toISOString()
await mkdir(out, { recursive: true })
const root = await mkdtemp(join(out, 'reexports-'))
process.chdir(root)
const hashes = await fingerprints()
const results = {
  started,
  node: process.version,
  arch: process.arch,
  platform: process.platform,
  ...hashes,
  experimentSha256: digest(await readFile(new URL(import.meta.url))),
  tools: (await read(join(lab, 'package.json'))).devDependencies,
  splits: {},
}
for (const split of ['development', 'validation', 'control']) {
  const fixtures = split === 'control' ? [control] : await projects(split)
  const rows = []
  const changes = []
  for (const fixture of fixtures)
    for (const name of bundlers) {
      const generated = await prepare(name, root, fixture)
      for (const entry of generated.cases) {
        const id = [fixture.name, name, entry.variant].join('/')
        const input = await inputs(entry)
        const { before, after } = await pair(input)
        const legacy = run(entry, 'D+')
        assert.equal(before.sha256, legacy.sha256, id)
        assert.deepEqual(before.decisions, legacy.decisions, id)
        rows.push({
          id,
          inputSha256: entry.inputSha256,
          before: score(entry.answer, before.decisions),
          after: score(entry.answer, after.decisions),
          hashes: [before.sha256, after.sha256],
        })
        if (!isDeepStrictEqual(before.decisions, after.decisions))
          changes.push({
            id,
            truth: entry.answer.truth,
            before: before.decisions,
            after: after.decisions,
          })
        if (split === 'control' && name === 'esbuild' && entry.variant === 'full') {
          const stale = await staleSource(input)
          results.staleMap = { id, truth: entry.answer.truth, ...stale }
        }
      }
    }
  const totals = (key) =>
    Object.fromEntries(
      Object.entries(aggregate(rows.map((r) => r[key]))).filter(
        ([k, v]) => v !== null && k !== 'samples',
      ),
    )
  results.splits[split] = {
    dataset: digest(JSON.stringify(fixtures)),
    rowsSha256: digest(JSON.stringify(rows)),
    before: totals('before'),
    after: totals('after'),
    changes,
  }
  console.log(split, rows.length, 'pairs', changes.length, 'changes')
}
assert.deepEqual(await fingerprints(), hashes)
results.finished = new Date().toISOString()
await json(join(out, 'reexports.json'), results)
