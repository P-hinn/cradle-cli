// Follow-up diagnostics on selected validation cases. No rule fitting.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { prepare } from './cases.mjs'
import { json, read } from './fixture.mjs'
import { lab, out, projects, repo } from './protocol.mjs'

const study = await read(join(lab, '../data/validation.json'))
const fixtures = await projects('validation')
const selected = [
  ['validation-interop', 'esbuild', 'full', 'facade-bridge', 'D'],
  ['validation-interop', 'esbuild', 'readable', 'facade-bridge', 'D'],
  ['validation-nested', 'webpack', 'flattened', '@isolated/shared', 'D'],
  ['validation-nested', 'esbuild', 'flattened', '@isolated/shared', 'D+'],
  ['validation-nested', 'esbuild', 'ambiguous', '@isolated/shared', 'D'],
  ['validation-workspaces', 'webpack', 'full', 'dev-shipped', 'D'],
  ['validation-workspaces', 'vite', 'full', 'dev-shipped', 'D'],
]
await mkdir(out, { recursive: true })
const root = await mkdtemp(join(out, 'traces-'))
process.chdir(root)
const cases = new Map()
const traces = []
for (const [name, bundler, variant, pkg, method] of selected) {
  const fixture = fixtures.find((f) => f.name === name)
  const key = [name, bundler].join('/')
  if (!cases.has(key)) cases.set(key, (await prepare(bundler, root, fixture)).cases)
  const entry = cases.get(key).find((c) => c.variant === variant)
  const caseId = [name, bundler, variant].join('/')
  const archived = study.cases.find((c) => c.caseId === caseId)
  const args = [
    join(repo, 'dist/cli/index.js'),
    'analyze-build',
    entry.dir,
    '--format',
    'json',
    ...entry.metadata.flatMap((p) => ['--metadata', p]),
  ]
  if (method === 'D+') args.push('--match-sources')
  const analysis = JSON.parse(execFileSync(process.execPath, args, { encoding: 'utf8' }))
  const components = analysis.components.filter((c) => c.name === pkg)
  assert(components.length)
  for (const c of components) {
    const id = `${c.name}@${c.version}`
    assert.equal(c.delivery === 'confirmed', archived.results[method].confirmed.includes(id))
    assert.equal(
      ['ARTIFACT_CONFIRMED', 'BUILD_INCLUDED'].includes(c.state),
      archived.results[method].predicted.includes(id),
    )
  }
  traces.push({
    caseId,
    method,
    inputSha256: entry.inputSha256,
    sameInput: entry.inputSha256 === archived.inputSha256,
    issues: analysis.issues,
    components,
  })
  console.log(caseId, method, pkg, 'same input', traces.at(-1).sameInput)
}
await json(join(out, 'traces.json'), traces)
