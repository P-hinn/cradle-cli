import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { historicalProtocol } from './archive.mjs'
import { bundlers } from './cases.mjs'
import { read } from './fixture.mjs'
import { fingerprints, methods, native, out, parseCsv, projects } from './protocol.mjs'
import { aggregate, digest, score, unique } from './scoring.mjs'

const [split, dir = out] = process.argv.slice(2)
const archive = await read(resolve(dir, `${split}.json`))
const raw = await readFile(resolve(dir, `${split}.csv`), 'utf8')
const samples = parseCsv(raw)
assert.equal(archive.split, split)
assert.equal(archive.samplesSha256, digest(raw))
assert.equal(archive.dataset, digest(JSON.stringify(await projects(split))))
const hashes = await fingerprints()
console.log(
  'Matches current method',
  hashes.engine === archive.engine,
  'current protocol',
  hashes.protocol === archive.protocol,
  'protocol using the archived lab lockfile',
  (await historicalProtocol()) === archive.protocol,
)
const answers = new Map(
  archive.projects.map((project) => {
    const ids = (list) => unique(list.map((p) => `${p.name}@${p.version}`))
    return [
      project.name,
      {
        candidates: ids(project.inventory),
        truth: ids(project.inventory.filter((p) => p.present)),
      },
    ]
  }),
)
const byCase = new Map()
for (const s of samples) {
  assert(/^[a-f0-9]{64}$/.test(s.sha256))
  assert(s.ms > 0 && s.maxRssKiB > 0)
  const key = `${s.caseId}:${s.method}`
  const list = byCase.get(key) ?? []
  list.push(s)
  byCase.set(key, list)
}
const all = []
const seen = new Set()
let stable = 0
for (const entry of archive.cases) {
  const [project, bundler, variant] = entry.caseId.split('/')
  assert(answers.has(project) && bundlers.includes(bundler) && variant)
  assert(!seen.has(entry.caseId))
  seen.add(entry.caseId)
  const answer = answers.get(project)
  assert.deepEqual(entry.results.A.predicted, answer.candidates)
  for (const method of methods) assert(entry.results[method])
  for (const [method, result] of Object.entries(entry.results)) {
    const key = `${entry.caseId}:${method}`
    const trials = byCase.get(key)
    assert(trials, key)
    assert.deepEqual(
      trials.map((t) => t.run),
      Array.from({ length: archive.repetitions }, (_, i) => i + 1),
    )
    if (unique(trials.map((t) => t.sha256)).length === 1) stable++
    const counts = score(answer, result)
    assert.equal(counts.tp + counts.fp, result.predicted.length)
    assert.equal(counts.tp + counts.fn, answer.truth.length)
    assert(counts.fp >= counts.versionErrors)
    all.push({ method, project, bundler, variant, counts, trials })
  }
}
assert.equal(all.length, byCase.size)
assert.equal(archive.builds.length, answers.size * bundlers.length * native.length)
const equality = {}
for (const key of ['payload', 'bodies', 'maps', 'metadata'])
  equality[key] = archive.builds.filter((b) => b.first[key] === b.replica[key]).length
const agreement = Object.fromEntries(
  methods.map((m) => [m, archive.builds.filter((b) => b.sameDecisions[m]).length]),
)
console.log({
  cases: seen.size,
  runs: samples.length,
  stable,
  comparisons: byCase.size,
  replicas: archive.builds.length,
  equality,
  agreement,
})

const display = ({
  cases,
  candidates,
  tp,
  fp,
  fn,
  precision,
  recall,
  f1,
  open,
  deliveryUnknown,
  versionErrors,
  confirmed,
  wrongConfirmed,
  excluded,
  wrongExcluded,
  conflicts,
  msMedian,
  msP95,
  rssMiBMedian,
  rssMiBMax,
}) => {
  const f = (n) => (n === null ? '-' : n.toFixed(4))
  return [
    cases,
    candidates,
    tp,
    fp,
    fn,
    f(precision),
    f(recall),
    f(f1),
    open,
    deliveryUnknown,
    versionErrors,
    confirmed,
    wrongConfirmed,
    excluded,
    wrongExcluded,
    conflicts,
    f(msMedian),
    f(msP95),
    f(rssMiBMedian),
    f(rssMiBMax),
  ].join(',')
}
console.log(
  'group,method,cases,candidates,tp,fp,fn,precision,recall,f1,open,deliveryUnknown,versionErrors,confirmed,wrongConfirmed,excluded,wrongExcluded,conflicts,msMedian,msP95,rssMiBMedian,rssMiBMax',
)
function print(group, subset) {
  for (const method of [...methods, 'closed']) {
    const rows = subset.filter((t) => t.method === method)
    if (rows.length === 0) continue
    const totals = aggregate(
      rows.map((r) => r.counts),
      rows.flatMap((r) => r.trials),
    )
    if (group === 'all') assert.deepEqual(totals, archive.summaries[method])
    console.log([group, method, display(totals)].join(','))
  }
}
print('all', all)
print(
  'native',
  all.filter((t) => native.includes(t.variant)),
)
print(
  'controlled',
  all.filter((t) => !native.includes(t.variant)),
)
for (const k of ['project', 'bundler', 'variant'])
  for (const label of unique(all.map((row) => row[k]))) {
    const rows = all.filter((row) => row[k] === label)
    print(label, rows)
    if (k === 'bundler')
      print(
        `${label}-native`,
        rows.filter((r) => native.includes(r.variant)),
      )
  }
console.log('Checked', join(dir, `${split}.csv`))
