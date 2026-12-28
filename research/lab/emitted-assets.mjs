// An external import and a copied file can coexist. Only run our own
// synthetic build plugins. Neither Cradle nor this test executes the output.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { version as esbuild, transform } from 'esbuild'
import { rollup, VERSION as rollupVersion } from 'rollup'
import webpack from 'webpack'
import { analyzeBuild, parseBuildAnalysis, resolveNpm } from '../../dist/index.js'
import { json, makeFixture } from './fixture.mjs'
import { fingerprints, lab, out } from './protocol.mjs'
import { digest } from './scoring.mjs'

const started = new Date().toISOString()
const name = 'external-lib'
const token = 'CRADLE_EMITTED_CODE_742'
const named = process.argv.includes('--named')
const scenarios = named
  ? ['package', 'app', 'stale', 'wrong'].flatMap((origin) => [`${origin}-js`, `${origin}-css`])
  : ['none', 'text', 'package-js', 'package-css', 'app-js', 'app-css']

async function extraFile(dir, scenario, minify) {
  if (scenario === 'none') return
  if (scenario === 'text') return { fileName: 'extra.txt', source: 'Application notes.' }
  const [origin, ext] = scenario.split('-')
  const installed = origin === 'package' || origin === 'stale'
  const location = join(dir, 'node_modules', name)
  const base = installed ? location : dir
  const path = join(base, `extra.${ext}`)
  const marker = installed ? token : named ? 'CRADLE_APPONLY_CODE_184' : 'CRADLE_APP_CODE_184'
  const code =
    ext === 'js'
      ? `globalThis.copy = "${marker}";\n`
      : `.title { --copy: "${marker}"; color: #234567; }\n`
  await writeFile(path, code)
  const source = await readFile(path, 'utf8')
  // Keep the length equal in the wrong-origin control. The local package
  // has its own file but the actual plugin input belongs to the application.
  const originalFileName = origin === 'wrong' ? join(location, `extra.${ext}`) : path
  if (origin === 'wrong') await writeFile(originalFileName, code.replace(marker, token))
  return {
    fileName: `extra.${ext}`,
    source: minify ? (await transform(source, { loader: ext, minify })).code : source,
    ...(named ? { originalFileName } : {}),
  }
}

async function fromRollup(dir, extra, minify) {
  const bundle = await rollup({
    input: join(dir, 'main.js'),
    external: [name],
    plugins: [
      {
        name: 'fixture-assets',
        async renderChunk(code) {
          if (minify) return (await transform(code, { minify, format: 'esm' })).code
        },
        generateBundle() {
          if (extra) this.emitFile({ type: 'asset', ...extra })
        },
      },
    ],
  })
  try {
    const { output } = await bundle.write({ dir: join(dir, 'dist'), format: 'es' })
    return { output }
  } finally {
    await bundle.close()
  }
}

async function fromWebpack(dir, extra, minify) {
  const options = {
    context: dir,
    mode: 'production',
    devtool: false,
    entry: './main.js',
    output: { path: join(dir, 'dist'), filename: 'main.js' },
    externals: { [name]: `commonjs ${name}` },
    optimization: { minimize: minify, concatenateModules: false },
    plugins: [
      {
        apply(compiler) {
          if (!extra) return
          compiler.hooks.thisCompilation.tap('fixture-assets', (compilation) => {
            compilation.hooks.processAssets.tap(
              {
                name: 'fixture-assets',
                stage: webpack.Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL,
              },
              () =>
                compilation.emitAsset(
                  extra.fileName,
                  new webpack.sources.RawSource(extra.source),
                  named ? { sourceFilename: relative(dir, extra.originalFileName) } : {},
                ),
            )
          })
        },
      },
    ],
  }
  const result = await new Promise((ok, fail) =>
    webpack(options, (err, stats) => (err ? fail(err) : ok(stats))),
  )
  if (result.hasErrors()) throw new Error(result.toString({ all: false, errors: true }))
  // The default grouping can already prevent closure. Show those records
  // so this diagnostic isolates the presence of the extra output.
  return result.toJson({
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

async function sample(dir, bundler, scenario, minify) {
  await makeFixture(dir, {
    name: 'copy-sample',
    entry: `import { marker } from '${name}'; globalThis.useExternal=marker;`,
    packages: [{ name, version: '1.2.3' }],
  })
  const extra = await extraFile(dir, scenario, minify)
  const compile = bundler === 'webpack' ? fromWebpack : fromRollup
  const data = JSON.parse(JSON.stringify(await compile(dir, extra, minify)))
  const artifacts = []
  for (const path of (await readdir(join(dir, 'dist'))).sort())
    artifacts.push({ path, content: await readFile(join(dir, 'dist', path)) })
  assert.equal(artifacts.length, extra ? 2 : 1)
  const present = artifacts.some((f) => f.content.includes(token))
  assert.equal(present, /^(package|stale)-/.test(scenario))
  if (scenario.startsWith('stale-')) {
    const installed = await readFile(extra.originalFileName, 'utf8')
    await writeFile(extra.originalFileName, installed.replace(token, 'CRADLE_EMITTED_CODE_743'))
  }
  const graph = await resolveNpm({ projectDir: dir, includeDev: true })
  const input = {
    graph,
    directory: 'dist',
    artifacts,
    metadata: [{ path: 'report.json', data }],
    completeMetadata: true,
    lockfile: 'package-lock.json',
  }
  const analysis = analyzeBuild(input)
  parseBuildAnalysis(JSON.stringify(analysis))
  const component = analysis.components.find((c) => c.name === name)
  assert(component.evidence.some((e) => e.signal === 'external'))
  const row = {
    bundler,
    scenario,
    minify,
    present,
    state: component.state,
    closed: analysis.completeMetadata,
    issues: analysis.issues.map((i) => i.code),
    artifactHash: digest(JSON.stringify(analysis.artifacts)),
  }
  if (process.argv.includes('--check')) {
    const opaque = scenario.includes('-')
    assert.equal(row.state, opaque ? 'UNKNOWN' : 'EXCLUDED', JSON.stringify(row))
    assert.equal(row.closed, !opaque)
    assert.deepEqual(row.issues, opaque ? ['opaque-output', 'open-inventory'] : [])
  }
  if (named) {
    const { analyzeBuildWithSources } = await import('../../dist/index.js')
    const local = await readFile(extra.originalFileName)
    const shipped = artifacts.find((f) => f.path === extra.fileName).content
    const paired = await analyzeBuildWithSources(input)
    parseBuildAnalysis(JSON.stringify(paired))
    assert.deepEqual(paired.artifacts, analysis.artifacts)
    const release = paired.components.find((c) => c.name === name)
    const identical = local.equals(shipped)
    row.comparison = {
      identical,
      localHash: digest(local),
      shippedHash: digest(shipped),
      state: release.state,
      closed: paired.completeMetadata,
      issues: paired.issues.map((i) => i.code),
    }
    if (process.argv.includes('--check')) {
      const expected = present && identical
      assert.equal(release.state, expected ? 'ARTIFACT_CONFIRMED' : 'UNKNOWN', JSON.stringify(row))
      assert.equal(paired.completeMetadata, false)
      assert.equal(
        row.comparison.issues.includes('asset-source-mismatch'),
        !scenario.startsWith('app-') && !identical,
      )
      assert.equal(
        release.evidence.some((e) => e.signal === 'copied'),
        expected,
      )
      assert(!JSON.stringify(paired).includes(dir))
      if (!minify && scenario.startsWith('package-')) assert(expected)
      if (!minify && /^(wrong|stale)-/.test(scenario)) {
        assert.equal(local.length, shipped.length)
        assert(!identical)
      }
    }
  }
  return row
}

await mkdir(out, { recursive: true })
const temp = await realpath(await mkdtemp(join(out, 'emitted-assets-')))
const cases = []
try {
  for (const bundler of ['rollup', 'webpack'])
    for (const minify of [false, true])
      for (const scenario of scenarios)
        cases.push(await sample(join(temp, String(cases.length)), bundler, scenario, minify))
} finally {
  await rm(temp, { recursive: true, force: true })
}
await json(join(out, named ? 'named-assets.json' : 'emitted-assets.json'), {
  started,
  node: process.version,
  platform: process.platform,
  arch: process.arch,
  rollup: rollupVersion,
  webpack: webpack.version,
  esbuild,
  engine: (await fingerprints()).engine,
  script: digest(await readFile(new URL(import.meta.url))),
  lock: digest(await readFile(join(lab, 'package-lock.json'))),
  cases,
})
console.log(
  JSON.stringify({
    cases: cases.length,
    incorrectExclusions: cases.filter((c) => c.present && c.state === 'EXCLUDED').length,
    correctExclusions: cases.filter((c) => !c.present && c.state === 'EXCLUDED').length,
    unresolved: cases.filter((c) => c.state === 'UNKNOWN').length,
    ...(named
      ? {
          correctConfirmations: cases.filter(
            (c) => c.present && c.comparison.state === 'ARTIFACT_CONFIRMED',
          ).length,
          incorrectConfirmations: cases.filter(
            (c) => !c.present && c.comparison.state === 'ARTIFACT_CONFIRMED',
          ).length,
          unmatched: cases.filter((c) => c.comparison.state === 'UNKNOWN').length,
        }
      : {}),
  }),
)
