// Run only on the synthetic Webpack projects from this laboratory.
// Syft and cdxgen operate on two isolated input boundaries, with no installation.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { bundle } from './bundlers.mjs'
import { filesDigest } from './cases.mjs'
import { json, makeFixture, oracle, read } from './fixture.mjs'
import { lab, out, projects, run } from './protocol.mjs'
import { digest, score, unique } from './scoring.mjs'

const split = process.argv[2]
const fixtures = await projects(split)
const started = new Date().toISOString()
const syft = process.env.SYFT_BIN || 'syft'
const cdxgen = process.env.CDXGEN_BIN || 'cdxgen'
const tmp = await mkdtemp(join(tmpdir(), 'cradle-ref-'))
const env = {
  ...process.env,
  SYFT_CHECK_FOR_APP_UPDATE: 'false',
  CDXGEN_OFFLINE: '1',
  FETCH_LICENSE: 'false',
}
function invoke(cwd, command, args) {
  return execFileSync(command, args, { cwd, env, encoding: 'utf8', timeout: 90_000 })
}
const tools = {
  syft: JSON.parse(invoke(tmp, syft, ['version', '-o', 'json'])).version,
  cdxgen: /Generator ([0-9.]+)/.exec(invoke(tmp, cdxgen, ['--version']))?.[1],
  webpack: (await read(join(lab, 'node_modules/webpack/package.json'))).version,
  plugin: (await read(join(lab, 'node_modules/@cyclonedx/webpack-plugin/package.json'))).version,
}
assert(tools.cdxgen)
await mkdir(out, { recursive: true })
const root = await mkdtemp(join(out, `ref-${split}-`))
const results = []
for (const fixture of fixtures) {
  const dir = join(root, fixture.name)
  await makeFixture(dir, fixture)
  const metadata = await bundle('webpack', dir, fixture)
  const answer = await oracle(dir, fixture)
  await bundle('webpack', dir, fixture, { reference: true })
  const pluginDir = join(dir, 'reference')
  const emitted = (await readdir(pluginDir, { recursive: true }))
    .filter((file) => file.endsWith('.js'))
    .sort()
  assert.deepEqual(emitted, answer.files, 'Plugin changed the emitted JS inventory')
  const localDigest = await filesDigest(join(dir, 'dist'), emitted)
  const payload = await filesDigest(
    dir,
    emitted.map((f) => `dist/${f.replaceAll('\\', '/')}`),
  )
  assert.equal(
    await filesDigest(pluginDir, emitted),
    localDigest,
    'Plugin changed emitted JS bytes',
  )
  const cwd = join(tmp, fixture.name)
  const observations = []
  async function observe(tool, scope, document) {
    const doc = await read(document)
    const components = doc.components ?? []
    const ids = components.flatMap((c) => {
      if (!c.purl?.startsWith('pkg:npm/')) return []
      const id = decodeURIComponent(c.purl.slice('pkg:npm/'.length).split(/[?#]/)[0])
      if (id === `${fixture.name}@1.0.0` || id.lastIndexOf('@') < 1) return []
      return [id]
    })
    const predicted = unique(ids)
    const { tp, fp, fn, versionErrors } = score(answer, { predicted })
    observations.push({
      tool,
      scope,
      predicted,
      unscored: components.length - ids.length,
      tp,
      fp,
      fn,
      versionErrors,
    })
  }
  await observe('CycloneDX Webpack Plugin', 'compilation', join(pluginDir, 'bom/bom.json'))
  for (const scope of ['inventory', 'bundle']) {
    const files = scope === 'inventory' ? ['package.json', 'package-lock.json'] : emitted
    for (const file of files) {
      await mkdir(dirname(join(cwd, scope, file)), { recursive: true })
      await copyFile(join(dir, scope === 'inventory' ? '' : 'dist', file), join(cwd, scope, file))
    }
    invoke(cwd, syft, ['scan', `dir:${scope}`, '-q', '-o', `cyclonedx-json=${scope}.syft.json`])
    await observe('Syft', scope, join(cwd, `${scope}.syft.json`))
    invoke(cwd, cdxgen, [
      '-t',
      'js',
      '--no-install-deps',
      '--no-babel',
      '--no-recurse',
      '--spec-version',
      '1.6',
      '-o',
      `${scope}.cdxgen.json`,
      scope,
    ])
    await observe('cdxgen', scope, join(cwd, `${scope}.cdxgen.json`))
  }
  for (const [method, scope] of [
    ['A', 'inventory'],
    ['B', 'compilation'],
    ['D', 'combined'],
  ]) {
    const { predicted } = run({ dir, metadata: [metadata] }, method).decisions
    const { tp, fp, fn, versionErrors } = score(answer, { predicted })
    observations.push({ tool: `Cradle ${method}`, scope, predicted, tp, fp, fn, versionErrors })
  }
  results.push({
    project: fixture.name,
    payload,
    identicalPluginOutput: true,
    answer,
    observations,
  })
  console.table(observations.map(({ predicted, ...row }) => ({ ...row, ids: predicted.length })))
}
await json(join(out, `${split}-references.json`), {
  split,
  started,
  finished: new Date().toISOString(),
  dataset: digest(JSON.stringify(fixtures)),
  tools,
  results,
})
console.log('Reference output', out)
