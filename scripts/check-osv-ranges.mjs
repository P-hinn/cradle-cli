// Compare with explicit sets of affected releases. The oracle uses ordinal
// positions, without SemVer parsing, range evaluation or network requests.
import assert from 'node:assert/strict'
import { resolveFindings } from '../dist/index.js'

const releases = [
  '0.0.0-0',
  '0.0.0',
  '0.9.9',
  '1.0.0-rc.2',
  '1.0.0-rc.10',
  '1.0.0',
  '1.0.1',
  '1.2.0',
  '1.2.5',
  '1.2.6',
  '1.2.7',
  '1.9.0',
  '1.10.0',
  '2.0.0-alpha.1',
  '2.0.0',
  '2.1.0',
  '2.11.0',
  '3.0.0',
  '3.0.1',
  '10.0.0',
]
const scores = {
  low: 'CVSS:3.1/AV:P/AC:H/PR:H/UI:R/S:U/C:L/I:N/A:N',
  critical: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H',
}
const name = 'range-study'
let seed = 0x52ca1e
const counts = { seed, advisories: 0, ranges: 0, versions: 0, copies: 0, fixes: 0, withheld: 0 }
function next(max) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  return (seed >>> 8) % max
}

function example(i) {
  const installed = next(releases.length - 1)
  const affected = new Set()
  const fixes = new Set()
  const rows = []
  let severity = 'low'
  function add(row, members) {
    const rating = next(3) === 0 ? 'critical' : 'low'
    if (rating === 'critical' && members.has(installed)) severity = rating
    for (const n of members) affected.add(n)
    rows.push({
      package: { name, ecosystem: 'npm' },
      severity: [{ type: 'CVSS_V3', score: scores[rating] }],
      ...row,
    })
  }
  for (let n = 1 + next(4); n > 0; n--) {
    const members = new Set()
    const ranges = []
    for (let k = 1 + next(3); k > 0; k--) {
      const start = next(releases.length - 1)
      const end = start + 1 + next(releases.length - start - 1)
      const kind = ['fixed', 'fixed', 'fixed', 'last_affected', 'limit', 'open'][next(6)]
      const events = [{ introduced: start === 0 ? '0' : releases[start] }]
      if (kind !== 'open') events.push({ [kind]: releases[end] })
      if (kind === 'fixed') fixes.add(end)
      const stop = kind === 'open' ? releases.length : kind === 'last_affected' ? end + 1 : end
      for (let j = start; j < stop; j++) members.add(j)
      if (next(2)) events.reverse()
      ranges.push({ type: next(2) ? 'SEMVER' : 'ECOSYSTEM', events })
      counts.ranges++
    }
    const versions = []
    for (let j = next(4); j > 0; j--) {
      const release = next(releases.length)
      members.add(release)
      versions.push(releases[release])
      counts.versions++
    }
    add({ ranges, versions }, members)
  }
  if (!affected.has(installed)) {
    add({ versions: [releases[installed]] }, new Set([installed]))
    counts.versions++
  }
  const targets = [...fixes].filter((n) => n > installed).sort((a, b) => a - b)
  const best = targets.find((n) => !affected.has(n))
  if (best !== undefined) counts.fixes++
  if (targets.length && best !== targets[0]) counts.withheld++
  const version = releases[installed]
  const components = ['left', 'right'].map((bomRef) => ({
    bomRef,
    name,
    version,
    purl: `pkg:npm/${name}@${version}`,
    direct: true,
  }))
  const graph = {
    root: { name: 'application', bomRef: 'app' },
    components,
    edges: new Map([['app', new Set(['left', 'right'])]]),
  }
  for (const order of [rows, rows.toReversed()]) {
    const record = { id: `local-${i}`, affected: order }
    const result = resolveFindings(graph, new Map([[`${name}@${version}`, [record]]]))
    assert.deepEqual(
      result.map((f) => f.component.bomRef),
      ['left', 'right'],
    )
    for (const f of result) {
      assert.equal(f.fixedIn, releases[best], `fix at case ${i}, ${version}`)
      assert.equal(f.severity, severity, `score at case ${i}, ${version}`)
      counts.copies++
    }
  }
  counts.advisories++
}

for (let i = 0; i < 10000; i++) example(i)
console.log(JSON.stringify(counts))
