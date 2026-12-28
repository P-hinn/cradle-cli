// A failed candidate rule. The bundled bytes may identify a list without identifying its supplier.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bundle } from './bundlers.mjs'
import { json } from './fixture.mjs'
import { lab, out, repo, run } from './protocol.mjs'
import { digest } from './scoring.mjs'

const started = new Date().toISOString()
const source = () =>
  JSON.parse(
    execFileSync(process.execPath, [join(lab, 'chunks.mjs'), '--fingerprint'], {
      cwd: repo,
      encoding: 'utf8',
    }),
  )
const before = source()
const manifest = { name: 'data-origin-control', version: '1.0.0', private: true, dependencies: {} }
const names = ['catalogue-east', 'catalogue-west']
const releases = names.map((name) => `${name}@1.0.0`)
const inputs = {}
for (const file of [
  'data-origin.mjs',
  'bundlers.mjs',
  'worker.mjs',
  'protocol.mjs',
  'scoring.mjs',
  'fixture.mjs',
  'package-lock.json',
  '../../package-lock.json',
])
  inputs[file] = digest(await readFile(join(lab, file)))
const rows = []
const dir = await realpath(await mkdtemp(join(tmpdir(), 'cradle-data-origin-')))
const dist = join(dir, 'dist')

async function emit(bundler, minify, name, shared) {
  await rm(dist, { recursive: true, force: true })
  const code = `import catalogue from '${name}'; globalThis.received=catalogue;`
  await writeFile(join(dir, 'main.js'), code)
  const metadata = await bundle(bundler, dir, { external: [] }, { minify, maps: false })
  const output = await readFile(join(dist, 'main.js'))
  return {
    entry: digest(code),
    metadata,
    document: await readFile(join(dir, metadata)),
    sha256: digest(output),
    bytes: output.length,
    offset: output.indexOf(shared),
  }
}

function inspect(snapshot, record, expected) {
  const { decisions, sha256 } = run({ dir, metadata: [record.metadata] }, 'D+')
  assert.deepEqual(decisions.predicted, expected)
  assert.deepEqual(decisions.confirmed, [])
  assert.deepEqual(decisions.excluded, [])
  return {
    entry: snapshot.entry,
    sha256: snapshot.sha256,
    bytes: snapshot.bytes,
    offset: snapshot.offset,
    metadata: digest(record.document),
    analysis: sha256,
    ...decisions,
    // Counterfactual rule, never applied to the production decisions.
    hypothetical: snapshot.offset >= 0 ? decisions.predicted : [],
  }
}

async function experiment(local) {
  const second = local ? './generated.json' : names[1]
  const path = local
    ? join(dir, 'generated.json')
    : join(dir, 'node_modules', names[1], 'index.json')
  await rm(join(dir, 'node_modules'), { recursive: true, force: true })
  manifest.dependencies = {}
  const packages = { '': manifest }
  for (const name of local ? [names[0]] : names) {
    manifest.dependencies[name] = '1.0.0'
    const slot = `node_modules/${name}`
    packages[slot] = { name, version: '1.0.0', main: 'index.json' }
    await mkdir(join(dir, slot), { recursive: true })
    await json(join(dir, slot, 'package.json'), packages[slot])
  }
  await json(join(dir, 'package.json'), manifest)
  await json(join(dir, 'package-lock.json'), { lockfileVersion: 3, packages })
  // Both independent suppliers can generate the same public sequence.
  // Serialization differs on disk, but the array values match.
  for (const size of [64, 768]) {
    const shared = JSON.stringify(
      Array.from({ length: size }, (_, i) => `code-${String(i).padStart(6, '0')}`),
    )
    const disk = [JSON.stringify(JSON.parse(shared), null, 2), shared]
    await writeFile(join(dir, 'node_modules', names[0], 'index.json'), disk[0])
    await writeFile(path, disk[1])
    for (const bundler of ['esbuild', 'webpack'])
      for (const minify of [false, true]) {
        const a = await emit(bundler, minify, names[0], shared)
        const east = inspect(a, a, [releases[0]])
        const b = await emit(bundler, minify, second, shared)
        const alternate = inspect(b, b, local ? [] : [releases[1]])
        assert.equal(a.metadata, b.metadata)
        // Keep the new payload and substitute the previous build's real build record.
        await writeFile(join(dir, a.metadata), a.document)
        const stale = inspect(b, a, a.bytes === b.bytes ? [releases[0]] : [])
        const identical = a.sha256 === b.sha256
        if (identical) assert.equal(east.analysis, stale.analysis)
        rows.push({
          size,
          origins: disk.map((s) => digest(s)),
          second,
          bundler,
          minify,
          identical,
          east,
          alternate,
          stale,
        })
        console.log(size, second, bundler, minify, identical, east.offset, alternate.offset)
      }
  }
}

try {
  await experiment(false)
  await experiment(true)
  assert.deepEqual(source(), before)
  for (const second of [names[1], './generated.json'])
    assert.ok(rows.some((r) => r.second === second && r.identical && r.stale.hypothetical.length))
  await mkdir(out, { recursive: true })
  await json(join(out, 'data-origin.json'), {
    started,
    finished: new Date().toISOString(),
    node: process.version,
    arch: process.arch,
    platform: process.platform,
    source: before,
    inputs,
    releases,
    rows,
  })
} finally {
  await rm(dir, { recursive: true, force: true })
}
