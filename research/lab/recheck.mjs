// Run only the local controlled fixtures. The archival reference files stay read-only.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { json, read } from './fixture.mjs'
import { lab, out, repo } from './protocol.mjs'
import { compareSeries, fileName, series } from './qa.mjs'
import { digest } from './scoring.mjs'

const stamp = () =>
  JSON.parse(
    execFileSync(process.execPath, [join(lab, 'chunks.mjs'), '--fingerprint'], {
      cwd: repo,
      encoding: 'utf8',
    }),
  )

const started = new Date().toISOString()
const source = stamp()
const runs = []
for (const name of Object.keys(series)) {
  const script = fileName(name)
  const args = [join(lab, script), '--check']
  if (name === 'named-assets') args.push('--named')
  execFileSync(process.execPath, args, { cwd: repo, stdio: ['ignore', 'ignore', 'inherit'] })
  const result = await read(join(out, `${name}.json`))
  const reference = await read(join(lab, '../qa', `${name}.json`))
  assert.equal(result.engine, source.engine, name)
  assert.equal(result.node, process.version, name)
  assert.ok(result.started >= started, `Stale results for ${name}`)
  const comparison = compareSeries(name, reference, result)
  runs.push(comparison)
  console.log(
    `${name} OK (${comparison.size} cases, ${comparison.changedRows.length} raw rows changed)`,
  )
}
assert.deepEqual(stamp(), source)
const inputs = {}
for (const path of ['recheck.mjs', 'qa.mjs', 'package-lock.json'])
  inputs[path] = digest(await readFile(join(lab, path)))
await json(join(out, 'recheck.json'), {
  started,
  finished: new Date().toISOString(),
  node: process.version,
  arch: process.arch,
  platform: process.platform,
  source,
  inputs,
  runs,
})
