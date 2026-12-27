// Follow-up controls. No part of this script is used in the main study.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  analyzeBuild,
  analyzeBuildWithSources,
  resolveNpm,
  verifyArtifact,
} from '../../dist/index.js'
import { bundle } from './bundlers.mjs'
import { bundlers } from './cases.mjs'
import { json, makeFixture, read } from './fixture.mjs'
import { fingerprints, lab, out } from './protocol.mjs'
import { digest } from './scoring.mjs'

const started = new Date().toISOString()
await mkdir(out, { recursive: true })
const root = await mkdtemp(join(out, 'controls-'))
process.chdir(root)
const hashes = await fingerprints()

async function compile(provider, id, fixture) {
  const dir = join(root, provider, id)
  await mkdir(dir, { recursive: true })
  await makeFixture(dir, fixture)
  const metadata = await bundle(provider, dir, fixture)
  const names = (await readdir(join(dir, 'dist'), { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) =>
      join(entry.parentPath, entry.name)
        .slice(join(dir, 'dist').length + 1)
        .replaceAll('\\', '/'),
    )
    .sort()
  const js = names.filter((file) => file.endsWith('.js'))
  assert.equal(js.length, 1)
  const file = js[0]
  const map = `${file}.map`
  assert(names.includes(map))
  const artifacts = await Promise.all(
    names.map(async (path) => ({
      path,
      content: await readFile(join(dir, 'dist', path)),
    })),
  )
  const input = {
    graph: await resolveNpm({ projectDir: dir, includeDev: true }),
    directory: 'dist',
    artifacts,
    metadata: [{ path: metadata, data: await read(join(dir, metadata)) }],
    lockfile: 'package-lock.json',
    manifests: [{ path: 'package.json', manifest: await read(join(dir, 'package.json')) }],
  }
  const code = artifacts.find((f) => f.path === file).content.toString('utf8')
  const trailer = code.match(/\/\/[#@] sourceMappingURL=[^\n]+\s*$/)?.[0]
  assert(trailer, 'Expected a linked map')
  return {
    input,
    file,
    map,
    code,
    trailer,
    body: code.slice(0, -trailer.length),
    source: await read(join(dir, 'dist', map)),
  }
}
function replace(input, path, content) {
  assert(input.artifacts.some((f) => f.path === path))
  return {
    ...input,
    artifacts: input.artifacts.map((f) => (f.path === path ? { path, content } : f)),
  }
}
function describe(analysis, only = () => true) {
  const rows = analysis.components.filter(only)
  const ids = (status) =>
    rows
      .filter((c) => c.delivery === status)
      .map((c) => `${c.name}@${c.version}`)
      .sort()
  return {
    confirmed: ids('confirmed'),
    excluded: ids('excluded'),
    issues: analysis.issues.map((v) => v.code),
  }
}
const nestedName = '@control/paired'
const owner = 'control-parent'
const value = (text) => `Object.freeze({entry:"${text}"})`
function twins(first, second) {
  return {
    name: 'control-twins',
    external: [],
    entry: `import {marker} from '${owner}';globalThis.control=marker`,
    packages: [
      { name: nestedName, version: '1.0.0', value: value(first) },
      { name: nestedName, version: '2.0.0', value: value(second), direct: false, owner },
      {
        name: owner,
        version: '1.0.0',
        dependencies: { [nestedName]: '2.0.0' },
        body: `export {marker} from '${nestedName}'`,
      },
    ],
  }
}

async function duplicate(provider) {
  const different = await compile(provider, 'different', twins('sample_A', 'sample_B'))
  const same = await compile(provider, 'same', twins('sample_B', 'sample_B'))
  const intervention = await compile(provider, 'intervention', twins('sample_B', 'sample_C'))
  for (const [actual, expected] of [
    [different, 'sample_B'],
    [same, 'sample_B'],
    [intervention, 'sample_C'],
  ])
    assert.deepEqual(actual.body.match(/sample_[ABC]/g), [expected])
  const cases = []
  for (const [copies, item] of [
    ['distinct', different],
    ['identical', same],
  ]) {
    const dir = item.input.graph.projectDir
    const base = `node_modules/${nestedName}/index.js`
    const nested = `node_modules/${owner}/${base}`
    const rootHash = digest(await readFile(join(dir, base)))
    const nestedHash = digest(await readFile(join(dir, nested)))
    assert.equal(rootHash === nestedHash, copies === 'identical')
    for (const path of ['original', 'ambiguous', 'incorrect']) {
      const map = structuredClone(item.source)
      let edits = 0
      map.sources = map.sources.map((s) => {
        if (path === 'original' || !s?.endsWith(nested)) return s
        edits++
        return s.slice(0, -nested.length) + (path === 'ambiguous' ? 'virtual/' : '') + base
      })
      assert.equal(edits, path === 'original' ? 0 : 1)
      const input = replace({ ...item.input, metadata: [] }, item.map, JSON.stringify(map))
      const filter = (c) => c.name === nestedName
      cases.push({
        copies,
        path,
        rootHash,
        nestedHash,
        edits,
        expected: `${nestedName}@2.0.0`,
        D: describe(analyzeBuild(input), filter),
        'D+': describe(await analyzeBuildWithSources(input), filter),
      })
    }
  }
  return {
    provider,
    bodies: [different, same, intervention].map((item) => digest(item.body)),
    cases,
  }
}

function single(id) {
  return {
    name: 'control-swap',
    external: [],
    entry: `import {marker} from 'control-${id}';globalThis.control=marker`,
    packages: ['a', 'b'].map((letter) => ({
      name: `control-${letter}`,
      version: '1.0.0',
      value: value(`choice_${letter}`),
    })),
  }
}
async function swap(provider) {
  const a = await compile(provider, 'first', single('a'))
  const b = await compile(provider, 'second', single('b'))
  assert.deepEqual(a.body.match(/choice_[ab]/g), ['choice_a'])
  assert.deepEqual(b.body.match(/choice_[ab]/g), ['choice_b'])
  const substituted = b.body + a.trailer
  assert.equal(Buffer.byteLength(substituted), Buffer.byteLength(a.code))
  const input = replace(a.input, a.file, substituted)
  const before = analyzeBuild(a.input)
  const after = analyzeBuild(input)
  const checked = verifyArtifact(before, input.artifacts)
  return {
    provider,
    path: a.file,
    bytes: Buffer.byteLength(a.code),
    expected: 'control-b@1.0.0',
    before: describe(before),
    independentSecond: describe(analyzeBuild(b.input)),
    stale: describe(after),
    verification: checked.status,
    changes: checked.changes,
  }
}
const duplicates = [],
  swaps = []
for (const provider of bundlers) {
  duplicates.push(await duplicate(provider))
  swaps.push(await swap(provider))
  console.log(provider, 'complete')
}
assert.deepEqual(await fingerprints(), hashes)
await json(join(out, 'controls.json'), {
  started,
  finished: new Date().toISOString(),
  node: process.version,
  ...hashes,
  script: digest(await readFile(join(lab, 'controls.mjs'))),
  duplicates,
  swaps,
})
