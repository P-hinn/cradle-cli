// Recompute the file and build counts from recorded candidate indices.
// A package appearing in two files supplies two observations at file level.
import assert from 'node:assert/strict'
import { aggregate, score, unique } from './scoring.mjs'

export function chunkScores({ run, cases }) {
  const summary = {}
  for (const id of run.strategy) {
    const builds = [],
      chunks = [],
      samples = []
    for (const entry of cases) {
      const { files, candidates } = entry
      assert.deepEqual(candidates, unique(candidates))
      const names = (indices) =>
        indices.map((index) => {
          assert(Number.isInteger(index) && index >= 0 && index < candidates.length)
          return candidates[index]
        })
      const data = entry.results[id]
      const truth = unique(files.flatMap((f) => names(f.truth)))
      const predicted = names(data.predicted)
      const confirmed = names(data.confirmed)
      builds.push(
        score({ truth, candidates }, { predicted, confirmed, conflicts: names(data.conflicts) }),
      )
      assert.equal(data.samples.length, run.repetitions)
      for (const [ms, maxRssKiB] of data.samples) {
        assert(Number.isFinite(ms) && ms > 0)
        assert(Number.isInteger(maxRssKiB) && maxRssKiB > 0)
        samples.push({ ms, maxRssKiB })
      }
      if (id === 'A') {
        assert.deepEqual(data.chunks, [])
        continue
      }
      assert.equal(data.chunks.length, files.length)
      assert.deepEqual(unique(data.chunks.flatMap((row) => names(row[1]))), confirmed)
      for (const [i, [positive, verified]] of data.chunks.entries()) {
        chunks.push(
          score(
            { truth: names(files[i].truth), candidates },
            { predicted: names(positive), confirmed: names(verified) },
          ),
        )
      }
    }
    summary[id] = {
      build: aggregate(builds, samples),
      file: chunks.length ? aggregate(chunks) : null,
    }
  }
  return summary
}
