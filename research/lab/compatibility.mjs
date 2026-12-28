// Compare both producers on the same freshly generated inputs. All imports of
// snapshots and documents use the candidate reader, including the 1.1.0 files.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import * as candidate from '../../dist/index.js'
import { validateBom, validateSpdx } from '../../test/support/schema.ts'
import { bundlers, prepare } from './cases.mjs'
import { json, read } from './fixture.mjs'
import { lab, out, projects, repo } from './protocol.mjs'
import { digest, unique } from './scoring.mjs'

const started = new Date().toISOString()
const dist = process.argv[2]
assert(dist, 'Pass the dist directory of the installed cradle-cli@1.1.0 release.')
const release = {
  'index.js': '319eabd299529c67d06e7854b3239701072d311f0e4e4d87f663d02152d2c948',
  'sarif-D85jGizN.js': 'eb4f37ff0593614b01a03af31bfe2acb2e10c3beb8f1773d61a418fb2b6cba78',
}
const sha = async (path) => digest(await readFile(path))
for (const [file, hash] of Object.entries(release))
  assert.equal(await sha(resolve(dist, file)), hash, file)
const baseline = await import(pathToFileURL(resolve(dist, 'index.js')).href)
const fingerprint = () =>
  JSON.parse(
    execFileSync(process.execPath, [join(lab, 'chunks.mjs'), '--fingerprint'], {
      cwd: repo,
      encoding: 'utf8',
    }),
  )
const source = fingerprint()
const bundles = {}
for (const file of (await readdir(join(repo, 'dist'))).sort()) {
  if (file.endsWith('.js')) bundles[file] = await sha(join(repo, 'dist', file))
}
const methods = {
  A: 'lockfile',
  B: 'metadata',
  C: 'sourcemap',
  D: 'combined',
  'D+': 'combined',
  closed: 'combined',
}

// Match the frozen worker's view of each method without passing the answer to
// either implementation. Keep the original protocol and its hashes intact.
async function inputs({ dir, metadata }, id) {
  const method = methods[id]
  assert(method)
  const maps = method === 'sourcemap' || method === 'combined'
  const artifacts = []
  if (method !== 'lockfile') {
    const files = await readdir(join(dir, 'dist'), { recursive: true })
    for (const file of files.sort()) {
      if (file.endsWith('.js') || (maps && file.endsWith('.js.map'))) {
        artifacts.push({
          path: file.replaceAll('\\', '/'),
          content: await readFile(join(dir, 'dist', file)),
        })
      }
    }
  }
  const records = []
  if (method === 'metadata' || method === 'combined') {
    for (const path of metadata) {
      const bytes = await readFile(join(dir, path))
      records.push({ path, data: JSON.parse(bytes.toString('utf8')), sha256: digest(bytes) })
    }
  }
  return {
    directory: 'dist',
    artifacts,
    lockfile: 'package-lock.json',
    manifests: [{ path: 'package.json', manifest: await read(join(dir, 'package.json')) }],
    metadata: records,
    method,
    completeMetadata: id === 'closed',
  }
}

function decisions(result) {
  const names = (predicate) =>
    unique(
      result.components
        .filter((c) => c.version && predicate(c))
        .map((c) => `${c.name}@${c.version}`),
    )
  return {
    predicted: names((c) =>
      result.method === 'lockfile'
        ? c.state === 'RESOLVED'
        : ['BUILD_INCLUDED', 'ARTIFACT_CONFIRMED'].includes(c.state),
    ),
    confirmed: names((c) => c.delivery === 'confirmed'),
    excluded: names((c) => c.delivery === 'excluded'),
    conflicts: names((c) => c.conflicts.length),
    issues: unique(result.issues.map((i) => i.code)),
    closed: result.completeMetadata,
  }
}

async function check(api, entry, id, expected, context, counts) {
  const graph = await api.resolveNpm({ projectDir: entry.dir, includeDev: true })
  const request = { graph, ...(await inputs(entry, id)) }
  const analysis =
    id === 'D+' ? await api.analyzeBuildWithSources(request) : api.analyzeBuild(request)
  assert.deepEqual(decisions(analysis), expected, context)
  const snapshot = candidate.parseBuildAnalysis(JSON.stringify(analysis))
  assert.deepEqual(snapshot, analysis, context)
  assert.deepEqual(candidate.compareBuilds(analysis, snapshot).kinds, [], context)
  assert.deepEqual(candidate.artifactCoverage(snapshot), api.artifactCoverage(analysis), context)
  const verification = candidate.verifyArtifact(snapshot, request.artifacts)
  assert.equal(verification.status, request.artifacts.length ? 'match' : 'unverifiable', context)
  assert.deepEqual(verification.changes, [], context)
  counts.snapshots++
  for (const confirmedOnly of [false, true]) {
    const options = {
      timestamp: started,
      serialNumber: 'urn:uuid:11111111-2222-4333-8444-555555555555',
      build: { analysis, confirmedOnly },
    }
    const identity = (c) => [c.name, c.version]
    const inventory = analysis.components
      .filter((c) => (confirmedOnly ? c.delivery === 'confirmed' : c.stages.includes('RESOLVED')))
      .map(identity)
      .sort()
    for (const specVersion of ['1.6', '1.7', 'spdx']) {
      const label = `${context} ${confirmedOnly ? 'artifact' : 'inventory'} ${specVersion}`
      const spdx = specVersion === 'spdx'
      const doc = spdx
        ? api.buildSpdx(graph, options)
        : api.buildBom(graph, { ...options, specVersion })
      const raw = JSON.stringify(doc)
      const parsed = JSON.parse(raw)
      const validation = spdx ? validateSpdx(parsed) : validateBom(parsed, specVersion)
      assert.deepEqual(validation.errors, [], label)
      assert.equal(validation.valid, true, label)
      const comparison = candidate.sbomQuality(raw, snapshot).comparison
      assert.equal(comparison.binding, 'match', label)
      assert.equal(comparison.inventoryMatches, true, label)
      assert.equal(comparison.projectMatches, true, label)
      const imported = candidate.readSbom(raw, { projectDir: entry.dir, path: 'document.json' })
      assert.deepEqual(imported.components.map(identity).sort(), inventory, label)
      counts.documents++
    }
  }
  return analysis
}

// Preserve field-level drift even if the scored decision sets are equal.
// Array indices are collapsed in the field names, never in the comparison.
function compare(left, right, changes, path = '') {
  if (isDeepStrictEqual(left, right)) return
  if (
    left &&
    right &&
    typeof left === 'object' &&
    typeof right === 'object' &&
    Array.isArray(left) === Array.isArray(right)
  ) {
    for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
      compare(
        left[key],
        right[key],
        changes,
        Array.isArray(left) ? `${path}[]` : path ? `${path}.${key}` : key,
      )
    }
  } else changes[path] = (changes[path] ?? 0) + 1
}

async function paired(root, split) {
  const archive = await read(join(lab, '../data', `${split}.json`))
  const pending = new Map(archive.cases.map((item) => [item.caseId, item]))
  const inputsChanged = []
  const drift = {}
  const hashes = []
  const counts = { snapshots: 0, documents: 0 }
  let identical = 0
  for (const fixture of await projects(split)) {
    for (const bundler of bundlers) {
      const { cases } = await prepare(bundler, root, fixture)
      for (const entry of cases) {
        const id = [fixture.name, bundler, entry.variant].join('/')
        const item = pending.get(id)
        assert(pending.delete(id), id)
        if (item.inputSha256 !== entry.inputSha256) inputsChanged.push(id)
        for (const [method, expected] of Object.entries(item.results)) {
          const key = `${id}:${method}`
          const a = await check(baseline, entry, method, expected, `1.1.0 ${key}`, counts)
          const b = await check(candidate, entry, method, expected, `candidate ${key}`, counts)
          const before = digest(JSON.stringify(a))
          const after = digest(JSON.stringify(b))
          hashes.push([key, entry.inputSha256, before, after])
          if (before === after) identical++
          else {
            const changes = {}
            compare(a, b, changes)
            if (!Object.keys(changes).length) changes['property order'] = 1
            for (const [field, n] of Object.entries(changes)) {
              drift[field] ??= { entries: 0, groups: 0, example: key }
              const count = drift[field]
              count.entries += n
              count.groups++
            }
          }
        }
      }
      console.log(fixture.name, bundler, hashes.length)
    }
  }
  assert.equal(pending.size, 0)
  return {
    cases: archive.cases.length,
    inputsChanged,
    groups: hashes.length,
    identical,
    ...counts,
    drift,
    sha256: digest(JSON.stringify(hashes)),
  }
}

await mkdir(out, { recursive: true })
const root = await mkdtemp(join(out, 'compatibility-'))
const cwd = process.cwd()
try {
  // Match study.mjs so relative paths embedded by the bundlers have the
  // same base as the archived experiment.
  process.chdir(root)
  const splits = {}
  for (const split of ['development', 'validation']) splits[split] = await paired(root, split)
  assert.deepEqual(fingerprint(), source)
  await json(join(out, 'compatibility.json'), {
    started,
    finished: new Date().toISOString(),
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    procedure: await sha(new URL(import.meta.url)),
    validator: await sha(join(repo, 'test/support/schema.ts')),
    release,
    bundles,
    source,
    splits,
  })
} finally {
  process.chdir(cwd)
  await rm(root, { recursive: true, force: true })
}
