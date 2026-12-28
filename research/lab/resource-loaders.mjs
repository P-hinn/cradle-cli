// File loaders emit a resource plus JavaScript referring to it. Do not equate
// bytes contributed to the wrapper with an observation in the resource.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { build as bundle, version as esbuild } from 'esbuild'
import { version as vite, build as viteBuild } from 'vite'
import {
  analyzeBuild,
  analyzeBuildWithSources,
  parseBuildAnalysis,
  resolveNpm,
} from '../../dist/index.js'
import { json, makeFixture, read } from './fixture.mjs'
import { fingerprints, lab, out } from './protocol.mjs'
import { digest } from './scoring.mjs'

const started = new Date().toISOString()
const name = 'binary-dep'
const header = '0061736d01000000'
const binary = (value) =>
  Buffer.from(`${header}0105016000017f030201000a0601040041${value}0b`, 'hex')
const packageBytes = binary('2a')
const otherBytes = binary('2b')
const variants = ['package', 'app', 'changed-source', 'changed-output', 'empty', 'incomplete']

async function compile(dir, bundler, renamed, maps) {
  const dist = join(dir, 'dist')
  const input = join(dir, 'main.js')
  if (bundler === 'esbuild') {
    const built = await bundle({
      absWorkingDir: dir,
      entryPoints: ['main.js'],
      bundle: true,
      format: 'esm',
      metafile: true,
      outdir: dist,
      sourcemap: maps,
      minify: true,
      loader: { '.wasm': 'file' },
      assetNames: renamed ? 'static/renamed' : 'static/[name]-[hash]',
    })
    return built.metafile
  }
  await viteBuild({
    root: dir,
    configFile: false,
    envFile: false,
    publicDir: false,
    logLevel: 'error',
    build: {
      outDir: dist,
      manifest: true,
      sourcemap: maps,
      minify: true,
      assetsInlineLimit: 0,
      rolldownOptions: {
        input,
        output: { assetFileNames: renamed ? 'static/core.bin' : 'static/core.wasm' },
      },
    },
  })
  return read(join(dist, '.vite/manifest.json'))
}

async function sample(dir, bundler, renamed, maps, mode) {
  const path = mode === 'app' ? './codec.wasm' : `${name}/codec.wasm`
  await makeFixture(dir, {
    name: 'loader-sample',
    entry: `import resource from '${path}${bundler === 'vite' ? '?url' : ''}';globalThis.useResource=resource;`,
    packages: [{ name, version: '1.2.3' }],
  })
  const installed = join(dir, 'node_modules', name, 'codec.wasm')
  await writeFile(installed, mode === 'empty' ? Buffer.from(header, 'hex') : packageBytes)
  await writeFile(join(dir, 'codec.wasm'), otherBytes)
  const data = await compile(dir, bundler, renamed, maps)
  const dist = join(dir, 'dist')
  const artifacts = []
  for (const entry of (await readdir(dist, { recursive: true })).sort()) {
    const path = entry.replaceAll('\\', '/')
    if (!/\.(?:bin|wasm|js|map)$/.test(path)) continue
    const file = join(dist, path)
    if (/\.(?:wasm|bin)$/.test(path) && mode === 'changed-output') await writeFile(file, otherBytes)
    artifacts.push({ path, content: await readFile(file) })
  }
  assert.equal(artifacts.length, maps ? 3 : 2)
  const asset = artifacts.find((f) => /\.(?:wasm|bin)$/.test(f.path))
  const present = asset.content.equals(packageBytes)
  assert.equal(present, ['package', 'changed-source', 'incomplete'].includes(mode))
  if (mode === 'changed-source') await writeFile(installed, otherBytes)
  if (mode === 'incomplete') {
    if (bundler === 'vite') {
      const row = Object.values(data).find((r) => r.file === asset.path)
      delete row.src
    } else {
      const record = Object.values(data.outputs[`dist/${asset.path}`].inputs)[0]
      record.bytesInOutput--
    }
  }
  const graph = await resolveNpm({ projectDir: dir, includeDev: true })
  const input = {
    graph,
    artifacts,
    lockfile: 'package-lock.json',
    directory: 'dist',
    completeMetadata: true,
    metadata: [{ path: 'export.json', data }],
  }
  const row = {
    bundler,
    renamed,
    maps,
    mode,
    asset: asset.path,
    present,
    sha256: digest(asset.content),
  }
  for (const [key, analyze] of [
    ['plain', analyzeBuild],
    ['matched', analyzeBuildWithSources],
  ]) {
    const analysis = await analyze(input)
    parseBuildAnalysis(JSON.stringify(analysis))
    const component = analysis.components.find((c) => c.name === name)
    const copies = component.evidence.filter((e) => e.signal === 'copied').map((e) => e.artifact)
    row[key] = { state: component.state, copies, issues: analysis.issues.map((i) => i.code) }
    if (process.argv.includes('--check')) {
      const want = key === 'matched' && mode === 'package'
      assert.equal(component.state === 'ARTIFACT_CONFIRMED', want, JSON.stringify(row))
      assert.deepEqual(copies, want ? [asset.path] : [])
      assert.notEqual(component.state, 'EXCLUDED')
    }
  }
  return row
}

await mkdir(out, { recursive: true })
const root = await realpath(await mkdtemp(join(out, 'loaders-')))
const cases = []
try {
  for (const bundler of ['vite', 'esbuild'])
    for (const renamed of [false, true])
      for (const maps of [false, true])
        for (const mode of variants)
          cases.push(await sample(join(root, String(cases.length)), bundler, renamed, maps, mode))
} finally {
  await rm(root, { recursive: true, force: true })
}
const inputs = {}
for (const path of ['resource-loaders.mjs', 'fixture.mjs', 'package-lock.json'])
  inputs[path] = digest(await readFile(join(lab, path)))
await json(join(out, 'resource-loaders.json'), {
  started,
  node: process.version,
  platform: process.platform,
  arch: process.arch,
  engine: (await fingerprints()).engine,
  esbuild,
  vite,
  inputs,
  cases,
})
for (const bundler of ['vite', 'esbuild'])
  for (const key of ['plain', 'matched']) {
    const rows = cases.filter((r) => r.bundler === bundler)
    const confirmed = rows.filter((r) => r[key].state === 'ARTIFACT_CONFIRMED')
    console.log(bundler, key, rows.length, {
      correct: confirmed.filter((r) => r.present).length,
      wrong: confirmed.filter((r) => !r.present).length,
      excluded: rows.filter((r) => r[key].state === 'EXCLUDED').length,
    })
  }
