import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { bundlers } from './cases.mjs'
import { read } from './fixture.mjs'
import { lab, methods, native } from './protocol.mjs'
import { aggregate, digest, score, unique } from './scoring.mjs'

const data = (id) => read(join(lab, '../data', `${id}.json`))
const report = await readFile(join(lab, '../RESULTS.md'), 'utf8')
const rows = report
  .split('\n')
  .filter((s) => s.startsWith('| '))
  .map((s) =>
    s
      .split('|')
      .slice(1, -1)
      .map((cell) => cell.trim()),
  )
const fixed = (x, decimals = 2) =>
  x.toLocaleString('de-DE', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
const rate = (x) => `${fixed(x * 100)} %`
function check(values, skip = 0) {
  const cells = values.map(String)
  assert(
    rows.some(
      (r) => r.length === cells.length + skip && cells.every((value, i) => value === r[i + skip]),
    ),
    cells.join(' | '),
  )
}
for (const split of ['development', 'validation']) {
  test(`published ${split} accuracy, abstention and resource figures match the verified aggregates`, async () => {
    const { summaries } = await data(split)
    for (const id of methods) {
      const m = summaries[id]
      check(
        [
          m.tp,
          m.fp,
          m.fn,
          fixed(m.precision, 4),
          fixed(m.recall, 4),
          fixed(m.f1, 4),
          rate(m.openRate),
          m.versionErrors,
        ],
        1,
      )
      check(
        [id, m.samples, ...[m.msMedian, m.msP95, m.rssMiBMedian, m.rssMiBMax].map((x) => fixed(x))],
        1,
      )
      if (split === 'validation')
        check([
          id,
          m.confirmed,
          m.wrongConfirmed,
          `${m.deliveryUnknown} (${rate(m.deliveryUnknownRate)})`,
          m.conflicts,
        ])
    }
  })
}
test('validation subgroups and per-bundler counts follow the recorded decisions', async () => {
  const validation = await data('validation')
  function totals(entries, method) {
    return aggregate(
      entries.map((entry) => {
        const project = validation.projects.find((p) => entry.caseId.startsWith(`${p.name}/`))
        const ids = (list) => unique(list.map((p) => `${p.name}@${p.version}`))
        const candidates = ids(project.inventory)
        const truth = ids(project.inventory.filter((p) => p.present))
        return score({ candidates, truth }, entry.results[method])
      }),
    )
  }
  const variant = (entry) => entry.caseId.split('/')[2]
  const originals = validation.cases.filter((e) => native.includes(variant(e)))
  const controlled = validation.cases.filter((e) => !native.includes(variant(e)))
  const subsets = ['full', 'readable', 'no-maps', 'partial', 'conflict', 'bare']
  for (const entries of [
    originals,
    controlled,
    ...subsets.map((v) => validation.cases.filter((e) => variant(e) === v)),
  ]) {
    check([entries.length, ...methods.map((id) => fixed(totals(entries, id).f1, 4))], 1)
  }
  for (const bundler of bundlers) {
    const m = totals(
      originals.filter((e) => e.caseId.split('/')[1] === bundler),
      'D',
    )
    check([m.tp, m.fp, m.fn, fixed(m.f1, 4), m.confirmed, m.wrongConfirmed], 1)
  }
})
test('the external comparison retains the input boundary for every reported tool', async () => {
  const studies = await Promise.all(['development-references', 'validation-references'].map(data))
  for (const { tool, scope } of studies[0].results[0].observations) {
    const values = studies.map(({ results }) => {
      const items = results.map((r) =>
        r.observations.find((o) => o.tool === tool && o.scope === scope),
      )
      return ['tp', 'fp', 'fn'].map((k) => items.reduce((sum, o) => sum + o[k], 0)).join(' / ')
    })
    assert(
      rows.some(
        ([label, source, a, b]) =>
          label.startsWith(tool) &&
          (scope !== 'bundle' || source.includes('JS-')) &&
          a === values[0] &&
          b === values[1],
      ),
      tool,
    )
  }
})
test('scale medians and repeatability follow the individual process samples', async () => {
  const scale = await data('scale')
  for (const entry of scale.results) {
    const values = []
    for (const id of ['A', 'B', 'C', 'D']) {
      const { trials, stable } = entry.results[id]
      assert.equal(trials.length, 3)
      assert.equal(stable, unique(trials.map((t) => t.sha256)).length === 1)
      const median = (select) => trials.map(select).sort((a, b) => a - b)[1]
      values.push(`${fixed(median((t) => t.ms))} / ${fixed(median((t) => t.maxRssKiB) / 1024)}`)
    }
    check([entry.count.toLocaleString('de-DE'), entry.retained.toLocaleString('de-DE'), ...values])
  }
})
test('separate counterexamples cover every bundler, preserving failures and abstentions', async () => {
  const results = await data('controls')
  assert.equal(results.script, digest(await readFile(join(lab, 'controls.mjs'))))
  assert.deepEqual(
    results.swaps.map((s) => s.provider),
    bundlers,
  )
  assert.deepEqual(
    results.duplicates.map((s) => s.provider),
    bundlers,
  )
  for (const item of results.swaps) {
    assert.deepEqual(item.independentSecond.confirmed, [item.expected])
    assert.deepEqual(item.stale.confirmed, item.before.confirmed)
    assert(!item.stale.confirmed.includes(item.expected))
    assert.equal(item.verification, 'different')
    assert.deepEqual(
      item.changes.map((d) => [d.path, d.change]),
      [[item.path, 'changed']],
    )
    assert.notEqual(item.changes[0].before, item.changes[0].after)
  }
  for (const { cases } of results.duplicates) {
    assert.equal(cases.length, 6)
    for (const r of cases) {
      const same = r.copies === 'identical'
      assert.equal(same, r.rootHash === r.nestedHash)
      const incorrect = ['@control/paired@1.0.0']
      assert.deepEqual(
        r.D.confirmed,
        r.path === 'original' ? [r.expected] : r.path === 'incorrect' ? incorrect : [],
      )
      assert.deepEqual(
        r['D+'].confirmed,
        same ? r.D.confirmed : r.path === 'incorrect' ? [] : [r.expected],
      )
      assert.deepEqual([...r.D.excluded, ...r['D+'].excluded], [])
    }
  }
})
test('the independent runs use the same engine, cases and comparison denominators', async () => {
  for (const label of ['node22', 'node24', 'linux-node22']) {
    const record = await data(`replication-${label}`)
    for (const [split, run] of Object.entries(record.splits)) {
      const study = await data(split)
      assert.equal(run.engine, study.engine)
      assert.equal(run.dataset, study.dataset)
      assert.equal(run.initialSamplesSha256, study.samplesSha256)
      assert.equal(run.initialProtocol, study.protocol)
      assert.equal(run.cases, study.cases.length)
      assert.equal(
        run.groups,
        study.cases.reduce((n, c) => n + Object.keys(c.results).length, 0),
      )
      assert.equal(run.identicalDecisions + run.differences.length, run.groups)
      assert.equal(run.cases - run.equalInputs, Object.keys(run.changedInputs).length)
      assert.equal(
        run.groups - run.identicalAnalysisHashes,
        Object.keys(run.changedAnalyses).length,
      )
      for (const [id, hash] of Object.entries(run.changedInputs)) {
        const original = study.cases.find((c) => c.caseId === id)
        assert(original)
        assert.notEqual(hash, original.inputSha256)
      }
      for (const key of Object.keys(run.changedAnalyses))
        assert(Object.hasOwn(run.changedInputs, key.split(':')[0]))
      for (const field of [
        'identicalAnalysisHashes',
        'identicalDecisions',
        'stableWithinRepeat',
        'groups',
      ])
        assert.equal(
          run[field],
          Object.values(run.byMethod).reduce((n, m) => n + m[field], 0),
        )
      assert.deepEqual(run.disagreements, [])
    }
  }
})

test('CLI round trips cover all original cases and both SBOM projections', async () => {
  const integration = await data('integration')
  assert.equal(integration.script, digest(await readFile(join(lab, 'integration.mjs'))))
  const ids = new Map()
  for (const split of ['development', 'validation']) {
    const study = await data(split)
    assert.equal(study.engine, integration.engine)
    for (const item of study.cases)
      if (native.includes(item.caseId.split('/')[2])) ids.set(item.caseId, item.results.D.confirmed)
  }
  assert.equal(integration.cases.length, ids.size)
  for (const item of integration.cases) {
    assert.equal(item.schemaChecks, 8)
    assert.match(item.documents, /^[a-f0-9]{64}$/)
    assert.deepEqual(item.confirmed, ids.get(item.id))
    ids.delete(item.id)
  }
  assert.equal(ids.size, 0)
})
