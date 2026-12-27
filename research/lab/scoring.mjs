import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

export const unique = (items) => [...new Set(items)].sort()
export const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
const name = (id) => id.slice(0, id.lastIndexOf('@'))
const ratio = (x, n) => (n ? x / n : null)
export function score({ truth, candidates }, result) {
  const { predicted, confirmed = [], excluded = [], conflicts = [] } = result
  for (const list of [predicted, truth, candidates, confirmed, excluded, conflicts])
    assert.deepEqual(list, unique(list))
  assert(truth.every((id) => candidates.includes(id)))
  assert(confirmed.every((id) => predicted.includes(id)))
  assert(excluded.every((id) => !predicted.includes(id)))
  const fp = predicted.filter((id) => !truth.includes(id))
  const versionErrors = fp.filter((id) => truth.some((actual) => name(id) === name(actual)))
  return {
    candidates: candidates.length,
    tp: predicted.length - fp.length,
    fp: fp.length,
    fn: truth.filter((id) => !predicted.includes(id)).length,
    open: candidates.filter((id) => !predicted.includes(id) && !excluded.includes(id)).length,
    deliveryUnknown: candidates.filter((id) => !confirmed.includes(id) && !excluded.includes(id))
      .length,
    versionErrors: versionErrors.length,
    confirmed: confirmed.length,
    wrongConfirmed: confirmed.filter((id) => !truth.includes(id)).length,
    excluded: excluded.length,
    wrongExcluded: excluded.filter((id) => truth.includes(id)).length,
    conflicts: conflicts.length,
  }
}
export function percentile(values, fraction) {
  if (!values.length) return null
  const v = values.toSorted((a, b) => a - b)
  const index = (v.length - 1) * fraction
  const a = Math.floor(index)
  return v[a] + (v[Math.ceil(index)] - v[a]) * (index - a)
}
export function aggregate(rows, samples = []) {
  assert(rows.length > 0)
  const counts = Object.fromEntries(
    Object.keys(rows[0]).map((k) => [k, rows.reduce((n, x) => n + x[k], 0)]),
  )
  const { tp, fp, fn, candidates, open, deliveryUnknown } = counts
  const ms = samples.map((s) => s.ms)
  const rss = samples.map((s) => s.maxRssKiB / 1024)
  return {
    cases: rows.length,
    ...counts,
    precision: ratio(tp, tp + fp),
    recall: ratio(tp, tp + fn),
    f1: ratio(2 * tp, 2 * tp + fp + fn),
    openRate: ratio(open, candidates),
    deliveryUnknownRate: ratio(deliveryUnknown, candidates),
    samples: samples.length,
    msMedian: percentile(ms, 0.5),
    msP95: percentile(ms, 0.95),
    rssMiBMedian: percentile(rss, 0.5),
    rssMiBMax: rss.length ? Math.max(...rss) : null,
  }
}
