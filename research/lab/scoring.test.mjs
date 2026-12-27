import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { test } from 'node:test'
import { historicalProtocol } from './archive.mjs'
import { read } from './fixture.mjs'
import { lab, methods, projects } from './protocol.mjs'
import { aggregate, digest, score, unique } from './scoring.mjs'

test('version mix-ups are a subset of false positives, including scoped identities', () => {
  const answer = {
    truth: ['@lab/lib@2', 'a@1'],
    candidates: ['@lab/lib@1', '@lab/lib@2', 'a@1', 'z@8'],
  }
  const row = score(answer, {
    predicted: ['@lab/lib@1', 'a@1', 'x@1'],
    confirmed: ['a@1'],
    excluded: ['z@8'],
  })
  assert.deepEqual(row, {
    candidates: 4,
    tp: 1,
    fp: 2,
    fn: 1,
    open: 1,
    deliveryUnknown: 2,
    versionErrors: 1,
    confirmed: 1,
    wrongConfirmed: 0,
    excluded: 1,
    wrongExcluded: 0,
    conflicts: 0,
  })
  const metrics = aggregate([row])
  assert.equal(metrics.precision, 1 / 3)
  assert.equal(metrics.recall, 1 / 2)
  assert.equal(metrics.f1, 2 / 5)
})
test('undefined precision differs from zero recall, and abstention still costs recall', () => {
  const answer = { truth: ['a@1'], candidates: ['a@1'] }
  const empty = score(answer, { predicted: [] })
  const hit = score(answer, { predicted: ['a@1'] })
  assert.equal(aggregate([empty]).precision, null)
  assert.equal(aggregate([empty]).recall, 0)
  assert.equal(aggregate([empty, hit]).f1, 2 / 3)
  assert.equal(aggregate([hit]).deliveryUnknownRate, 1)
  assert.equal(score(answer, { predicted: [], excluded: ['a@1'] }).wrongExcluded, 1)
  assert.throws(() => score(answer, { predicted: ['a@1', 'a@1'] }))
})
const data = join(lab, '../data')
for (const split of ['development', 'validation'])
  test(`archived ${split} decisions, raw samples, oracle and reference boundaries agree`, async () => {
    const protocol = await read(join(data, 'protocol.json'))
    const study = await read(join(data, `${split}.json`))
    const refs = await read(join(data, `${split}-references.json`))
    const definitions = await projects(split)
    assert.equal(study.engine, protocol.engine)
    assert.equal(study.protocol, protocol.protocol)
    assert.equal(study.dataset, protocol[split])
    assert.equal(refs.dataset, study.dataset)
    assert.equal(study.dataset, digest(JSON.stringify(definitions)))
    assert.equal(study.repetitions, protocol.repetitions)
    assert.deepEqual(methods, protocol.methods)
    assert.equal(study.projects.length, definitions.length)
    assert.equal(refs.results.length, definitions.length)
    for (const fixture of definitions) {
      const project = study.projects.find((p) => p.name === fixture.name)
      assert.deepEqual(
        project.inventory,
        fixture.packages.map(({ name, version, present }) => ({ name, version, present })),
      )
      const cases = study.cases.filter((c) => c.caseId.startsWith(`${fixture.name}/`))
      assert.equal(cases.length, 4 * (fixture.packages.some((p) => p.owner) ? 11 : 7))
      const r = refs.results.find((x) => x.project === fixture.name)
      assert(r.identicalPluginOutput)
      assert.equal(
        r.payload,
        study.builds.find(
          (x) => x.project === fixture.name && x.bundler === 'webpack' && x.variant === 'full',
        ).first.payload,
      )
      const ids = (list) => unique(list.map((p) => `${p.name}@${p.version}`))
      assert.deepEqual(r.answer.truth, ids(fixture.packages.filter((p) => p.present)))
      assert.deepEqual(r.answer.candidates, ids(fixture.packages))
      assert.equal(r.observations.length, 8)
      for (const obs of r.observations) {
        const counts = score(r.answer, obs)
        for (const key of ['tp', 'fp', 'fn', 'versionErrors']) assert.equal(counts[key], obs[key])
        if (obs.tool.startsWith('Cradle '))
          assert.deepEqual(
            obs.predicted,
            cases.find((c) => c.caseId.endsWith('/webpack/full')).results[obs.tool.slice(-1)]
              .predicted,
          )
      }
    }
    execFileSync(process.execPath, [join(lab, 'verify.mjs'), split, data])
  })

test('the original protocol is reproducible with the archived lab lockfile', async () => {
  const protocol = await read(join(data, 'protocol.json'))
  assert.equal(await historicalProtocol(), protocol.protocol)
  const archive = await read(join(data, 'protocol-lock.json'))
  const active = await read(join(lab, 'package-lock.json'))
  const required = ({ packages }) =>
    Object.entries(packages).filter(([id, pkg]) => id && !pkg.optional)
  assert.deepEqual(archive.packages[''].devDependencies, active.packages[''].devDependencies)
  assert.deepEqual(required(archive), required(active))
})
