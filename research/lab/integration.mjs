// End-to-end parity check. Reuse the repository's vendored schema validators.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseBuildAnalysis, sbomQuality } from '../../dist/index.js'
import { validateBom, validateSpdx } from '../../test/support/schema.ts'
import { bundle } from './bundlers.mjs'
import { bundlers } from './cases.mjs'
import { json, makeFixture, oracle, read } from './fixture.mjs'
import { fingerprints, lab, native, out, projects, repo } from './protocol.mjs'
import { digest, unique } from './scoring.mjs'

const started = new Date().toISOString()
const hashes = await fingerprints()
await mkdir(out, { recursive: true })
const root = await mkdtemp(join(out, 'integration-'))
process.chdir(root)
const cases = []
const cli = (dir, ...args) =>
  execFileSync(process.execPath, [join(repo, 'dist/cli/index.js'), ...args, '--format', 'json'], {
    cwd: dir,
    encoding: 'utf8',
  })
for (const split of ['development', 'validation']) {
  const study = await read(join(lab, '../data', `${split}.json`))
  for (const fixture of await projects(split)) {
    for (const provider of bundlers) {
      for (const variant of native) {
        const id = [fixture.name, provider, variant].join('/')
        const expected = study.cases.find((c) => c.caseId === id).results.D
        const dir = join(root, id)
        await mkdir(dir, { recursive: true })
        await makeFixture(dir, fixture)
        await bundle(provider, dir, fixture, {
          minify: variant !== 'readable',
          maps: variant !== 'no-maps',
        })
        const answer = await oracle(dir, fixture)
        const snapshots = []
        const documents = []
        for (const spec of ['1.6', '1.7']) {
          const output = `review-${spec}`
          const raw = cli(
            dir,
            'analyze-build',
            '--spec-version',
            spec,
            '--sbom-format',
            'both',
            '--output-dir',
            output,
            '--timestamp',
            started,
            '--serial-number',
            'urn:uuid:11111111-2222-4333-8444-555555555555',
          )
          const analysis = parseBuildAnalysis(raw)
          const ids = (test) =>
            unique(analysis.components.filter(test).map((p) => `${p.name}@${p.version}`))
          assert.deepEqual(
            ids((p) => p.delivery === 'confirmed'),
            expected.confirmed,
            id,
          )
          assert.deepEqual(
            ids((p) => p.state === 'BUILD_INCLUDED' || p.delivery === 'confirmed'),
            expected.predicted,
            id,
          )
          const snapshot = join(output, 'analysis.json')
          assert.equal(await readFile(join(dir, snapshot), 'utf8'), raw)
          const html = await readFile(join(dir, output, 'report.html'), 'utf8')
          assert(html.includes('id="build"') && !html.includes('payload_'))
          snapshots.push(snapshot)
          for (const prefix of ['sbom', 'artifact']) {
            for (const format of ['cdx', 'spdx']) {
              const file = join(output, `${prefix}.${format}.json`)
              const content = await readFile(join(dir, file), 'utf8')
              const body = JSON.parse(content)
              const result = format === 'cdx' ? validateBom(body, spec) : validateSpdx(body)
              assert.deepEqual(result.errors, [], id)
              const review = sbomQuality(content, analysis)
              assert.equal(review.comparison.binding, 'match')
              assert.deepEqual(review.comparison.missing, [])
              const packages = unique(review.components.map((p) => `${p.name}@${p.version}`))
              assert.deepEqual(
                packages,
                prefix === 'sbom' ? answer.candidates : expected.confirmed,
                id,
              )
              documents.push([file, digest(content)])
            }
          }
          const check = JSON.parse(
            cli(
              dir,
              'verify-artifact',
              '--analysis',
              snapshot,
              '--sbom',
              join(output, 'artifact.spdx.json'),
            ),
          )
          assert.equal(check.status, 'match')
          const quality = JSON.parse(
            cli(dir, 'sbom-quality', join(output, 'artifact.cdx.json'), '--analysis', snapshot),
          )
          assert.equal(quality.comparison.covered, expected.confirmed.length)
        }
        const changes = JSON.parse(cli(dir, 'compare-builds', ...snapshots, '--fail-on', 'any'))
        assert.deepEqual(changes.kinds, [])
        cases.push({
          id,
          confirmed: expected.confirmed,
          documents: digest(JSON.stringify(documents)),
          schemaChecks: documents.length,
        })
      }
      console.log(fixture.name, provider, cases.length)
    }
  }
}
assert.deepEqual(await fingerprints(), hashes)
await json(join(out, 'integration.json'), {
  started,
  finished: new Date().toISOString(),
  node: process.version,
  ...hashes,
  script: digest(await readFile(join(lab, 'integration.mjs'))),
  cases,
})
