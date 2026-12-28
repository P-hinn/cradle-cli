// Supplementary replay on known cases. Keep the original worker and every
// published result unchanged. Only our own synthetic packages are built.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { analyzeBuildWithSources, parseBuildAnalysis, resolveNpm } from '../../dist/index.js'
import { bundlers, prepare } from './cases.mjs'
import { json, read } from './fixture.mjs'
import { fingerprints, out, projects, run } from './protocol.mjs'
import { aggregate, digest, score, unique } from './scoring.mjs'

const modes = {
  standard: {},
  versions: { reviewVersions: true },
  reexports: { reviewReexports: true },
  both: { reviewVersions: true, reviewReexports: true },
}
async function measure({ dir, metadata }) {
  const dist = join(dir, 'dist')
  const artifacts = []
  for (const file of (await readdir(dist, { recursive: true })).sort()) {
    if (/\.js(?:\.map)?$/.test(file))
      artifacts.push({
        path: file.replaceAll('\\', '/'),
        content: await readFile(join(dist, file)),
      })
  }
  const input = {
    graph: await resolveNpm({ projectDir: dir, includeDev: true }),
    directory: 'dist',
    artifacts,
    metadata: await Promise.all(
      metadata.map(async (path) => {
        const bytes = await readFile(join(dir, path))
        return { path, data: JSON.parse(bytes.toString('utf8')), sha256: digest(bytes) }
      }),
    ),
    manifests: [{ path: 'package.json', manifest: await read(join(dir, 'package.json')) }],
    lockfile: 'package-lock.json',
  }
  const values = {}
  for (const [kind, settings] of Object.entries(modes)) {
    const request = { ...input, ...settings }
    const bytes = JSON.stringify(await analyzeBuildWithSources(request))
    assert.equal(JSON.stringify(await analyzeBuildWithSources(request)), bytes)
    const result = parseBuildAnalysis(bytes)
    const select = (accept) =>
      unique(
        result.components
          .filter((c) => c.version && accept(c))
          .map((c) => `${c.name}@${c.version}`),
      )
    const decisions = {
      predicted: select((c) => c.state === 'BUILD_INCLUDED' || c.delivery === 'confirmed'),
      confirmed: select((c) => c.delivery === 'confirmed'),
      excluded: select((c) => c.delivery === 'excluded'),
      conflicts: select((c) => c.conflicts.length),
      issues: unique(result.issues.map((i) => i.code)),
      closed: result.completeMetadata,
    }
    values[kind] = { sha256: digest(bytes), decisions }
    assert(decisions.confirmed.every((id) => values.standard.decisions.confirmed.includes(id)))
    assert.deepEqual(decisions.excluded, values.standard.decisions.excluded)
  }
  return values
}

const started = new Date().toISOString()
const source = await fingerprints()
await mkdir(out, { recursive: true })
const root = await mkdtemp(join(out, 'version-review-'))
const cwd = process.cwd()
const splits = {}
try {
  process.chdir(root)
  for (const split of ['development', 'validation']) {
    const rows = []
    const changes = []
    const fixtures = await projects(split)
    for (const fixture of fixtures)
      for (const bundler of bundlers) {
        const generated = await prepare(bundler, root, fixture)
        for (const entry of generated.cases) {
          const id = [fixture.name, bundler, entry.variant].join('/')
          const values = await measure(entry)
          const legacy = run(entry, 'D+')
          assert.equal(values.standard.sha256, legacy.sha256, id)
          assert.deepEqual(values.standard.decisions, legacy.decisions, id)
          const row = { id, inputSha256: entry.inputSha256 }
          for (const [kind, result] of Object.entries(values)) {
            row[kind] = { sha256: result.sha256, scores: score(entry.answer, result.decisions) }
            if (!isDeepStrictEqual(values.standard.decisions, result.decisions))
              changes.push({
                id,
                kind,
                truth: entry.answer.truth,
                before: values.standard.decisions,
                after: result.decisions,
              })
          }
          rows.push(row)
        }
      }
    const totals = {}
    for (const kind of Object.keys(modes)) {
      const { samples, ...summary } = aggregate(rows.map((r) => r[kind].scores))
      totals[kind] = Object.fromEntries(Object.entries(summary).filter(([, v]) => v !== null))
    }
    splits[split] = {
      fixtureSha256: digest(JSON.stringify(fixtures)),
      rowsSha256: digest(JSON.stringify(rows)),
      totals,
      changes,
    }
    console.log(split, rows.length, 'cases', changes.length, 'differences from D+')
  }
} finally {
  process.chdir(cwd)
  await rm(root, { recursive: true, force: true })
}
assert.deepEqual(await fingerprints(), source)
await json(join(out, 'version-review.json'), {
  started,
  finished: new Date().toISOString(),
  node: process.version,
  platform: process.platform,
  arch: process.arch,
  ...source,
  procedure: digest(await readFile(new URL(import.meta.url))),
  modes,
  splits,
})
