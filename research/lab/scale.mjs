// Exploratory stress run, separate from the held-out accuracy measurements.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { bundle } from './bundlers.mjs'
import { filesDigest } from './cases.mjs'
import { json, makeFixture, oracle } from './fixture.mjs'
import { fingerprints, out, repetitions, run } from './protocol.mjs'
import { aggregate, score, unique } from './scoring.mjs'

const started = new Date().toISOString()
const methods = ['A', 'B', 'C', 'D']
const results = []
await mkdir(out, { recursive: true })
const root = await mkdtemp(join(out, 'scale-'))
for (const count of [64, 512, 2048]) {
  const packages = Array.from({ length: count }, (_, i) => ({
    name: `stress-package-${i}`,
    version: '1.0.0',
    present: i % 4 !== 0,
  }))
  const imports = packages.map((p, i) => `import {marker as m${i}} from "${p.name}"`)
  const live = packages.flatMap((p, i) => (p.present ? [`m${i}`] : []))
  const fixture = {
    name: `stress-${count}`,
    packages,
    external: [],
    entry: `${imports.join('\n')}\nglobalThis.live=[${live.join(',')}]`,
  }
  const dir = join(root, fixture.name)
  await makeFixture(dir, fixture)
  const metadata = await bundle('esbuild', dir, fixture)
  const answer = await oracle(dir, fixture)
  const files = ['package.json', 'package-lock.json', 'dist/main.js', 'dist/main.js.map', metadata]
  const sizes = Object.fromEntries(
    await Promise.all(files.map(async (file) => [file, (await stat(join(dir, file))).size])),
  )
  const entry = {
    count,
    retained: live.length,
    sizes,
    inputSha256: await filesDigest(dir, files),
    results: {},
  }
  const observations = []
  for (let i = 0; i < repetitions; i++)
    for (let j = 0; j < methods.length; j++) {
      const method = methods[(i + j) % methods.length]
      const { ms, maxRssKiB, sha256, decisions } = run({ dir, metadata: [metadata] }, method)
      observations.push({
        method,
        run: i + 1,
        ms,
        maxRssKiB,
        sha256,
        counts: score(answer, decisions),
      })
    }
  for (const method of methods) {
    const trials = observations.filter((o) => o.method === method)
    const { counts } = trials[0]
    assert(trials.every((t) => JSON.stringify(t.counts) === JSON.stringify(counts)))
    entry.results[method] = {
      summary: aggregate([counts], trials),
      stable: unique(trials.map((t) => t.sha256)).length === 1,
      trials: trials.map(({ run, ms, maxRssKiB, sha256 }) => ({ run, ms, maxRssKiB, sha256 })),
    }
    console.log(
      count,
      method,
      entry.results[method].summary.msMedian,
      entry.results[method].summary.rssMiBMedian,
      counts.tp,
      counts.fp,
      counts.fn,
    )
  }
  results.push(entry)
}
await json(join(out, 'scale.json'), {
  started,
  finished: new Date().toISOString(),
  node: process.version,
  ...(await fingerprints()),
  results,
})
