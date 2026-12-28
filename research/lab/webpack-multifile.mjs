// Diagnostic fixture for chunks that emit both JavaScript and CSS. Compile
// only these generated sources. The emitted files are inspected as text.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import webpack from 'webpack'
import { analyzeBuild, artifactCoverage, parseBuildAnalysis, resolveNpm } from '../../dist/index.js'
import { fingerprints, lab, out } from './protocol.mjs'
import { digest } from './scoring.mjs'

const names = ['widget-js', 'widget-theme', 'lazy-js', 'lazy-theme']
const marker = (name) => `cradle_lib_${names.indexOf(name)}_only`
async function fixture(dir) {
  const put = (name, body) =>
    writeFile(join(dir, name), typeof body === 'string' ? body : JSON.stringify(body))
  const root = {
    name: 'multi-output-chunk',
    version: '1.0.0',
    dependencies: Object.fromEntries(names.map((name) => [name, '1.2.3'])),
  }
  const packages = { '': root }
  await put('package.json', root)
  for (const name of names) {
    const rel = `node_modules/${name}`
    await mkdir(join(dir, rel), { recursive: true })
    const css = name.endsWith('theme')
    const main = css ? 'style.css' : 'index.js'
    packages[rel] = { version: root.dependencies[name], license: 'MIT' }
    await put(`${rel}/package.json`, { name, ...packages[rel], main })
    await put(
      `${rel}/${main}`,
      css
        ? `.${name} { --mark: "${marker(name)}"; }\n`
        : `globalThis.${name.split('-')[0]} = '${marker(name)}';\n`,
    )
  }
  await put('package-lock.json', { lockfileVersion: 3, packages })
  await put(
    'main.js',
    `import 'widget-js';import 'widget-theme';globalThis.start=()=>import('./later.js')`,
  )
  await put('later.js', `import 'lazy-js';import 'lazy-theme'`)
  return resolveNpm({ projectDir: dir, includeDev: true })
}

async function observe(dir, graph, { minimize, concatenateModules, maps }) {
  const output = join(dir, 'dist')
  const options = {
    mode: 'production',
    context: dir,
    entry: './main.js',
    target: 'web',
    devtool: maps ? 'source-map' : false,
    experiments: { css: true },
    output: { path: output, filename: 'main.js', chunkFilename: '[id].js', clean: true },
    optimization: { minimize, concatenateModules, usedExports: true },
  }
  const stats = await new Promise((ok, fail) =>
    webpack(options, (e, result) => (e ? fail(e) : ok(result))),
  )
  if (stats.hasErrors()) throw Error(stats.toString({ all: false, errors: true }))
  const data = stats.toJson({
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
    source: false,
    context: dir,
  })
  const artifacts = []
  for (const path of (await readdir(output)).sort())
    artifacts.push({ path, content: await readFile(join(output, path), 'utf8') })
  const measured = artifacts
    .filter((x) => !x.path.endsWith('.map'))
    .map(({ path, content }) => {
      const matched = names.filter((name) => content.includes(marker(name)))
      assert.equal(matched.length, 1, `Expected exactly one package marker in ${path}`)
      return { path, sha256: digest(content), expected: matched[0] }
    })
  assert.deepEqual(measured.map((f) => f.expected).sort(), names.toSorted())
  assert.equal(stats.compilation.chunks.size, 2)
  const analysis = analyzeBuild({
    graph,
    artifacts,
    directory: 'dist',
    metadata: [{ path: 'stats.json', data }],
  })
  assert.deepEqual(parseBuildAnalysis(JSON.stringify(analysis)), analysis)
  const { outputs } = artifactCoverage(analysis)
  const labels = (refs) =>
    refs.map((ref) => analysis.components.find((c) => c.ref === ref).name).sort()
  const files = measured.map((file) => {
    const found = outputs.find((row) => row.path === file.path)
    return {
      ...file,
      confirmed: labels(found.confirmed),
      buildOnly: labels(found.buildOnly),
      unresolved: labels(found.unresolved),
    }
  })
  return {
    minimize,
    concatenateModules,
    maps,
    files,
    included: analysis.components
      .filter((c) => c.stages.includes('BUILD_INCLUDED'))
      .map((c) => c.name)
      .sort(),
    issues: analysis.issues.map((i) => i.code),
  }
}

const started = new Date().toISOString()
const cases = []
const temp = await mkdtemp(join(await realpath(tmpdir()), 'cradle-multi-out-'))
try {
  const graph = await fixture(temp)
  for (const minimize of [false, true])
    for (const concatenateModules of [false, true])
      for (const maps of [false, true]) {
        const row = await observe(temp, graph, { minimize, concatenateModules, maps })
        if (process.argv.includes('--check')) {
          assert.deepEqual(row.included, names.toSorted())
          assert.deepEqual(row.issues, [])
          for (const file of row.files) {
            assert.deepEqual(file.confirmed, maps ? [file.expected] : [])
            assert.deepEqual(file.buildOnly, [])
            assert.equal(file.unresolved.length, maps ? 1 : 2)
          }
        }
        cases.push(row)
      }
} finally {
  await rm(temp, { recursive: true, force: true })
}
const result = {
  started,
  node: process.version,
  platform: process.platform,
  arch: process.arch,
  webpack: webpack.version,
  engine: (await fingerprints()).engine,
  script: digest(await readFile(new URL(import.meta.url))),
  lock: digest(await readFile(join(lab, 'package-lock.json'))),
  cases,
}
await mkdir(out, { recursive: true })
await writeFile(join(out, 'webpack-multifile.json'), `${JSON.stringify(result, null, 2)}\n`)
const files = cases.flatMap((row) => row.files)
console.log(
  JSON.stringify({
    builds: cases.length,
    files: files.length,
    confirmed: files.flatMap((f) => f.confirmed).length,
    incorrectConfirmed: files.flatMap((f) => f.confirmed.filter((name) => name !== f.expected))
      .length,
    buildOnly: files.flatMap((f) => f.buildOnly).length,
    incorrectBuildOnly: files.flatMap((f) => f.buildOnly.filter((name) => name !== f.expected))
      .length,
    unresolved: files.flatMap((f) => f.unresolved).length,
  }),
)
