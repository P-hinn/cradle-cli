import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { json, read } from './fixture.mjs'
import { fingerprints, lab, out, parseCsv, repo } from './protocol.mjs'
import { digest, unique } from './scoring.mjs'

const baseline = join(lab, '../data')
const regression = process.argv[2] === '--regression'
const repeat = resolve(process.argv[regression ? 3 : 2] ?? out)
const record = { compared: new Date().toISOString(), splits: {} }
// A regression check uses the current implementation on known data. Keep
// the original replication check strict and its output file independent.
const currentHashes = regression ? await fingerprints() : undefined
if (regression) {
  record.mode = 'regression'
  record.additionalSources = {}
  for (const file of ['src/core/resolve/installation.ts', 'src/core/resolve/detect.ts']) {
    record.additionalSources[file] = digest(await readFile(join(repo, file)))
  }
}
for (const split of ['development', 'validation']) {
  async function load(dir) {
    // Recalculate all published totals before comparing case-level decisions.
    execFileSync(process.execPath, [join(lab, 'verify.mjs'), split, dir])
    const archive = await read(join(dir, `${split}.json`))
    const trials = parseCsv(await readFile(join(dir, `${split}.csv`), 'utf8'))
    const hashes = new Map()
    for (const { caseId, method, sha256 } of trials) {
      const key = `${caseId}:${method}`
      if (!hashes.has(key)) hashes.set(key, [])
      hashes.get(key).push(sha256)
    }
    return { archive, hashes }
  }
  const { archive: a, hashes: first } = await load(baseline)
  const { archive: b, hashes: second } = await load(repeat)
  for (const key of ['dataset', 'tools', 'projects', 'repetitions'])
    assert.deepEqual(b[key], a[key], key)
  assert.equal(b.engine, currentHashes?.engine ?? a.engine, 'engine')
  if (regression) assert.equal(b.protocol, currentHashes.protocol, 'protocol')
  assert.deepEqual([...first.keys()].sort(), [...second.keys()].sort())
  const cases = new Map(b.cases.map((c) => [c.caseId, c]))
  const pairs = []
  const differences = []
  const changedInputs = {}
  const changedAnalyses = {}
  let equalInputs = 0
  for (const old of a.cases) {
    const current = cases.get(old.caseId)
    assert(current)
    if (old.inputSha256 === current.inputSha256) equalInputs++
    else changedInputs[old.caseId] = current.inputSha256
    for (const [method, decisions] of Object.entries(old.results)) {
      const key = `${old.caseId}:${method}`
      const identical = isDeepStrictEqual(decisions, current.results[method])
      if (!identical) differences.push(key)
      const sameHashes = isDeepStrictEqual(first.get(key), second.get(key))
      if (!sameHashes) changedAnalyses[key] = unique(second.get(key))
      pairs.push({
        method,
        identical,
        stable: unique(second.get(key)).length === 1,
        sameHashes,
      })
    }
  }
  const counts = (rows) => ({
    groups: rows.length,
    identicalDecisions: rows.filter((p) => p.identical).length,
    stableWithinRepeat: rows.filter((p) => p.stable).length,
    identicalAnalysisHashes: rows.filter((p) => p.sameHashes).length,
  })
  record.splits[split] = {
    started: b.started,
    finished: b.finished,
    platform: b.platform,
    dataset: b.dataset,
    engine: b.engine,
    ...(regression ? { initialEngine: a.engine } : {}),
    repetitions: b.repetitions,
    initialProtocol: a.protocol,
    repeatedProtocol: b.protocol,
    initialSamplesSha256: a.samplesSha256,
    repeatedSamplesSha256: b.samplesSha256,
    cases: b.cases.length,
    equalInputs,
    ...counts(pairs),
    byMethod: Object.fromEntries(
      Object.keys(a.summaries).map((id) => [id, counts(pairs.filter((p) => p.method === id))]),
    ),
    changedInputs,
    changedAnalyses,
    differences,
    disagreements: b.cases.filter((c) => c.disagreements).map((c) => c.caseId),
  }
  const { disagreements, stableWithinRepeat, groups } = record.splits[split]
  if (regression && (differences.length || disagreements.length || stableWithinRepeat !== groups))
    process.exitCode = 1
  console.log(split, { equalInputs, ...counts(pairs), differences })
}
const major = record.splits.validation.platform.node.split('.')[0].slice(1)
assert.match(major, /^\d+$/)
assert.deepEqual(record.splits.development.platform, record.splits.validation.platform)
await mkdir(out, { recursive: true })
const platform = record.splits.validation.platform.platform
assert.match(platform, /^[a-z0-9]+$/)
const label = platform === 'darwin' ? '' : `${platform}-`
const prefix = regression ? 'regression' : 'replication'
await json(join(out, `${prefix}-${label}node${major}.json`), record)
