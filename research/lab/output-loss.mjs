// Diagnostic for per-output evidence loss, separate from the archived
// accuracy study. Only compile the fixed modules below. Never run the bundles.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { artifactCoverage, parseBuildAnalysis } from '../../dist/index.js'
import { bundle } from './bundlers.mjs'
import { json, makeFixture } from './fixture.mjs'
import { fingerprints, lab, out } from './protocol.mjs'
import { digest } from './scoring.mjs'

const started = new Date().toISOString()
const cli = join(lab, '../../dist/cli/index.js')
const name = 'paired-output'
const roles = ['initial', 'lazy']
const token = (role) => `cradle_payload_${role}_7x`

function run(dir, args, status = 0) {
  const result = spawnSync(process.execPath, [cli, ...args, '--format', 'json'], {
    encoding: 'utf8',
    cwd: dir,
  })
  assert.equal(
    result.status,
    status,
    `${args.join(' ')}\n${result.stderr}\n${result.stdout.slice(0, 512)}`,
  )
  return JSON.parse(result.stdout)
}

async function sample(dir, bundler, minify) {
  const source = (role) => `export const marker = ["${token(role)}",globalThis.payloadInput];\n`
  const fixture = {
    name: 'output-test',
    packages: [{ name, version: '1.0.0', body: source('initial') }],
    external: [],
    entry: `import {marker} from '${name}'; globalThis.report=[marker,()=>import('${name}/lazy.js').then(m=>m.marker)]`,
  }
  await makeFixture(dir, fixture)
  await writeFile(join(dir, 'node_modules', name, 'lazy.js'), source('lazy'))
  await bundle(bundler, dir, fixture, { minify, maps: true })
  const dist = join(dir, 'dist')
  const mirror = join(dir, 'private-maps')
  const paths = new Map()
  // Establish the oracle from the JS markers, independently of map paths.
  for (const file of (await readdir(dist, { recursive: true })).sort()) {
    if (file.endsWith('.js.map')) {
      await mkdir(dirname(join(mirror, file)), { recursive: true })
      await rename(join(dist, file), join(mirror, file))
    }
    if (!file.endsWith('.js')) continue
    const code = await readFile(join(dist, file), 'utf8')
    for (const role of roles)
      if (code.includes(token(role))) {
        assert(!paths.has(role))
        paths.set(role, file.replaceAll('\\', '/'))
      }
  }
  assert.equal(new Set(paths.values()).size, 2)
  const analyze = (output) =>
    parseBuildAnalysis(
      JSON.stringify(
        run(dir, ['analyze-build', '--map-dir', 'private-maps', '--output-dir', output]),
      ),
    )
  const before = analyze('before')
  const ref = before.components.find((c) => c.name === name)?.ref
  assert(ref)
  const confirmed = (analysis) =>
    artifactCoverage(analysis)
      .outputs.filter((o) => o.confirmed.includes(ref))
      .map((o) => o.path)
      .sort()
  const original = confirmed(before)
  const cases = []
  for (const role of roles) {
    const path = paths.get(role)
    const map = join(mirror, `${path}.map`)
    const missing = join(dir, 'removed.map')
    await rename(map, missing)
    const after = analyze('after')
    await rename(missing, map)
    assert.deepEqual(before.artifacts, after.artifacts)
    const args = [
      'compare-builds',
      'before/analysis.json',
      'after/analysis.json',
      '--fail-on',
      'lost',
    ]
    const comparison = run(dir, args)
    const check = run(dir, [...args, '--fail-on-output-loss'], comparison.outputLosses ? 1 : 0)
    const restored = run(dir, [
      'compare-builds',
      'after/analysis.json',
      'before/analysis.json',
      '--fail-on-output-loss',
    ])
    const change = check.components
      .find((c) => c.before?.ref === ref)
      ?.outputChanges?.find((d) => d.path === path)
    const row = {
      bundler,
      minify,
      role,
      path,
      artifactsSha256: digest(JSON.stringify(before.artifacts)),
      confirmedBefore: original,
      confirmedAfter: confirmed(after),
      level: change?.after ?? null,
      files: check.files.length,
      global: comparison.failures,
      local: check.failures,
    }
    cases.push(row)
    if (process.argv.includes('--check')) {
      assert.deepEqual(original, [...paths.values()].sort(), JSON.stringify(row))
      assert.deepEqual(
        row.confirmedAfter,
        original.filter((f) => f !== path),
      )
      assert.equal(row.files, 0)
      assert.equal(change.before, 'confirmed')
      assert.equal(check.outputLosses, 1)
      assert.deepEqual(comparison.failures, [])
      assert.deepEqual(check.failures, ['output-loss'])
      assert.deepEqual(restored.failures, [])
    }
  }
  return cases
}
await mkdir(out, { recursive: true })
const temp = await realpath(await mkdtemp(join(out, 'output-loss-')))
const cases = []
try {
  for (const bundler of ['vite', 'esbuild', 'rollup', 'webpack'])
    for (const minify of [false, true]) {
      const dir = join(temp, bundler, minify ? 'compact' : 'readable')
      cases.push(...(await sample(dir, bundler, minify)))
    }
} finally {
  await rm(temp, { recursive: true, force: true })
}
const record = {
  started,
  node: process.version,
  platform: process.platform,
  arch: process.arch,
  engine: (await fingerprints()).engine,
  inputs: Object.fromEntries(
    await Promise.all(
      [
        'output-loss.mjs',
        'bundlers.mjs',
        'fixture.mjs',
        'package-lock.json',
        '../../src/core/build/verify.ts',
        '../../src/core/build/compare.ts',
        '../../src/cli/build-review.ts',
      ].map(async (file) => [file, digest(await readFile(join(lab, file)))]),
    ),
  ),
  cases,
}
await json(join(out, 'output-loss.json'), record)
console.log(
  JSON.stringify({
    builds: cases.length / 2,
    removedMaps: cases.length,
    losses: cases.filter((c) => c.local.includes('output-loss')).length,
    changedFiles: cases.reduce((sum, c) => sum + c.files, 0),
  }),
)
