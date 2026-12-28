// Only build controlled fixtures. No generated JavaScript or Wasm is executed.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { rollup, VERSION as rollupVersion } from 'rollup'
import webpack from 'webpack'
import {
  analyzeBuild,
  analyzeBuildWithSources,
  parseBuildAnalysis,
  resolveNpm,
} from '../../dist/index.js'
import { json, makeFixture } from './fixture.mjs'
import { fingerprints, lab, out } from './protocol.mjs'
import { digest } from './scoring.mjs'

const started = new Date().toISOString()
const name = 'external-lib'
const resources = [
  ['js', 'worker'],
  ['js', 'worker.bin'],
  ['css', 'theme'],
  ['wasm', 'codec.wasm'],
  ['wasm', 'codec.bin'],
  ['wasm', 'codec'],
]
const modes = ['package', 'anonymous', 'app', 'wrong', 'stale', 'placeholder']

function bytes(type, origin) {
  const value = origin === 'package' ? 42 : 43
  if (type === 'wasm') {
    // One function returning a constant. The control is the empty module.
    const empty = '0061736d01000000'
    const body = `0105016000017f030201000a0601040041${value.toString(16)}0b`
    const module = Buffer.from(origin === 'placeholder' ? empty : empty + body, 'hex')
    assert.ok(WebAssembly.validate(module))
    return module
  }
  if (origin === 'placeholder') return Buffer.from('/*! metadata only */')
  return Buffer.from(type === 'css' ? `.code{--id:${value}}` : `globalThis.workerId=${value};`)
}

async function compile(dir, bundler, fileName, source, originalFileName) {
  const output = join(dir, 'dist')
  if (bundler === 'rollup') {
    const bundle = await rollup({
      input: join(dir, 'main.js'),
      external: [name],
      plugins: [
        {
          name: 'resource-fixture',
          generateBundle() {
            this.emitFile({ type: 'asset', fileName, source, originalFileName })
          },
        },
      ],
    })
    try {
      return await bundle.write({ dir: output, format: 'es' })
    } finally {
      await bundle.close()
    }
  }
  const stats = await new Promise((ok, fail) =>
    webpack(
      {
        context: dir,
        mode: 'production',
        devtool: false,
        entry: './main.js',
        output: { path: output, filename: 'main.js' },
        externals: { [name]: `commonjs ${name}` },
        optimization: { minimize: false, concatenateModules: false },
        plugins: [
          {
            apply(compiler) {
              compiler.hooks.thisCompilation.tap('resources', (compilation) => {
                compilation.hooks.processAssets.tap('resources', () => {
                  const info = originalFileName
                    ? { sourceFilename: relative(dir, originalFileName) }
                    : {}
                  compilation.emitAsset(fileName, new webpack.sources.RawSource(source), info)
                })
              })
            },
          },
        ],
      },
      (err, value) => (err ? fail(err) : ok(value)),
    ),
  )
  if (stats.hasErrors()) throw Error(stats.toString({ all: false, errors: true }))
  return stats.toJson({
    all: false,
    ids: true,
    assets: true,
    modules: true,
    chunks: true,
    chunkModules: true,
    runtimeModules: true,
    dependentModules: true,
    nestedModules: true,
    orphanModules: true,
    usedExports: true,
    errors: true,
    context: dir,
  })
}

async function sample(dir, bundler, type, output, mode) {
  await makeFixture(dir, {
    name: 'resource-test',
    entry: `import { marker } from '${name}'; globalThis.useExternal=marker;`,
    packages: [{ name, version: '1.2.3' }],
  })
  const file = `module.${type}`
  const installed = join(dir, 'node_modules', name, file)
  const app = join(dir, file)
  await writeFile(installed, bytes(type, mode === 'placeholder' ? 'placeholder' : 'package'))
  await writeFile(app, bytes(type, 'app'))
  const from = mode === 'wrong' || mode === 'app' ? app : installed
  const label = mode === 'anonymous' ? undefined : mode === 'wrong' ? installed : from
  const raw = await compile(dir, bundler, output, await readFile(from), label)
  const data = JSON.parse(JSON.stringify(raw))
  if (mode === 'stale') await writeFile(installed, bytes(type, 'app'))
  const paths = (await readdir(join(dir, 'dist'))).sort()
  assert.deepEqual(paths, ['main.js', output].sort())
  const artifacts = []
  for (const path of paths)
    artifacts.push({ path, content: await readFile(join(dir, 'dist', path)) })
  const payload = artifacts.find((f) => f.path === output).content
  const present = payload.equals(bytes(type, 'package'))
  assert.equal(present, ['package', 'anonymous', 'stale'].includes(mode))
  const graph = await resolveNpm({ projectDir: dir, includeDev: true })
  const input = {
    graph,
    directory: 'dist',
    artifacts,
    lockfile: 'package-lock.json',
    metadata: [{ path: 'report.json', data }],
    completeMetadata: true,
  }
  const row = { bundler, type, output, mode, present, sha256: digest(payload) }
  for (const [key, analyze] of [
    ['plain', analyzeBuild],
    ['matched', analyzeBuildWithSources],
  ]) {
    const report = await analyze(input)
    parseBuildAnalysis(JSON.stringify(report))
    const component = report.components.find((c) => c.name === name)
    row[key] = {
      state: component.state,
      closed: report.completeMetadata,
      issues: report.issues.map((i) => i.code),
    }
    if (process.argv.includes('--check')) {
      assert.equal(
        component.state,
        key === 'matched' && mode === 'package' ? 'ARTIFACT_CONFIRMED' : 'UNKNOWN',
        JSON.stringify(row),
      )
      assert.equal(report.completeMetadata, false)
    }
  }
  return row
}

await mkdir(out, { recursive: true })
const root = await realpath(await mkdtemp(join(out, 'resources-')))
const cases = []
try {
  for (const bundler of ['rollup', 'webpack'])
    for (const [type, path] of resources)
      for (const mode of modes)
        cases.push(await sample(join(root, String(cases.length)), bundler, type, path, mode))
} finally {
  await rm(root, { recursive: true, force: true })
}
const inputs = {}
for (const path of ['resource-assets.mjs', 'fixture.mjs', 'package-lock.json'])
  inputs[path] = digest(await readFile(join(lab, path)))
await json(join(out, 'resource-assets.json'), {
  started,
  node: process.version,
  platform: process.platform,
  arch: process.arch,
  engine: (await fingerprints()).engine,
  rollup: rollupVersion,
  webpack: webpack.version,
  inputs,
  cases,
})
for (const key of ['plain', 'matched']) {
  const count = (present, state) =>
    cases.filter((r) => r.present === present && r[key].state === state).length
  console.log(key, cases.length, {
    correct: count(true, 'ARTIFACT_CONFIRMED'),
    wrong: count(false, 'ARTIFACT_CONFIRMED'),
    falseExclusions: count(true, 'EXCLUDED'),
    exclusions: count(false, 'EXCLUDED'),
  })
}
