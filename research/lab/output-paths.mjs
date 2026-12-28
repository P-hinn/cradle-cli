// Diagnostic for the boundary between an output filename and a URL.
// Only compile the fixture below. Inspect emitted bytes without loading them.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { nodeResolve } from '@rollup/plugin-node-resolve'
import { build as buildEs } from 'esbuild'
import { rollup } from 'rollup'
import { build as buildVite } from 'vite'
import webpack from 'webpack'
import { analyzeBuild, parseBuildAnalysis, resolveNpm } from '../../dist/index.js'
import { json, makeFixture, read } from './fixture.mjs'
import { fingerprints, lab, out } from './protocol.mjs'
import { digest } from './scoring.mjs'

const started = new Date().toISOString()
const token = 'CRADLE_MARKER_PRESENCE'
const outputs = [
  'app.js',
  'a b.js',
  'a!b.js',
  'a#b.js',
  'app.js?tag.js',
  '%61pp.js',
  'a%20b.js',
  'ßüä.js',
  'sub/app.js',
]
const fixture = {
  name: 'test-literal',
  entry: "import {marker} from 'lib';globalThis.useLib=marker;",
  packages: [{ name: 'lib', version: '1.0.0', body: `export const marker = "${token}";` }],
}

async function compile(dir, bundler, name, maps) {
  const dist = join(dir, 'dist')
  const input = join(dir, 'main.js')
  if (bundler === 'esbuild') {
    const result = await buildEs({
      absWorkingDir: dir,
      entryPoints: ['main.js'],
      outdir: 'dist',
      entryNames: name.slice(0, -3),
      metafile: true,
      sourcemap: maps,
      bundle: true,
      format: 'esm',
    })
    return { path: 'metafile.json', data: result.metafile }
  }
  if (bundler === 'rollup') {
    const bundle = await rollup({ input, plugins: [nodeResolve({ rootDir: dir })] })
    try {
      const { output } = await bundle.write({
        dir: dist,
        format: 'es',
        sourcemap: maps,
        entryFileNames: name,
      })
      return { path: 'rollup-output.json', data: JSON.parse(JSON.stringify({ output })) }
    } finally {
      await bundle.close()
    }
  }
  if (bundler === 'vite') {
    await buildVite({
      root: dir,
      configFile: false,
      envFile: false,
      publicDir: false,
      logLevel: 'error',
      build: {
        outDir: dist,
        manifest: true,
        minify: false,
        sourcemap: maps,
        rolldownOptions: { input, output: { entryFileNames: name } },
      },
    })
    const path = 'dist/.vite/manifest.json'
    return { path, data: await read(join(dir, path)) }
  }
  const options = {
    mode: 'production',
    context: dir,
    entry: './main.js',
    target: 'web',
    devtool: maps ? 'source-map' : false,
    output: { path: dist, filename: name },
    optimization: { minimize: false },
  }
  const stats = await new Promise((ok, fail) =>
    webpack(options, (e, result) => (e ? fail(e) : ok(result))),
  )
  if (stats.hasErrors()) throw new Error(stats.toString({ all: false, errors: true }))
  return {
    path: 'stats.json',
    data: stats.toJson({
      all: false,
      ids: true,
      assets: true,
      chunks: true,
      chunkModules: true,
      modules: true,
      nestedModules: true,
      orphanModules: true,
      usedExports: true,
      errors: true,
      context: dir,
    }),
  }
}

async function sample(dir, bundler, requested, maps) {
  await makeFixture(dir, fixture)
  const id = { bundler, requested, maps }
  let meta
  try {
    meta = await compile(dir, bundler, requested, maps)
  } catch (error) {
    if (bundler !== 'webpack' || requested !== 'a!b.js' || !/exclamation mark/.test(error.message))
      throw error
    return { ...id, skipped: 'Webpack rejects exclamation marks in output.filename' }
  }
  const artifacts = []
  for (const name of (
    await readdir(join(dir, 'dist'), { recursive: true, withFileTypes: true })
  ).filter((f) => f.isFile())) {
    const content = await readFile(join(name.parentPath, name.name))
    const path = join(name.parentPath, name.name)
      .slice(join(dir, 'dist').length + 1)
      .replaceAll('\\', '/')
    artifacts.push({ path, content })
  }
  const emitted = artifacts.filter(
    (f) => !f.path.endsWith('.map') && !f.path.endsWith('.json') && f.content.includes(token),
  )
  assert.equal(emitted.length, 1, JSON.stringify(id))
  const graph = await resolveNpm({ projectDir: dir, includeDev: true })
  const analysis = analyzeBuild({
    graph,
    metadata: [meta],
    artifacts,
    directory: 'dist',
    lockfile: 'package-lock.json',
  })
  parseBuildAnalysis(JSON.stringify(analysis))
  const component = analysis.components.find((c) => c.name === 'lib')
  const row = {
    ...id,
    emitted: emitted[0].path,
    artifactHash: digest(JSON.stringify(analysis.artifacts)),
    state: component.state,
    issues: analysis.issues.map((i) => i.code),
  }
  if (process.argv.includes('--check')) {
    assert(!row.issues.includes('missing-output'), JSON.stringify(row))
    assert(!row.issues.includes('content-mismatch'), JSON.stringify(row))
    assert.notEqual(row.state, 'EXCLUDED')
    if (bundler !== 'vite')
      assert(
        component.evidence.some((e) => e.signal === 'rendered' && e.artifact === row.emitted),
        JSON.stringify(row),
      )
  }
  return row
}

await mkdir(out, { recursive: true })
const temp = await realpath(await mkdtemp(join(out, 'paths-')))
const original = process.cwd()
const cases = []
try {
  for (const bundler of ['esbuild', 'rollup', 'webpack', 'vite'])
    for (const requested of outputs)
      for (const maps of [false, true]) {
        const dir = join(temp, String(cases.length))
        await mkdir(dir)
        // Keep relative paths in the output independent of the temporary root.
        process.chdir(dir)
        cases.push(await sample(dir, bundler, requested, maps))
      }
} finally {
  process.chdir(original)
  await rm(temp, { recursive: true, force: true })
}
await json(join(out, 'output-paths.json'), {
  started,
  node: process.version,
  platform: process.platform,
  arch: process.arch,
  engine: (await fingerprints()).engine,
  script: digest(await readFile(new URL(import.meta.url))),
  lock: digest(await readFile(join(lab, 'package-lock.json'))),
  cases,
})
const built = cases.filter((c) => !c.skipped)
console.log(
  JSON.stringify({
    attempts: cases.length,
    skipped: cases.length - built.length,
    emitted: built.length,
    extensionless: built.filter((c) => !c.emitted.endsWith('.js')).length,
    missingOutputs: built.filter((c) => c.issues.includes('missing-output')).length,
    confirmed: built.filter((c) => c.state === 'ARTIFACT_CONFIRMED').length,
    buildOnly: built.filter((c) => c.state === 'BUILD_INCLUDED').length,
  }),
)
