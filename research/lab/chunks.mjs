// Separate post-development sample. Keep the original study and its inputs
// frozen. Only the packages defined here are compiled, never their output.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { bundle } from './bundlers.mjs'
import { bundlers } from './cases.mjs'
import { chunkScores } from './chunk-scores.mjs'
import { makeFixture, oracle } from './fixture.mjs'
import { fingerprints, lab, methods, out, repetitions, repo, run } from './protocol.mjs'
import { digest, unique } from './scoring.mjs'

const source = (name, version, options = {}) => ({ name, version, present: true, ...options })
const fixtures = [
  {
    name: 'two-routes',
    external: ['transport'],
    packages: [
      source('@paths/pigment', '3.2.0', { direct: false }),
      ...['desk', 'bench'].map((name) =>
        source(name, '1.2.1', {
          dependencies: { '@paths/pigment': '3.2.0' },
          imports: 'import {marker as tint} from "@paths/pigment";',
          value: '[TOKEN,tint]',
        }),
      ),
      source('transport', '6.0.0', { present: false }),
      source('retired-route', '4.1.1', { present: false }),
    ],
    entry: `import {marker as wire} from 'transport'
import {marker as retired} from 'retired-route'
globalThis.work=[wire,()=>import('desk').then(m=>m.marker),()=>import('bench').then(m=>m.marker)]`,
  },
  {
    name: 'relay-chain',
    external: [],
    packages: [
      source('wet-core', '1.4.4', { direct: false, cjs: true }),
      source('@gallery/paint', '4.0.1', {
        direct: false,
        present: false,
        dependencies: { 'wet-core': '1.4.4' },
        body: 'export {default as pigment} from "wet-core";',
      }),
      source('brush-station', '5.1.0', {
        present: false,
        dependencies: { '@gallery/paint': '4.0.1' },
        body: '/* façade */ export * from "@gallery/paint";',
      }),
      source('glaze-core', '3.0.0', { direct: false, cjs: true }),
      source('mix-table', '3.5.0', {
        dependencies: { 'glaze-core': '3.0.0' },
        imports: 'export {default as glaze} from "glaze-core";',
      }),
      source('studio-tools', '1.1.0', { present: false, dev: true }),
    ],
    entry: `import {pigment} from 'brush-station'
globalThis.brush=[pigment,()=>import('mix-table').then(m=>[m.glaze,m.marker])]`,
  },
  {
    name: 'workspace-layers',
    external: [],
    packages: [
      source('@press/ink', '1.1.2', { direct: false }),
      source('@press/ink', '2.1.2', { direct: false, owner: 'reader' }),
      source('@press/ink', '3.1.2', { alias: 'ink-preview', present: false }),
      source('@press/notes', '1.0.0', {
        workspace: 'packages/notes',
        dependencies: { '@press/ink': '1.1.2' },
        imports: 'import {marker as layer} from "@press/ink";',
        value: '[TOKEN,layer]',
      }),
      source('reader', '2.0.0', {
        dependencies: { '@press/ink': '2.1.2' },
        imports: 'import {marker as layer} from "@press/ink";',
        value: '[TOKEN,layer]',
      }),
    ],
    entry: `import {marker} from '@press/notes'
import {marker as preview} from 'ink-preview'
globalThis.layers=[marker,()=>import('reader').then(m=>m.marker)]`,
  },
  {
    name: 'namespace-views',
    external: [],
    packages: [
      source('@archive/parts', '2.4.6', { direct: false }),
      source('@archive/view', '1.3.5', {
        present: false,
        dependencies: { '@archive/parts': '2.4.6' },
        body: 'export /* group */ * as kit from "@archive/parts";',
      }),
      source('catalog-source', '1.0.0', { direct: false, cjs: true }),
      source('catalog-adapter', '2.0.1', {
        present: false,
        dependencies: { 'catalog-source': '1.0.0' },
        body: 'import item from "catalog-source"; export {item as value};',
      }),
      source('spare-catalog', '7.0.0', { present: false }),
    ],
    entry: `import {kit} from '@archive/view'
globalThis.items=[kit.marker,()=>import('catalog-adapter').then(m=>m.value)]`,
  },
]

const strategy = [...methods, 'R']
async function stamp() {
  const sources = (await readdir(join(repo, 'src'), { recursive: true })).filter((f) =>
    f.endsWith('.ts'),
  )
  const files = [
    'chunks.mjs',
    'chunk-worker.mjs',
    'chunk-scores.mjs',
    'bundlers.mjs',
    'cases.mjs',
    'fixture.mjs',
    'scoring.mjs',
    'protocol.mjs',
    'worker.mjs',
    'package-lock.json',
  ]
  async function sum(root, names) {
    const hashes = []
    for (const name of names.map((n) => n.replaceAll('\\', '/')).sort())
      hashes.push([name, digest(await readFile(join(root, name)))])
    return digest(JSON.stringify(hashes))
  }
  return {
    engine: (await fingerprints()).engine,
    implementation: await sum(repo, ['package-lock.json', ...sources.map((f) => `src/${f}`)]),
    procedure: await sum(lab, files),
    design: digest(JSON.stringify(fixtures)),
  }
}

function measure(dir, metadata, id, mirror = false) {
  const args = [join(lab, 'chunk-worker.mjs'), dir, metadata, id]
  if (mirror) args.push('mirror')
  return JSON.parse(execFileSync(process.execPath, args, { encoding: 'utf8', timeout: 30000 }))
}

async function observe(dir, fixture, bundler, minify) {
  await makeFixture(dir, fixture)
  const metadata = await bundle(bundler, dir, fixture, { minify })
  const { candidates, truth, files } = await oracle(dir, fixture)
  assert(files.length > 1, 'Expected a split build')
  const indexes = (ids) =>
    ids.map((id) => {
      const index = candidates.indexOf(id)
      assert(index >= 0, `Unexpected identity ${id}`)
      return index
    })
  const inputs = []
  for (const name of files) {
    const content = await readFile(join(dir, 'dist', name))
    const found = candidates.filter((id) => content.includes(`payload_${digest(id).slice(0, 20)}`))
    inputs.push({
      path: name.replaceAll('\\', '/'),
      sha256: digest(content),
      truth: indexes(found),
    })
  }
  assert.deepEqual(unique(inputs.flatMap((f) => f.truth.map((i) => candidates[i]))), truth)
  const results = {}
  for (const id of strategy) {
    const all = Array.from({ length: repetitions }, () => measure(dir, metadata, id))
    const first = all[0]
    for (const trial of all) {
      assert.deepEqual(trial.files, first.files)
      assert.deepEqual(trial.decisions, first.decisions)
      assert.equal(trial.sha256, first.sha256)
    }
    if (id !== 'R') {
      const old = run({ dir, metadata: [metadata] }, id)
      assert.deepEqual(first.decisions, old.decisions)
      assert.equal(first.sha256, old.sha256)
    }
    if (id === 'R' || id === 'D+') {
      const mirror = measure(dir, metadata, id, true)
      assert.deepEqual(mirror.decisions, first.decisions)
      assert.deepEqual(mirror.files, first.files)
    }
    const report = first.decisions
    assert.deepEqual(report.excluded, [])
    const byPath = new Map(first.files.map((f) => [f.path, f]))
    const chunks =
      id === 'A'
        ? []
        : inputs.map((f) => {
            const row = byPath.get(f.path)
            assert(row)
            return [indexes(row.predicted), indexes(row.confirmed)]
          })
    results[id] = {
      sha256: first.sha256,
      samples: all.map((r) => [r.ms, r.maxRssKiB]),
      predicted: indexes(report.predicted),
      confirmed: indexes(report.confirmed),
      conflicts: indexes(report.conflicts),
      issues: report.issues,
      chunks,
    }
  }
  assert.deepEqual((await oracle(dir, fixture)).truth, truth)
  return { fixture: fixture.name, bundler, minify, candidates, files: inputs, results }
}

const hashes = await stamp()
if (process.argv[2] === '--fingerprint') {
  console.log(JSON.stringify(hashes))
} else {
  const started = new Date().toISOString()
  await mkdir(out, { recursive: true })
  const root = await mkdtemp(join(out, 'chunks-'))
  const rows = []
  try {
    for (const fixture of fixtures)
      for (const bundler of bundlers)
        for (const minify of [false, true]) {
          const dir = join(root, fixture.name, bundler, minify ? 'compact' : 'readable')
          console.log(fixture.name, bundler, minify)
          rows.push(await observe(dir, fixture, bundler, minify))
        }
    assert.deepEqual(await stamp(), hashes)
    const header = {
      started,
      finished: new Date().toISOString(),
      node: process.version,
      platform: process.platform,
      ...hashes,
      strategy,
      repetitions,
    }
    console.log(JSON.stringify(chunkScores({ run: header, cases: rows })))
    const lines = rows.map((row) => JSON.stringify(row)).join(',\n')
    await writeFile(
      join(out, 'chunks.json'),
      `{ "run": ${JSON.stringify(header)}, "cases": [\n${lines}\n] }\n`,
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
