import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { cpus, release } from 'node:os'
import { join } from 'node:path'
import { bundlers, prepare } from './cases.mjs'
import { json, read } from './fixture.mjs'
import { csv, fingerprints, lab, methods, out, projects, repetitions, run } from './protocol.mjs'
import { aggregate, digest, score, unique } from './scoring.mjs'

const started = new Date().toISOString()
const split = process.argv[2]
const fixtures = await projects(split)
const hashes = await fingerprints()
await mkdir(out, { recursive: true })
const root = await mkdtemp(join(out, `${split}-`))
process.chdir(root)
const cases = []
const samples = []
const builds = []
const archive = {
  split,
  started,
  repetitions,
  ...hashes,
  dataset: digest(JSON.stringify(fixtures)),
  platform: {
    node: process.version,
    platform: process.platform,
    release: release(),
    arch: process.arch,
    cpu: cpus()[0]?.model,
  },
  tools: (await read(join(lab, 'package.json'))).devDependencies,
  projects: fixtures.map((f) => ({
    name: f.name,
    inventory: f.packages.map((pkg) => ({
      name: pkg.name,
      version: pkg.version,
      present: pkg.present,
    })),
  })),
  builds,
  cases,
}
for (const fixture of fixtures)
  for (const name of bundlers) {
    const generated = await prepare(name, root, fixture)
    builds.push(...generated.builds)
    for (const entry of generated.cases) {
      const caseId = [fixture.name, name, entry.variant].join('/')
      const item = { caseId, inputSha256: entry.inputSha256, edits: entry.edits, results: {} }
      const strategies = [...methods]
      if (['full', 'no-maps'].includes(entry.variant)) strategies.push('closed')
      for (let repetition = 0; repetition < repetitions; repetition++) {
        // Deterministic rotation distributes cold-cache and ordering effects.
        for (let index = 0; index < strategies.length; index++) {
          const method = strategies[(cases.length + index + repetition) % strategies.length]
          const measured = run(entry, method)
          const { sha256, decisions, ms, maxRssKiB } = measured
          score(entry.answer, decisions)
          if (method === 'A') assert.deepEqual(decisions.predicted, entry.answer.candidates)
          if (!item.results[method]) item.results[method] = decisions
          if (JSON.stringify(decisions) !== JSON.stringify(item.results[method])) {
            item.disagreements ??= []
            item.disagreements.push({ method, run: repetition + 1, decisions })
          }
          samples.push({ caseId, method, run: repetition + 1, sha256, ms, maxRssKiB })
        }
      }
      if (entry.replica) {
        const b = generated.builds.find((x) => x.variant === entry.variant)
        b.sameDecisions = {}
        for (const method of methods) {
          const repeat = run(entry.replica, method)
          b.sameDecisions[method] =
            JSON.stringify(repeat.decisions) === JSON.stringify(item.results[method])
        }
      }
      item.results = Object.fromEntries(strategies.map((method) => [method, item.results[method]]))
      cases.push(item)
    }
    console.log(fixture.name, name, `${cases.length} cases, ${samples.length} timed runs`)
  }
assert.deepEqual(await fingerprints(), hashes, 'Source changed during measurement')
const summaries = {}
for (const method of [...methods, 'closed']) {
  const rows = []
  for (const item of cases) {
    if (!item.results[method]) continue
    const fixture = archive.projects.find((p) => p.name === item.caseId.split('/')[0])
    const ids = (entries) => unique(entries.map((p) => `${p.name}@${p.version}`))
    const candidates = ids(fixture.inventory)
    const truth = ids(fixture.inventory.filter((p) => p.present))
    rows.push(score({ candidates, truth }, item.results[method]))
  }
  summaries[method] = aggregate(
    rows,
    samples.filter((s) => s.method === method),
  )
}
const raw = csv(samples)
const finished = new Date().toISOString()
await writeFile(join(out, `${split}.csv`), raw)
await json(join(out, `${split}.json`), {
  ...archive,
  finished,
  samplesSha256: digest(raw),
  summaries,
})
console.table(
  Object.fromEntries(
    Object.entries(summaries).map(
      ([m, { tp, fp, fn, precision, recall, f1, open, versionErrors }]) => [
        m,
        { tp, fp, fn, precision, recall, f1, open, versionErrors },
      ],
    ),
  ),
)
console.log('Study output', out)
