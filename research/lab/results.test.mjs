import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { bundlers } from './cases.mjs'
import { chunkScores } from './chunk-scores.mjs'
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

// These checks concern the later regression work, outside the original study.
const qa = (id) => read(join(lab, '../qa', `${id}.json`))
const review = await readFile(join(lab, '../QA_PRUEFUNG.md'), 'utf8')
function checkReview(cells) {
  const line = `| ${cells.join(' | ')} |`
  assert(review.split('\n').includes(line), line)
}

test('regression counts are consistent with both archived splits and published comparisons', async () => {
  const repeat = await qa('regression')
  assert.equal(repeat.mode, 'regression')
  for (const [split, label] of [
    ['development', 'Entwicklung'],
    ['validation', 'Validierung'],
  ]) {
    const r = repeat.splits[split]
    const original = await data(split)
    assert.equal(r.initialEngine, original.engine)
    assert.equal(r.initialSamplesSha256, original.samplesSha256)
    assert.equal(r.dataset, original.dataset)
    assert.equal(r.cases, original.cases.length)
    assert.equal(
      r.groups,
      original.cases.reduce((count, row) => count + Object.keys(row.results).length, 0),
    )
    assert.equal(r.groups, r.identicalDecisions)
    assert.equal(r.groups, r.stableWithinRepeat)
    assert.equal(r.groups - r.identicalAnalysisHashes, Object.keys(r.changedAnalyses).length)
    assert.equal(r.cases - r.equalInputs, Object.keys(r.changedInputs).length)
    assert.deepEqual(r.differences, [])
    assert.deepEqual(r.disagreements, [])
    checkReview([
      label,
      r.cases,
      r.equalInputs,
      r.groups,
      r.identicalDecisions,
      r.stableWithinRepeat,
      r.identicalAnalysisHashes,
    ])
  }
})

test('re-export review totals follow the recorded changed decisions and their original oracle', async () => {
  const experiment = await qa('reexports')
  const regression = await qa('regression')
  for (const [split, label] of [
    ['development', 'Entwicklung'],
    ['validation', 'Validierung'],
    ['control', 'Kontrolle'],
  ]) {
    const { before, after, changes, dataset } = experiment.splits[split]
    if (split !== 'control') {
      const original = await data(split)
      assert.equal(experiment.engine, regression.splits[split].engine)
      assert.equal(dataset, original.dataset)
      for (const [key, value] of Object.entries(before))
        assert.equal(value, original.summaries['D+'][key], key)
    }
    const empty = score({ truth: [], candidates: [] }, { predicted: [] })
    const updated = Object.fromEntries(Object.keys(empty).map((key) => [key, before[key]]))
    for (const { before: a, after: b, truth } of changes) {
      // Candidates omitted in both observations cancel out of the delta.
      const candidates = unique([
        ...truth,
        ...a.predicted,
        ...b.predicted,
        ...a.excluded,
        ...b.excluded,
      ])
      const first = score({ truth, candidates }, a)
      const second = score({ truth, candidates }, b)
      for (const key of Object.keys(first)) updated[key] += second[key] - first[key]
    }
    const recomputed = aggregate([updated])
    for (const [key, value] of Object.entries(after))
      assert.equal(value, key === 'cases' ? before.cases : recomputed[key], key)
    for (const [mode, v] of [
      ['D+', before],
      ['D+ mit Prüfung', after],
    ]) {
      checkReview([
        label,
        mode,
        v.cases,
        v.tp,
        v.fp,
        v.fn,
        v.confirmed,
        v.wrongConfirmed,
        v.deliveryUnknown,
        fixed(v.f1, 4),
      ])
    }
  }
  const stale = experiment.staleMap
  const member = 'mixed-entry@2.0.0'
  assert(stale.truth.includes(member))
  assert(stale.before.decisions.confirmed.includes(member))
  assert(!stale.after.decisions.confirmed.includes(member))
})

test('benchmark medians in the report come from matched tasks with equal result hashes', async () => {
  const baseline = await qa('benchmark-baseline')
  const current = await qa('benchmark-current')
  for (const key of ['script', 'node', 'arch', 'platform', 'cpu', 'runs', 'largeFileBytes'])
    assert.equal(baseline[key], current[key], key)
  const table = review
    .split('| Aufgabe |')[1]
    .split('\n')
    .slice(2, 2 + baseline.results.length)
  assert.equal(current.results.length, baseline.results.length)
  for (const [index, before] of baseline.results.entries()) {
    const after = current.results[index]
    for (const key of ['id', 'size', 'sha256']) assert.equal(before[key], after[key], key)
    for (const row of [before, after]) {
      assert.equal(row.samples.length, current.runs)
      const median = (key) =>
        row.samples.map((r) => r[key]).sort((a, b) => a - b)[Math.floor(current.runs / 2)]
      assert.equal(row.msMedian, median('ms'))
      assert.equal(row.rssMiBMedian, median('maxRssKiB') / 1024)
    }
    const expected = [before.msMedian, after.msMedian, before.rssMiBMedian, after.rssMiBMedian]
    assert.deepEqual(
      table[index]
        .split('|')
        .slice(2, -1)
        .map((s) => s.trim()),
      expected.map((n) => n.toFixed(2).replace('.', ',')),
    )
  }
})

test('alias controls cover each lock format and bundler and reproduce the reported totals', async () => {
  const run = await qa('alias-matrix')
  assert.deepEqual(run.bundlers, bundlers)
  assert.deepEqual(run.managers, ['npm', 'pnpm', 'yarn-classic', 'yarn-berry'])
  for (const hash of [run.design, run.protocol, run.implementation])
    assert.match(hash, /^[a-f0-9]{64}$/)
  assert.equal(run.truth.length, 4)
  assert.equal(new Set(run.candidates).size, 7)
  for (const id of run.truth) assert(run.candidates.includes(id))
  const pairs = run.managers.flatMap((manager) => bundlers.map((bundler) => [manager, bundler]))
  assert.deepEqual(
    run.cases.map((row) => [row.manager, row.bundler]),
    pairs,
  )
  for (const row of run.cases) {
    assert.equal(row.chunks, 2)
    assert.equal(row.maps, 2)
    assert.equal(row.substitutions, row.bundler === 'webpack' ? 0 : 1)
    assert.deepEqual(row.attached.confirmed, row.private.confirmed)
    assert.deepEqual(row.incomplete.confirmed, row.private.confirmed)
    assert.deepEqual(row.missing.confirmed, [])
    for (const id of row.private.confirmed) assert(row.matched.confirmed.includes(id))
  }
  const modes = {
    attached: 'Mitgeliefert',
    missing: 'Ohne Maps',
    private: 'Private Maps',
    matched: 'Mit lokalem Vergleich',
    incomplete: 'Eine Kopie fehlt',
    swapped: 'Vertauschter Quelltext',
  }
  for (const [mode, label] of Object.entries(modes)) {
    const rows = run.cases.map((row) => row[mode])
    for (const row of rows) {
      assert.deepEqual(row.excluded, [])
      assert.equal(row.checks, 4)
      assert.equal(new Set(row.confirmed).size, row.confirmed.length)
      assert.equal(row.unresolved + row.confirmed.length, run.candidates.length)
    }
    const confirmed = rows.flatMap((row) => row.confirmed)
    const correct = confirmed.filter((id) => run.truth.includes(id)).length
    assert.equal(correct, confirmed.length)
    checkReview([
      label,
      correct,
      confirmed.length - correct,
      run.truth.length * rows.length - correct,
      rows.reduce((total, row) => total + row.unresolved, 0),
      rows.flatMap((row) => row.issues).filter((code) => code === 'source-version-conflict').length,
      rows.reduce((total, row) => total + row.checks, 0),
    ])
  }
})

const chunkReport = await readFile(join(lab, '../QA_CHUNKS.md'), 'utf8')
function checkChunkTable(cells) {
  const line = `| ${cells.join(' | ')} |`
  assert(chunkReport.split('\n').includes(line), line)
}
function checkChunkCounts(id, scores) {
  for (const [level, row] of [
    ['Build', scores.build],
    ['Datei', scores.file],
  ]) {
    if (!row) continue
    checkChunkTable([
      level,
      id,
      row.cases,
      row.candidates,
      row.tp,
      row.fp,
      row.fn,
      ...[row.precision, row.recall, row.f1].map((n) => n.toFixed(4).replace('.', ',')),
      row.versionErrors,
      row.confirmed,
      row.wrongConfirmed,
      row.deliveryUnknown,
    ])
  }
}

test('chunk-level results follow the recorded marker sets and the fixed factorial design', async () => {
  const data = await qa('chunks')
  const { run, cases } = data
  for (const field of ['procedure', 'engine', 'implementation', 'design'])
    assert(chunkReport.includes(run[field]))
  assert.deepEqual(run.strategy, [...methods, 'R'])
  assert.equal(run.repetitions, 3)
  const projects = ['two-routes', 'relay-chain', 'workspace-layers', 'namespace-views']
  assert.deepEqual(
    cases.map((c) => [c.fixture, c.bundler, c.minify]),
    projects.flatMap((f) =>
      bundlers.flatMap((b) => [
        [f, b, false],
        [f, b, true],
      ]),
    ),
  )
  assert.equal(cases.flatMap((c) => c.files).filter((f) => !f.truth.length).length, 12)
  for (const entry of cases) {
    assert.deepEqual(Object.keys(entry.results), run.strategy)
    assert.equal(new Set(entry.files.map((f) => f.path)).size, entry.files.length)
    for (const f of entry.files) assert.match(f.sha256, /^[a-f0-9]{64}$/)
    const present = new Set(entry.files.flatMap((f) => f.truth))
    for (const result of Object.values(entry.results)) {
      assert.match(result.sha256, /^[a-f0-9]{64}$/)
      for (const [i, [predicted]] of result.chunks.entries()) {
        // No release seen only in another file caused a positive claim here.
        for (const candidate of predicted)
          assert(!present.has(candidate) || entry.files[i].truth.includes(candidate))
      }
    }
  }
  for (const [id, metrics] of Object.entries(chunkScores(data))) {
    checkChunkCounts(id, metrics)
    const m = metrics.build
    checkChunkTable([
      id,
      m.samples,
      ...[m.msMedian, m.msP95, m.rssMiBMax].map((n) => n.toFixed(2).replace('.', ',')),
    ])
  }
})

test('the follow-up changes only two forwarding decisions and keeps the original measurements separate', async () => {
  const first = await qa('chunks'),
    repeat = await qa('chunks-retest')
  for (const field of ['procedure', 'design', 'strategy', 'repetitions'])
    assert.deepEqual(first.run[field], repeat.run[field])
  assert.notEqual(first.run.implementation, repeat.run.implementation)
  assert.equal(repeat.run.implementation, (await qa('alias-matrix')).implementation)
  assert.equal(repeat.run.engine, (await qa('reexports')).engine)
  assert.equal(
    digest(await readFile(join(lab, '../qa/chunks-first-rule.txt'))),
    'd41b05d84c52fcbfd606ec06e5b7571d7f1ed8262e0dab1f30a0587c83dd4241',
  )
  assert.equal(first.cases.length, repeat.cases.length)
  const changed = []
  for (const [i, entry] of first.cases.entries()) {
    const current = repeat.cases[i]
    for (const key of ['fixture', 'bundler', 'minify', 'candidates'])
      assert.deepEqual(entry[key], current[key])
    assert.deepEqual(
      entry.files.map((f) => f.truth),
      current.files.map((f) => f.truth),
    )
    for (const id of first.run.strategy) {
      const prior = entry.results[id],
        next = current.results[id]
      for (const field of ['predicted', 'conflicts', 'issues'])
        assert.deepEqual(prior[field], next[field])
      assert.deepEqual(
        prior.chunks.map((c) => c[0]),
        next.chunks.map((c) => c[0]),
      )
      if (next.confirmed.length === prior.confirmed.length) {
        assert.deepEqual(prior.confirmed, next.confirmed)
        assert.deepEqual(prior.chunks, next.chunks)
      } else {
        changed.push([entry.fixture, entry.bundler, entry.minify, id])
        assert.deepEqual(
          prior.confirmed.filter((n) => entry.candidates[n] !== 'catalog-adapter@2.0.1'),
          next.confirmed,
        )
      }
    }
  }
  assert.deepEqual(
    changed,
    [false, true].map((compact) => ['namespace-views', 'esbuild', compact, 'R']),
  )
  checkChunkCounts('R nach Änderung', chunkScores(repeat).R)
})
