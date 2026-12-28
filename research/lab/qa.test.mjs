// These tests read the archived data without installing the lab's bundlers.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { read } from './fixture.mjs'
import { lab, methods, parseCsv, repetitions, repo } from './protocol.mjs'
import { compareSeries, series } from './qa.mjs'
import { aggregate, digest, score, unique } from './scoring.mjs'

const archive = (name) => read(join(lab, '../qa', `${name}.json`))

test('the paired comparison accounts for both producers, all readers and both splits', async () => {
  const mac = await archive('final-comparison')
  const regression = await archive('regression-final')
  const replay = await archive('recheck-final')
  assert.deepEqual(mac.source, replay.source)
  assert.equal(mac.procedure, digest(await readFile(join(lab, 'compatibility.mjs'))))
  assert.equal(mac.validator, digest(await readFile(join(repo, 'test/support/schema.ts'))))
  assert.equal(regression.mode, 'regression')
  const fields = new Set([
    'issues[].detail',
    'components[].evidence[].positions',
    'components[].evidence[].detail',
    'components[].uncertainties[]',
    'components[].evidence[].module',
    'components[].conflicts[]',
  ])
  for (const split of ['development', 'validation']) {
    const data = await read(join(lab, '../data', `${split}.json`))
    const keys = new Set(
      data.cases.flatMap((c) => Object.keys(c.results).map((id) => `${c.caseId}:${id}`)),
    )
    const rerun = regression.splits[split]
    assert.equal(rerun.initialProtocol, data.protocol)
    assert.equal(rerun.initialEngine, data.engine)
    assert.equal(rerun.engine, mac.source.engine)
    assert.equal(rerun.repetitions, repetitions)
    assert.equal(
      rerun.initialSamplesSha256,
      digest(await readFile(join(lab, '../data', `${split}.csv`))),
    )
    for (const key of ['groups', 'identicalDecisions', 'stableWithinRepeat'])
      assert.equal(rerun[key], keys.size)
    assert.deepEqual(rerun.differences, [])
    assert.deepEqual(rerun.disagreements, [])
    assert.equal(rerun.equalInputs + Object.keys(rerun.changedInputs).length, data.cases.length)
    assert.equal(
      rerun.identicalAnalysisHashes + Object.keys(rerun.changedAnalyses).length,
      keys.size,
    )
    for (const key of Object.keys(rerun.changedAnalyses)) assert(keys.has(key), key)
    for (const name of ['final-comparison', 'final-comparison-glibc', 'final-comparison-musl']) {
      const pair = await archive(name)
      for (const field of ['procedure', 'source', 'release', 'bundles', 'validator'])
        assert.deepEqual(pair[field], mac[field])
      const row = pair.splits[split]
      assert.equal(row.cases, data.cases.length)
      assert.equal(row.groups, keys.size)
      assert.equal(row.snapshots, row.groups * 2)
      assert.equal(row.documents, row.snapshots * 2 * 3)
      assert.equal(row.identical, mac.splits[split].identical)
      assert.deepEqual(row.drift, mac.splits[split].drift)
      assert.match(row.sha256, /^[a-f0-9]{64}$/)
      assert.equal(new Set(row.inputsChanged).size, row.inputsChanged.length)
      for (const id of row.inputsChanged) assert(data.cases.some((c) => c.caseId === id))
      for (const [field, item] of Object.entries(row.drift)) {
        assert(fields.has(field))
        assert(keys.has(item.example))
        assert(
          item.entries >= item.groups &&
            item.groups > 0 &&
            item.groups <= keys.size - row.identical,
        )
      }
    }
  }
})

test('archived benchmark pairs reproduce the medians on matching results and bundles', async () => {
  const { release, bundles } = await archive('final-comparison')
  const path = (name) => join(lab, '../qa', `benchmark-${name}.json`)
  for (const [before, after] of [
    ['final-baseline', 'final-current'],
    ['spdx-baseline', 'spdx-current'],
    ['workspaces-repeat-before', 'workspaces-repeat-after'],
  ]) {
    const a = await read(path(before)),
      b = await read(path(after))
    if (before.endsWith('baseline'))
      for (const [file, hash] of Object.entries(release)) assert.equal(a.bundles[file], hash)
    for (const [file, hash] of Object.entries(bundles)) assert.equal(b.bundles[file], hash)
    execFileSync(process.execPath, [
      join(repo, 'scripts/benchmark.mjs'),
      '--compare',
      path(before),
      path(after),
    ])
  }
})

test('Yarn copy evidence distinguishes the three issuers and survives fresh installations', async () => {
  const data = await archive('yarn-locators')
  const repeat = await archive('yarn-repeat')
  const { projects, views } = data
  for (const [key, file] of [
    ['procedure', 'yarn-locators.mjs'],
    ['bundlers', 'bundlers.mjs'],
    ['toolchain', 'package-lock.json'],
  ])
    assert.equal(data[key], digest(await readFile(join(lab, file))))
  assert.equal(repeat.implementation, data.implementation)
  assert.equal(repeat.procedure, data.procedure)
  assert.equal(repeat.projects, digest(JSON.stringify(projects)))
  assert.equal(repeat.decisions, digest(JSON.stringify(views.map(({ scripts, ...item }) => item))))
  assert.equal(projects.length, 4)
  assert.equal(new Set(views.map((v) => v.id)).size, 160)
  assert.equal(views.length, 160)
  assert.equal(repeat.scripts.length, views.length)
  assert.deepEqual(
    repeat.linux.map((r) => r.node.split('.')[0]),
    ['v22', 'v24'],
  )
  for (const other of repeat.linux) {
    assert.equal(other.procedure, data.procedure)
    assert.equal(other.implementation, data.implementation)
    assert.equal(other.projects, true)
    assert.equal(
      other.decisions,
      digest(JSON.stringify(views.map(({ scripts, portable, ...item }) => item))),
    )
    for (const [field, count] of Object.entries(other.changed))
      assert.equal(count, field === 'scripts' ? 4 : 0, field)
  }
  for (const [i, view] of views.entries()) {
    const { id, bundler, variant, app, control, project, scripts, portable, expected, after } = view
    assert.equal(id, [project, variant, bundler, control, app ?? 'all'].join('/'))
    assert.match(repeat.scripts[i], /^[0-9a-f]{64}$/)
    if (bundler !== 'vite' || variant !== 'readable') {
      assert.equal(scripts, portable)
      assert.equal(scripts, repeat.scripts[i])
    }
    const members = projects.find((p) => p.project === project).rows
    const scope = members.filter((r) => !app || app === r.app)
    assert.equal(unique(members.map((r) => r.token)).length, 12)
    const identity = (r) => `${r.name}@${r.version}`
    const candidates = scope.map(identity).sort()
    assert.deepEqual(
      expected,
      scope
        .filter((r) => variant !== 'selective' || r.app === 'beta')
        .map(identity)
        .sort(),
    )
    assert.deepEqual(after.excluded, [])
    assert(after.confirmed.every((c) => expected.includes(c)))
    if (control === 'original') {
      assert.deepEqual(after.resolved, candidates)
      assert.equal(after.supportingFiles, app ? 5 : 13)
    } else {
      assert.equal(after.supportingFiles, 0)
      assert(
        !after.confirmed.some((c) => scope.some((r) => r.protocol === 'file' && identity(r) === c)),
      )
    }
  }
  for (const [group, count, totals] of [
    [
      views.filter((v) => !v.app && v.control === 'original'),
      64,
      [
        [30, 58, 610, 14],
        [416, 0, 224, 0],
      ],
    ],
    [
      views.filter((v) => v.app),
      48,
      [
        [14, 70, 178, 28],
        [168, 0, 24, 0],
      ],
    ],
    [
      views.filter((v) => v.control !== 'original'),
      48,
      [
        [42, 42, 534, 0],
        [252, 0, 324, 0],
      ],
    ],
  ]) {
    assert.equal(group.length, count)
    for (const [i, key] of ['before', 'after'].entries()) {
      const { tp, fp, fn, versionErrors } = aggregate(
        group.map((view) => {
          const candidates = projects
            .find((p) => p.project === view.project)
            .rows.filter((r) => !view.app || r.app === view.app)
            .map((r) => `${r.name}@${r.version}`)
            .sort()
          return score(
            { truth: view.expected, candidates },
            { ...view[key], predicted: view[key].confirmed },
          )
        }),
      )
      assert.deepEqual([tp, fp, fn, versionErrors], totals[i])
    }
  }
})

test('the replay references every series and discloses non-identical raw rows', async () => {
  const { runs, source } = await archive('recheck')
  assert.match(source.implementation, /^[0-9a-f]{64}$/)
  assert.deepEqual(
    runs.map((r) => r.name),
    Object.keys(series),
  )
  for (const run of runs) {
    const data = await archive(run.name)
    const control = compareSeries(run.name, data, data)
    assert.equal(run.reference, control.reference)
    assert.equal(run.size, control.size)
    assert.equal(run.reference === run.observed, run.changedRows.length === 0)
    assert.equal(new Set(run.changedRows).size, run.changedRows.length)
    for (const index of run.changedRows) {
      assert.ok(['notices', 'output-loss'].includes(run.name))
      assert.equal(data.cases[index].bundler, 'vite')
    }
  }
})

test('the earlier replay remains readable and its reference observations are unchanged', async () => {
  const { runs } = await archive('recheck-10')
  assert.equal(runs.length, 10)
  const latest = await archive('recheck')
  const repeat = await archive('recheck-final')
  assert.deepEqual(
    repeat.runs.map(({ name, reference, changedRows, size }) => ({
      name,
      reference,
      changedRows,
      size,
    })),
    latest.runs.map(({ name, reference, changedRows, size }) => ({
      name,
      reference,
      changedRows,
      size,
    })),
  )
  for (const { name, reference, size } of runs) {
    const row = latest.runs.find((r) => r.name === name)
    assert.equal(row.reference, reference)
    assert.equal(row.size, size)
  }
})

test('named resources preserve the input bytes and abstain on conflicting evidence', async () => {
  for (const name of ['resource-assets', 'resource-loaders']) {
    const before = await archive(`${name}-before`)
    const after = await archive(name)
    const assets = name === 'resource-assets'
    assert.deepEqual(before.inputs, after.inputs)
    assert.notEqual(before.engine, after.engine)
    const identity = ({ plain: _p, matched: _m, ...rest }) => rest
    assert.deepEqual(before.cases.map(identity), after.cases.map(identity))
    assert.equal(after.cases.length, series[name])
    assert.equal(after.cases.filter((c) => c.present).length, series[name] / 2)
    assert.equal(before.cases.filter((c) => c.matched.state === 'ARTIFACT_CONFIRMED').length, 0)
    assert.equal(
      before.cases.filter((c) => c.present && c.matched.state === 'EXCLUDED').length,
      assets ? 36 : 0,
    )
    let confirmed = 0
    for (const { plain, matched, present, sha256, mode, asset } of after.cases) {
      assert.match(sha256, /^[a-f0-9]{64}$/)
      assert.notEqual(plain.state, 'ARTIFACT_CONFIRMED')
      assert.notEqual(plain.state, 'EXCLUDED')
      assert.notEqual(matched.state, 'EXCLUDED')
      assert.equal(matched.state === 'ARTIFACT_CONFIRMED', mode === 'package')
      if (mode === 'package') {
        assert.ok(present)
        confirmed++
      }
      if (assets) {
        assert.equal(plain.closed, false)
        assert.equal(matched.closed, false)
      } else assert.deepEqual(matched.copies, mode === 'package' ? [asset] : [])
    }
    assert.equal(confirmed, assets ? 12 : 8)
  }
})

test('the pnpm role control keeps the graph seed and compares the same workspace views', async () => {
  const { before, after, script } = await archive('roles')
  assert.match(script, /^[0-9a-f]{64}$/)
  assert.equal(before.source, (await archive('recheck-10')).source.implementation)
  assert.notEqual(before.source, after.source)
  assert.equal(before.exit, 1)
  assert.equal(after.exit, 0)
  const { roles, ...input } = before.summary
  const { roles: corrected, ...repeated } = after.summary
  assert.deepEqual(repeated, input)
  assert.equal(roles.documents, 2 * input.scopes)
  assert.deepEqual(corrected, {
    ...roles,
    wrongKinds: 0,
    wrongOptional: 0,
    wrongCdx: 0,
    wrongSpdx: 0,
  })
  assert.equal(roles.wrongCdx, roles.optional)
  assert.equal(roles.wrongSpdx, roles.optional)
  assert.ok(roles.wrongKinds > 0 && roles.wrongOptional > 0)
})

test('the pnpm license control accounts for partial terms and decisions on every selected subset', async () => {
  const { before, after, installed, script } = await archive('peer-licenses')
  const pair = await archive('final-comparison')
  assert.equal(before.implementation, pair.source.implementation)
  assert.deepEqual(before.bundle, pair.bundles)
  assert.notEqual(after.implementation, before.implementation)
  assert.equal(script, digest(await readFile(join(repo, 'scripts/check-pnpm-licenses.mjs'))))
  const n = installed.peers.length
  assert.equal(installed.originalManifests.length, n)
  assert.equal(new Set(installed.originalManifests).size, 1)
  const choices = installed.declarations.length
  for (const { realLayout, generated } of [before, after]) {
    assert.equal(realLayout.views, n * choices ** n)
    assert.equal(realLayout.cli, realLayout.views)
    assert.equal(realLayout.documents, realLayout.views * 3)
    assert.equal(realLayout.wrongExit, realLayout.missedDenials + realLayout.wrongDenials)
    assert.equal(generated.graphs, 2 * choices ** 3)
    assert.equal(generated.views, generated.graphs * 7)
    assert.equal(generated.documents, generated.views * 3)
    assert.equal(generated.wrongImports, 3 * generated.wrongDeclarations)
    assert.equal(generated.wrongImportedObservations, 3 * generated.wrongObservations)
    assert.equal(generated.wrongImportedPolicies, 3 * generated.wrongPolicies)
  }
  assert(before.realLayout.wrongExit > 0)
  assert(before.generated.missedDenials > 0 && before.generated.falseDenials > 0)
  for (const part of [after.realLayout, after.generated]) {
    for (const [key, value] of Object.entries(part))
      if (/^(wrong|missed|false)/.test(key)) assert.equal(value, 0, key)
  }
})

test('the release comparison and performance workloads were repeated after the peer correction', async () => {
  const repeat = await archive('peer-repeat')
  const peer = await archive('peer-licenses')
  const prior = await archive('final-comparison')
  assert.equal(repeat.source.implementation, peer.after.implementation)
  assert.deepEqual(repeat.bundles, peer.after.bundle)
  for (const field of ['procedure', 'validator', 'release'])
    assert.deepEqual(repeat[field], prior[field])
  assert.equal(repeat.comparisons.length, 3)
  for (const comparison of repeat.comparisons) {
    for (const [split, row] of Object.entries(comparison.splits)) {
      const previous = prior.splits[split]
      for (const field of ['cases', 'groups', 'identical', 'documents', 'snapshots'])
        assert.equal(row[field], previous[field])
      assert(row.sameDriftAsEarlierComparison)
      const check = repeat.regression.splits[split]
      assert.equal(check.engine, repeat.source.engine)
      assert.equal(check.stableWithinRepeat, row.groups)
      assert.equal(check.identicalDecisions, row.groups)
      assert.deepEqual(check.differences, [])
      assert.deepEqual(check.disagreements, [])
    }
  }
  const controls = await archive('recheck-final')
  const references = (rows) => rows.map(({ name, reference, size }) => [name, reference, size])
  assert.deepEqual(references(repeat.controls.runs), references(controls.runs))
  assert.equal(repeat.workloads.length, 3)
  for (const workload of repeat.workloads) {
    const ref = await archive(workload.reference)
    assert.equal(workload.script, ref.script)
    assert.equal(workload.runs, ref.runs)
    assert.deepEqual(
      workload.results,
      ref.results.map(({ id, size, sha256 }) => ({ id, size, sha256 })),
    )
  }
})

test('the distribution control compares the same files at both selected roots', async () => {
  const { views, installed, beforeSource, afterSource } = await archive('deployment')
  assert.notEqual(beforeSource, afterSource)
  const [whole, modules, ...single] = views
  assert.equal(whole.treeSha256, modules.treeSha256)
  assert.equal(whole.files, 334)
  assert.equal(modules.files, whole.files)
  assert.equal(whole.initial.length, 5)
  assert.deepEqual(modules.initial, [])
  assert.deepEqual(modules.withRoot, whole.initial)
  assert.deepEqual(
    whole.withData,
    Object.keys(installed)
      .map((k) => k.slice('node_modules/'.length))
      .sort(),
  )
  assert.deepEqual(modules.withData, whole.withData)
  assert.equal(modules.json.length, 2)
  assert.deepEqual(modules.json, whole.json)
  for (const [name, path, field] of whole.json) {
    assert.equal(field, 'index')
    assert.equal(path, `node_modules/${name}/index.json`)
  }
  for (const { view, withData } of single) assert.deepEqual(withData, [view.split('/').at(-1)])
  for (const { verification } of views)
    assert.deepEqual(verification, { cdx: 'match', spdx: 'match' })
})

test('the optional edge control retains both sets of ordered pairs and the earlier regression suite', async () => {
  const { before, after, script } = await archive('optional-comparison')
  assert.equal(script, digest(await readFile(join(lab, '../../scripts/check-sbom-copies.mjs'))))
  assert.equal(before.exit, 1)
  assert.equal(after.exit, 0)
  const { optional, ...original } = before.summary
  const { optional: observed, ...repeated } = after.summary
  assert.deepEqual(original, repeated)
  assert.equal(original.pairs, 10000)
  assert.equal(optional.documents, 2 * 2 * 64)
  assert.equal(optional.pairs, 2 * 64 ** 2)
  assert.equal(optional.errors, optional.different)
  assert.equal(optional.different, 8016)
  assert.deepEqual(observed, { ...optional, errors: 0 })
})

test('equal script bytes and a stale record cannot establish a catalogue supplier', async () => {
  const { rows, inputs, releases } = await archive('data-origin')
  assert.equal(inputs['data-origin.mjs'], digest(await readFile(join(lab, 'data-origin.mjs'))))
  assert.equal(rows.length, 16)
  const combinations = new Set()
  for (const {
    origins,
    second,
    size,
    bundler,
    minify,
    identical,
    east,
    alternate,
    stale,
  } of rows) {
    combinations.add([second, size, bundler, minify].join('|'))
    assert.notEqual(origins[0], origins[1])
    assert.notEqual(east.entry, alternate.entry)
    assert.notEqual(east.metadata, alternate.metadata)
    assert.equal(stale.entry, alternate.entry)
    assert.equal(stale.metadata, east.metadata)
    assert.equal(stale.sha256, alternate.sha256)
    assert.equal(stale.offset, alternate.offset)
    assert.equal(identical, east.sha256 === alternate.sha256)
    assert.deepEqual(east.predicted, [releases[0]])
    assert.deepEqual(alternate.predicted, second === './generated.json' ? [] : [releases[1]])
    for (const result of [east, alternate, stale]) {
      assert.deepEqual(result.confirmed, [])
      assert.deepEqual(result.excluded, [])
      assert.deepEqual(result.hypothetical, result.offset >= 0 ? result.predicted : [])
    }
    if (identical) {
      assert.equal(stale.analysis, east.analysis)
      assert.deepEqual(stale.hypothetical, [releases[0]])
    }
    if (east.bytes !== alternate.bytes) assert.ok(stale.issues.includes('size-mismatch'))
  }
  assert.equal(combinations.size, rows.length)
  assert.equal(rows.filter((r) => r.identical).length, 8)
  assert.equal(rows.filter((r) => r.stale.hypothetical.length).length, 10)
  assert.equal(rows.filter((r) => r.stale.issues.includes('size-mismatch')).length, 6)
})

test('the installed package experiment accounts for each marker, view and fresh process', async () => {
  const { cases, totals, candidates, installed, inputs, sampleSha256 } = await archive('catalogues')
  const csvData = await readFile(join(lab, '../qa/catalogues.csv'), 'utf8')
  assert.equal(digest(csvData), sampleSha256)
  const rows = parseCsv(csvData)
  assert.equal(cases.length, 40)
  assert.equal(new Set(cases.map((c) => c.caseId)).size, 40)
  assert.equal(candidates.length, 6)
  assert.deepEqual(candidates, Object.keys(installed).sort())
  // The product lockfile can change after the observation (including an npm version bump).
  assert.match(inputs['../../package-lock.json'], /^[0-9a-f]{64}$/)
  for (const path of [
    'catalogues.mjs',
    'fixture.mjs',
    'scoring.mjs',
    'worker.mjs',
    'protocol.mjs',
    'bundlers.mjs',
    'package-lock.json',
  ])
    assert.equal(digest(await readFile(join(lab, path))), inputs[path], path)
  assert.equal(rows.length, cases.length * methods.length * repetitions)
  for (const view of cases) {
    const { caseId, truth, variant, bundler, hashes, markersByFile, results } = view
    assert.equal(caseId, `${bundler}-${variant}-${view.view}`)
    assert.deepEqual(Object.keys(hashes), Object.keys(markersByFile))
    assert.deepEqual(truth, unique(Object.values(markersByFile).flat()))
    assert.deepEqual(
      truth,
      candidates.filter((id) => {
        if (variant === 'external') return !id.startsWith('semver@')
        if (variant === 'semver-only') return id.startsWith('semver@')
        return true
      }),
    )
    if (variant === 'split') assert.ok(Object.keys(hashes).length > 1)
    const original = cases.find((c) => c.caseId === `${bundler}-${variant}-linked`)
    assert.deepEqual(hashes, original.hashes)
    assert.deepEqual(markersByFile, original.markersByFile)
    assert.equal(view.entry, original.entry)
    for (const method of methods) {
      const { decisions, score: result, sha256 } = results[method]
      assert.deepEqual(result, score({ truth, candidates }, decisions))
      const group = rows.filter((s) => s.caseId === caseId && s.method === method)
      assert.deepEqual(
        group.map((s) => s.run),
        [1, 2, 3],
      )
      for (const sample of group) {
        assert.equal(sample.sha256, sha256)
        assert.ok(sample.ms > 0 && sample.maxRssKiB > 0)
      }
    }
  }
  for (const method of methods)
    assert.deepEqual(
      aggregate(
        cases.map((c) => c.results[method].score),
        rows.filter((s) => s.method === method),
      ),
      totals[method],
    )
})

test('normalizing Vite chunk hashes keeps both the actual path and its attribution', async () => {
  const original = await archive('output-loss')
  const result = structuredClone(original)
  const row = result.cases[0]
  assert.equal(row.bundler, 'vite')
  const alternate = 'assets/main-alternate.js'
  row.confirmedBefore = row.confirmedBefore.map((p) => (p === row.path ? alternate : p))
  row.path = alternate
  assert.deepEqual(compareSeries('output-loss', original, result).changedRows, [0])
  row.confirmedAfter = [alternate]
  assert.throws(() => compareSeries('output-loss', original, result), assert.AssertionError)
})

test('a different decision or procedure fails the replay even when payload hashes vary', async () => {
  const original = await archive('notices')
  const result = structuredClone(original)
  const row = result.cases[0]
  row.jsHash = '1'.repeat(64)
  assert.deepEqual(compareSeries('notices', original, result).changedRows, [0])
  row.state = 'ARTIFACT_CONFIRMED'
  assert.throws(() => compareSeries('notices', original, result), assert.AssertionError)
  row.state = original.cases[0].state
  result.inputs['fixture.mjs'] = '2'.repeat(64)
  assert.throws(() => compareSeries('notices', original, result), assert.AssertionError)
})

test('archived file and payload checks distinguish copied code, comments and unresolved cases', async () => {
  for (const { files, maps } of (await archive('webpack-multifile')).cases) {
    assert.equal(files.length, 4)
    for (const file of files) {
      assert.deepEqual(file.confirmed, maps ? [file.expected] : [])
      assert.deepEqual(file.buildOnly, [])
    }
  }
  for (const { local, global, files } of (await archive('output-loss')).cases) {
    assert.deepEqual(local, ['output-loss'])
    assert.deepEqual(global, [])
    assert.equal(files, 0)
  }
  for (const { present, state } of (await archive('esbuild-css')).cases)
    if (present) assert.notEqual(state, 'EXCLUDED')
  for (const { actual, state } of (await archive('notices')).cases)
    assert.equal(state === 'ARTIFACT_CONFIRMED', actual)
  for (const { actual, sourcemap, combined } of (await archive('inline-notices')).cases) {
    assert.equal(sourcemap === 'ARTIFACT_CONFIRMED', actual)
    assert.equal(combined === 'ARTIFACT_CONFIRMED', actual)
  }
  const positions = await archive('comment-positions')
  assert.deepEqual(positions.differences, [])
  for (const group of Object.values(positions.counts))
    assert.equal(group.errors + group.missed + group.credited, 0)
  const links = await archive('map-links')
  // expectedHash covers the oracle, resultHash covers [oracle, observation] pairs.
  assert.deepEqual(links.examples, [])
  for (const group of Object.values(links.counts)) {
    assert.equal(group.correct, group.cases)
    assert.equal(group.extra + group.missing + group.wrong, 0)
  }
  for (const { present, state } of (await archive('emitted-assets')).cases)
    if (present) assert.notEqual(state, 'EXCLUDED')
  const named = (await archive('named-assets')).cases
  const confirmed = named.filter((r) => r.comparison.state === 'ARTIFACT_CONFIRMED')
  assert.equal(confirmed.length, 4)
  for (const { present, comparison } of confirmed) {
    assert.ok(present)
    assert.equal(comparison.localHash, comparison.shippedHash)
  }
  const paths = (await archive('output-paths')).cases
  assert.equal(paths.filter((r) => r.skipped).length, 2)
  assert.equal(paths.filter((r) => r.issues?.includes('missing-output')).length, 0)
})

test('three installed versions distinguish contradictory and indistinguishable sources', async () => {
  const { cases, summary, release, procedure, lock } = await archive('shared-sources')
  assert.deepEqual(release, (await archive('final-comparison')).release)
  assert.equal(procedure, digest(await readFile(join(lab, 'shared-sources.mjs'))))
  assert.equal(lock, digest(await readFile(join(lab, 'package-lock.json'))))
  assert.equal(new Set(cases.map((c) => [c.bundler, c.minify, c.kind].join('/'))).size, 16)
  assert.equal(cases.length * 4, summary.builds)
  for (const item of cases) {
    assert.deepEqual(item.controls, {
      base: 'marker_shared',
      '1.0.0': 'marker_shared',
      '2.0.0': 'marker_changed',
      '3.0.0': 'marker_shared',
    })
    assert.notEqual(item.shared, item.other)
    const listed = item.bundler === 'vite' && item.kind === 'literal'
    assert.equal(item.originalSignals[0][0], listed ? 'listed' : 'mapped')
    assert.equal(item.originalSignals[0][1] === 0, listed)
    assert.equal(item.replacements === 0, item.bundler === 'vite')
    assert.equal(item.rows.length, item.replacements ? 16 : 8)
    assert.equal(
      new Set(item.rows.map((r) => [r.map, r.metadata].join('/'))).size,
      item.rows.length,
    )
    for (const row of item.rows) {
      assert.equal(row.conflict, row.before === '1.0.0')
      assert.equal(row.after, row.conflict ? null : row.before)
      assert.equal(row.reviewed, row.unsupported ? null : row.after)
      if (row.reviewed === '3.0.0') assert.equal(row.metadata, 'indistinguishable')
    }
  }
  const rows = cases.flatMap((item) => item.rows)
  assert.equal(rows.length, summary.views)
  for (const mode of ['before', 'after', 'reviewed']) {
    const count = (value) => rows.filter((r) => r[mode] === value).length
    for (const version of ['1.0.0', '2.0.0', '3.0.0'])
      assert.equal(summary[mode][version], count(version))
    assert.equal(summary[mode].open, count(null))
  }
  assert.equal(rows.filter((r) => r.conflict).length, summary.conflicts)
  assert.equal(rows.filter((r) => r.unsupported).length, summary.unsupported)
  const original = rows.filter((r) => r.metadata === 'original')
  for (const [mode, correct, incorrect] of [
    ['after', 26, 14],
    ['reviewed', 24, 0],
  ]) {
    const found = original.map((r) => r[mode]).filter(Boolean)
    assert.equal(found.filter((v) => v === '2.0.0').length, correct)
    assert.equal(found.length - correct, incorrect)
  }
})

test('version review and re-export review are measured separately on the known cases', async () => {
  const comparison = await archive('version-review')
  const prior = await archive('reexports')
  assert.equal(comparison.procedure, digest(await readFile(join(lab, 'version-review.mjs'))))
  assert.deepEqual(comparison.modes.both, { reviewVersions: true, reviewReexports: true })
  for (const [split, { fixtureSha256, totals, changes }] of Object.entries(comparison.splits)) {
    const earlier = prior.splits[split]
    assert.equal(fixtureSha256, earlier.dataset)
    assert.deepEqual(totals.standard, earlier.before)
    assert.deepEqual(totals.versions, totals.standard)
    assert.deepEqual(totals.both, totals.reexports)
    assert.deepEqual(totals.reexports, earlier.after)
    for (const mode of ['both', 'reexports']) {
      const observed = changes.filter((c) => c.kind === mode).map(({ kind, ...change }) => change)
      assert.deepEqual(observed, earlier.changes)
    }
    assert.equal(changes.length, earlier.changes.length * 2)
  }
})

test('the version review replay accounts for each platform and archived control', async () => {
  const repeat = await archive('version-repeat')
  const initial = await archive('final-comparison')
  const shared = await archive('shared-sources')
  const review = await archive('version-review')
  const hash = (value) => digest(JSON.stringify(value))
  assert.equal(repeat.source.engine, shared.engine)
  assert.equal(repeat.source.engine, review.engine)
  for (const field of ['procedure', 'validator', 'release'])
    assert.deepEqual(repeat[field], initial[field])
  assert.deepEqual(
    repeat.systems.map((s) => s.node.split('.')[0]),
    ['v26', 'v22', 'v24'],
  )
  for (const system of repeat.systems) {
    assert.equal(system.sharedCasesSha256, hash(shared.cases))
    for (const [split, row] of Object.entries(system.splits)) {
      const { totals, changes } = review.splits[split]
      assert.equal(row.outcomesSha256, hash([totals, changes]))
      const base = initial.splits[split]
      assert.equal(row.fieldsSha256, hash(base.drift))
      for (const field of ['groups', 'identical', 'documents', 'snapshots', 'cases'])
        assert.equal(row[field], base[field])
      const run = repeat.regression.splits[split]
      assert.equal(run.engine, review.engine)
      assert.equal(run.groups, row.groups)
      assert.equal(run.groups, run.identicalDecisions)
      assert.equal(run.groups, run.stableWithinRepeat)
      assert.deepEqual(run.differences, [])
    }
  }
  assert.equal(
    repeat.controls.runs.reduce((n, r) => n + r.size, 0),
    7067,
  )
  for (const workload of repeat.workloads) {
    const { script, results } = await archive(`benchmark-${workload.reference}`)
    assert.equal(script, workload.script)
    assert.equal(results.length, workload.tasks)
    assert.equal(
      workload.output,
      hash(results.map(({ id, size, sha256 }) => ({ id, size, sha256 }))),
    )
  }
})
