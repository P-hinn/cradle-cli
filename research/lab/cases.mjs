import assert from 'node:assert/strict'
import { cp, mkdir, readFile, rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { bundle } from './bundlers.mjs'
import { json, makeFixture, oracle, read } from './fixture.mjs'
import { digest } from './scoring.mjs'

export const bundlers = ['vite', 'esbuild', 'rollup', 'webpack']
const native = [
  ['full', {}],
  ['readable', { minify: false }],
  ['no-maps', { maps: false }],
]

export async function filesDigest(dir, paths) {
  const entries = []
  for (const path of paths.toSorted()) entries.push([path, digest(await readFile(join(dir, path)))])
  return digest(JSON.stringify(entries))
}
async function generate(name, dir, fixture, options) {
  await makeFixture(dir, fixture)
  const metadata = await bundle(name, dir, fixture, options)
  const answer = await oracle(dir, fixture)
  const js = answer.files.map((f) => `dist/${f.replaceAll('\\', '/')}`)
  const maps = options.maps === false ? [] : js.map((path) => `${path}.map`)
  return {
    dir,
    metadata: [metadata],
    answer,
    hashes: {
      payload: await filesDigest(dir, js),
      // Diagnostic only. Raw output hashes above always include names and trailers.
      bodies: digest(
        JSON.stringify(
          (
            await Promise.all(
              js.map(async (path) =>
                digest(
                  (
                    await readFile(join(dir, path), 'utf8')
                  ).replace(/\n?\/\/[#@] sourceMappingURL=[^\n]+\s*$/, ''),
                ),
              ),
            )
          ).sort(),
        ),
      ),
      maps: await filesDigest(dir, maps),
      metadata: await filesDigest(dir, [metadata]),
    },
  }
}
function prune(name, data, file) {
  if (name === 'esbuild')
    data.outputs = Object.fromEntries(
      Object.entries(data.outputs).filter(([id]) => id === `dist/${file}`),
    )
  if (name === 'vite')
    return Object.fromEntries(Object.entries(data).filter(([, chunk]) => chunk.file === file))
  if (name === 'rollup') data.output = data.output.filter((chunk) => chunk.fileName === file)
  if (name === 'webpack') {
    data.chunks = data.chunks.filter((c) => c.files.includes(file))
    data.assets = data.assets.filter((a) => a.name === file)
    data.modules = []
  }
  return data
}
async function controlled(base, dir, fixture) {
  await cp(base.dir, dir, { recursive: true, verbatimSymlinks: true })
  const answer = await oracle(dir, fixture)
  assert.deepEqual(answer, base.answer)
  return { dir, answer, metadata: [...base.metadata] }
}
async function rewriteNested(dir, files, fixture, mode) {
  const nested = fixture.packages.find((pkg) => pkg.owner)
  const suffix = `node_modules/${nested.name}/index.js`
  const path = `node_modules/${nested.owner}/${suffix}`
  let edits = 0
  for (const file of files) {
    const target = join(dir, 'dist', `${file}.map`)
    const map = await read(target)
    map.sources = map.sources.map((source) => {
      if (!source?.endsWith(path)) return source
      edits++
      return source.slice(0, -path.length) + (mode === 'ambiguous' ? 'virtual/' : '') + suffix
    })
    await json(target, map)
  }
  assert(edits > 0, 'Expected to shorten a physical source path')
  return edits
}

export async function prepare(name, root, fixture) {
  const base = join(root, fixture.name, name)
  await mkdir(base, { recursive: true })
  const cases = []
  const builds = []
  for (const [variant, options] of native) {
    const first = await generate(name, join(base, variant), fixture, options)
    const second = await generate(name, join(base, `${variant}-replica`), fixture, options)
    assert.deepEqual(first.answer.truth, second.answer.truth)
    assert.deepEqual(first.answer.candidates, second.answer.candidates)
    builds.push({
      project: fixture.name,
      bundler: name,
      variant,
      first: first.hashes,
      replica: second.hashes,
    })
    cases.push({ variant, ...first, replica: second })
  }
  const full = cases[0]
  const noMaps = cases[2]
  const main = full.answer.files.find((file) => /^main(?:-.*)?\.js$/.test(basename(file)))
  assert(main && full.answer.files.length >= 2, 'Expected a split entry point')
  // The two views with missing channels use unchanged emitted JS files.
  cases.push(
    { ...full, variant: 'maps-only', metadata: [], replica: undefined },
    { ...noMaps, variant: 'bare', metadata: [], replica: undefined },
  )
  const partial = await controlled(full, join(base, 'partial'), fixture)
  await rm(join(partial.dir, 'dist', `${main}.map`))
  const path = join(partial.dir, partial.metadata[0])
  await json(path, prune(name, await read(path), main.replaceAll('\\', '/')))
  cases.push({ variant: 'partial', ...partial })
  const conflict = await controlled(full, join(base, 'conflict'), fixture)
  await json(join(conflict.dir, 'contradiction.json'), {
    inputs: { [fixture.challenge]: {} },
    outputs: {
      [`dist/${main.replaceAll('\\', '/')}`]: {
        inputs: { [fixture.challenge]: { bytesInOutput: 0 } },
      },
    },
  })
  conflict.metadata.push('contradiction.json')
  cases.push({ variant: 'conflict', ...conflict })
  if (fixture.packages.some((p) => p.owner)) {
    for (const mode of ['ambiguous', 'flattened']) {
      const altered = await controlled(full, join(base, mode), fixture)
      const edits = await rewriteNested(altered.dir, altered.answer.files, fixture, mode)
      cases.push(
        { variant: mode, ...altered, edits },
        { variant: `${mode}-maps`, ...altered, metadata: [], edits },
      )
    }
  }
  for (const entry of cases) {
    assert.deepEqual(await oracle(entry.dir, fixture), entry.answer)
    const paths = entry.answer.files.map((file) => `dist/${file.replaceAll('\\', '/')}`)
    const maps = ['bare', 'no-maps'].includes(entry.variant)
      ? []
      : paths
          .filter(
            (path) => entry.variant !== 'partial' || path !== `dist/${main.replaceAll('\\', '/')}`,
          )
          .map((p) => `${p}.map`)
    entry.inputSha256 = await filesDigest(entry.dir, [
      'package.json',
      'package-lock.json',
      ...paths,
      ...maps,
      ...entry.metadata,
    ])
  }
  return { cases, builds }
}
