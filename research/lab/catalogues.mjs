// Supplementary control, separate from the archived development and validation sets.
// Bundle the six pinned runtime packages without loading or running the application.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { bundle } from './bundlers.mjs'
import { json, read } from './fixture.mjs'
import { csv, lab, methods, out, repetitions, repo, run } from './protocol.mjs'
import { aggregate, digest, score, unique } from './scoring.mjs'

const started = new Date().toISOString()
const markers = {
  'packageurl-js': 'A purl string argument is required.',
  semver: 'a Comparator is required',
  'spdx-expression-parse': 'Unexpected end of input',
  yaml: 'Missing newline after block sequence props',
  'spdx-exceptions': 'Autoconf-exception-2.0',
  'spdx-license-ids': 'BSD-Source-beginning-file',
}
const names = Object.keys(markers)
const direct = names.slice(0, 4)
const stamp = () =>
  JSON.parse(
    execFileSync(process.execPath, [join(lab, 'chunks.mjs'), '--fingerprint'], {
      cwd: repo,
      encoding: 'utf8',
    }),
  )
const source = stamp()
const spec = await read(join(repo, 'package-lock.json'))
const slot = (name) => `node_modules/${name}`
const version = (name) => spec.packages[slot(name)].version
const release = (name) => `${name}@${version(name)}`
const candidates = unique(names.map(release))
const fixture = {
  name: 'catalogue-control',
  version: '1.0.0',
  private: true,
  dependencies: Object.fromEntries(direct.map((n) => [n, version(n)])),
}
const location = join(out, 'catalogues.json')
const variants = ['readable', 'minified', 'split', 'semver-only', 'external']
const bundlers = ['esbuild', 'vite', 'rollup', 'webpack']
const inputs = {}
for (const file of [
  'catalogues.mjs',
  'fixture.mjs',
  'scoring.mjs',
  'worker.mjs',
  'protocol.mjs',
  'bundlers.mjs',
  'package-lock.json',
  '../../package-lock.json',
]) {
  inputs[file] = digest(await readFile(join(lab, file)))
}

async function makeProject(dir) {
  const packages = { '': fixture }
  const installed = {}
  // Isolate this application from the lab's own dependency tree.
  for (const name of names) {
    const path = slot(name)
    packages[path] = spec.packages[path]
    const folder = join(dir, path)
    await cp(join(repo, path), folder, {
      recursive: true,
      filter: (f) => !f.endsWith(`${sep}node_modules`),
    })
    const manifest = await read(join(folder, 'package.json'))
    assert.equal(manifest.name, name)
    assert.equal(manifest.version, version(name))
    const files = []
    const found = new Set()
    for (const file of (await readdir(folder, { recursive: true })).sort()) {
      if (!/\.(?:[cm]?js|json)$/.test(file)) continue
      const bytes = await readFile(join(folder, file))
      files.push([file.replaceAll('\\', '/'), digest(bytes)])
      for (const other of names) if (bytes.includes(markers[other])) found.add(other)
    }
    assert.deepEqual([...found], [name], `Non-unique or missing marker in ${name}`)
    installed[release(name)] = digest(JSON.stringify(files))
  }
  await json(join(dir, 'package.json'), fixture)
  await json(join(dir, 'package-lock.json'), { name: fixture.name, lockfileVersion: 3, packages })
  return installed
}

// This small JSON loader only converts the known input lists. It cannot
// provide original positions. Keep the primary study's plugins unchanged.
async function withJson(dir, external, minify) {
  const { rollup } = await import('rollup')
  const { nodeResolve } = await import('@rollup/plugin-node-resolve')
  const { default: commonjs } = await import('@rollup/plugin-commonjs')
  const { transform } = await import('esbuild')
  const plugins = [
    nodeResolve({ rootDir: dir }),
    {
      name: 'catalogue-lists',
      transform(code, id) {
        if (!id.endsWith('.json')) return
        assert.match(
          id.replaceAll('\\', '/'),
          /\/node_modules\/spdx-(?:exceptions|license-ids)\/(?:deprecated|index)\.json$/,
        )
        const list = JSON.parse(code)
        assert.ok(Array.isArray(list) && list.every((v) => typeof v === 'string'))
        return { code: `export default ${JSON.stringify(list)};`, map: { mappings: '' } }
      },
    },
    commonjs(),
  ]
  if (minify)
    plugins.push({
      name: 'controlled-minification',
      async renderChunk(code, chunk) {
        const built = await transform(code, {
          sourcefile: chunk.fileName,
          sourcemap: 'external',
          format: 'esm',
          minify: true,
        })
        return { code: built.code, map: built.map }
      },
    })
  const graph = await rollup({
    input: join(dir, 'main.js'),
    external,
    plugins,
    onwarn(warning, defaultHandler) {
      if (warning.code !== 'CIRCULAR_DEPENDENCY') defaultHandler(warning)
    },
  })
  try {
    const { output } = await graph.write({ dir: join(dir, 'dist'), format: 'es', sourcemap: true })
    const rows = output.map(({ type, fileName, modules, imports, dynamicImports }) =>
      type === 'asset'
        ? { type, fileName }
        : {
            type,
            fileName,
            imports,
            dynamicImports,
            modules: Object.fromEntries(
              Object.entries(modules).map(([id, m]) => [
                id.replaceAll(dir + sep, '').replaceAll('\\', '/'),
                { renderedLength: m.renderedLength },
              ]),
            ),
          },
    )
    await json(join(dir, 'rollup-output.json'), { output: rows })
    return 'rollup-output.json'
  } finally {
    await graph.close()
  }
}

async function scripts(dist) {
  const hashes = {}
  const markersByFile = {}
  for (const path of (await readdir(dist, { recursive: true })).sort()) {
    if (!path.endsWith('.js')) continue
    const code = await readFile(join(dist, path))
    const file = path.replaceAll('\\', '/')
    hashes[file] = digest(code)
    markersByFile[file] = names
      .filter((n) => code.includes(markers[n]))
      .map(release)
      .sort()
  }
  return { hashes, markersByFile, truth: unique(Object.values(markersByFile).flat()) }
}

const cases = []
const samples = []
const pilot = process.argv.includes('--build-only')
async function measure(dir, bundler, variant) {
  const dist = join(dir, 'dist')
  await rm(dist, { recursive: true, force: true })
  const minify = variant !== 'readable'
  const external = variant === 'external' ? ['semver'] : []
  const only = variant === 'semver-only'
  const entry = (only ? ['semver'] : direct)
    .map((name, i) =>
      variant === 'split' && name === 'spdx-expression-parse'
        ? `globalThis.lazy=()=>import('${name}');`
        : `import * as p${i} from '${name}'; globalThis.entry${i}=p${i};`,
    )
    .join('\n')
  for (const marker of Object.values(markers)) assert.ok(!entry.includes(marker))
  await writeFile(join(dir, 'main.js'), entry)
  const metadata = [
    bundler === 'rollup'
      ? await withJson(dir, external, minify)
      : await bundle(bundler, dir, { ...fixture, external }, { maps: true, minify }),
  ]
  const payload = await scripts(dist)
  const files = Object.keys(payload.hashes)
  if (variant === 'split') assert.ok(files.length > 1, `${bundler} did not split the import`)
  assert.deepEqual(
    payload.truth,
    (only ? ['semver'] : names)
      .filter((n) => !external.includes(n))
      .map(release)
      .sort(),
    `${bundler} ${variant} marker mismatch`,
  )
  console.log(bundler, variant, files.length, payload.truth.length)
  if (pilot) return
  const maps = (await readdir(dist, { recursive: true })).filter((f) => f.endsWith('.js.map'))
  assert.ok(maps.length)
  for (const view of ['linked', 'removed']) {
    if (view === 'removed') {
      for (const path of maps) await rm(join(dist, path))
      assert.deepEqual(await scripts(dist), payload)
    }
    const caseId = `${bundler}-${variant}-${view}`
    const results = {}
    // Each method gets its own fresh process and sees the same directory.
    for (let n = 0; n < repetitions; n++) {
      for (let j = 0; j < methods.length; j++) {
        const method = methods[(j + n + cases.length) % methods.length]
        const { decisions, sha256, ms, maxRssKiB } = run({ dir, metadata }, method)
        if (n === 0)
          results[method] = {
            decisions,
            sha256,
            score: score({ truth: payload.truth, candidates }, decisions),
          }
        else {
          assert.deepEqual(decisions, results[method].decisions)
          assert.equal(sha256, results[method].sha256)
        }
        samples.push({ caseId, method, run: n + 1, ms, maxRssKiB, sha256 })
      }
    }
    cases.push({ caseId, bundler, variant, view, entry: digest(entry), ...payload, results })
  }
}

await mkdir(out, { recursive: true })
const dir = await realpath(await mkdtemp(join(tmpdir(), 'cradle-catalogue-')))
try {
  const installed = await makeProject(dir)
  for (const bundler of bundlers)
    for (const variant of variants) await measure(dir, bundler, variant)
  assert.deepEqual(stamp(), source)
  if (!pilot) {
    assert.equal(cases.length, 40)
    assert.equal(samples.length, 600)
    const totals = {}
    for (const method of methods)
      totals[method] = aggregate(
        cases.map((c) => c.results[method].score),
        samples.filter((s) => s.method === method),
      )
    const rows = csv(samples)
    await writeFile(join(out, 'catalogues.csv'), rows)
    await json(location, {
      started,
      finished: new Date().toISOString(),
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      inputs,
      source,
      installed,
      candidates,
      sampleSha256: digest(rows),
      totals,
      cases,
    })
    console.log(location)
  }
} finally {
  await rm(dir, { recursive: true, force: true })
}
