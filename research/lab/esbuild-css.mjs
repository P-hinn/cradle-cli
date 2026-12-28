// Diagnostic for zero-byte CSS contributions in JavaScript. Only compile
// the controlled application below, and never execute its output.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { build, version } from 'esbuild'
import { analyzeBuild, parseBuildAnalysis, resolveNpm } from '../../dist/index.js'
import { json, makeFixture, read } from './fixture.mjs'
import { fingerprints, lab, out } from './protocol.mjs'
import { digest } from './scoring.mjs'

const started = new Date().toISOString()
const source = 'node_modules/theme/index.css'
const js = 'dist/main.js'
const css = 'dist/main.css'
const marker = 'cradle_style_marker_61'
const scenarios = [
  'full',
  'missing-contribution',
  'missing-contribution-and-link',
  'wrong-link',
  'missing-output',
  'js-only',
  'js-only-no-link',
]

async function sample(dir, minify, maps) {
  await makeFixture(dir, {
    name: 'css-test',
    entry: "import 'theme/index.css';globalThis.product=1;",
    packages: [{ name: 'theme', version: '2.0.0' }],
  })
  const pkg = join(dir, 'node_modules/theme/package.json')
  const manifest = { ...(await read(pkg)), sideEffects: true }
  await json(pkg, manifest)
  const lock = await read(join(dir, 'package-lock.json'))
  lock.packages['node_modules/theme'] = manifest
  await json(join(dir, 'package-lock.json'), lock)
  await writeFile(join(dir, source), `h1 {--source:"${marker}";color:#234567;}`)
  const result = await build({
    absWorkingDir: dir,
    entryPoints: ['main.js'],
    outdir: 'dist',
    write: false,
    metafile: true,
    sourcemap: maps,
    format: 'esm',
    splitting: true,
    bundle: true,
    minify,
  })
  const graph = await resolveNpm({ projectDir: dir, includeDev: true })
  const outputs = result.metafile.outputs
  assert.equal(outputs[js].cssBundle, css)
  assert.equal(outputs[js].inputs[source].bytesInOutput, 0)
  assert(outputs[css].inputs[source].bytesInOutput > 0)
  const files = result.outputFiles.map((f) => ({ path: basename(f.path), content: f.contents }))
  return scenarios.map((scenario) => {
    const data = structuredClone(result.metafile)
    const onlyJs = scenario.startsWith('js-only')
    const artifacts = files.filter((f) => !onlyJs || !f.path.includes('.css'))
    if (scenario === 'missing-output' || onlyJs) {
      delete data.outputs[css]
      delete data.outputs[`${css}.map`]
    } else if (scenario !== 'full') delete data.outputs[css].inputs[source]
    if (scenario === 'missing-contribution-and-link' || scenario === 'js-only-no-link')
      delete data.outputs[js].cssBundle
    if (scenario === 'wrong-link') data.outputs[js].cssBundle = 'dist/gone.css'

    // Determine presence from emitted text, independently of Cradle or the metafile.
    const present = artifacts.some(
      (f) => f.path.endsWith('.css') && Buffer.from(f.content).includes(marker),
    )
    assert.equal(present, !onlyJs)
    const analysis = analyzeBuild({
      graph,
      directory: 'dist',
      artifacts,
      lockfile: 'package-lock.json',
      metadata: [{ path: 'metafile.json', data }],
      completeMetadata: true,
    })
    assert.deepEqual(parseBuildAnalysis(JSON.stringify(analysis)), analysis)
    const component = analysis.components.find((c) => c.name === 'theme')
    const row = {
      minify,
      maps,
      scenario,
      present,
      state: component.state,
      closed: analysis.completeMetadata,
      issues: analysis.issues.map((i) => i.code),
      jsBytes: outputs[js].inputs[source].bytesInOutput,
      cssBytes: outputs[css].inputs[source].bytesInOutput,
      artifactHash: digest(JSON.stringify(analysis.artifacts)),
    }
    if (process.argv.includes('--check')) {
      assert.notEqual(row.state, 'EXCLUDED', JSON.stringify(row))
      if (scenario === 'full')
        assert.equal(row.state, maps ? 'ARTIFACT_CONFIRMED' : 'BUILD_INCLUDED')
      if (['wrong-link', 'missing-output', 'js-only'].includes(scenario))
        assert.equal(row.closed, false)
      if (onlyJs || (!maps && scenario !== 'full'))
        assert.equal(row.state, 'UNKNOWN', JSON.stringify(row))
    }
    return row
  })
}
await mkdir(out, { recursive: true })
const temp = await realpath(await mkdtemp(join(out, 'esbuild-css-')))
const cases = []
try {
  for (const minify of [false, true])
    for (const maps of [false, true])
      cases.push(...(await sample(join(temp, `${minify}-${maps}`), minify, maps)))
} finally {
  await rm(temp, { recursive: true, force: true })
}
await json(join(out, 'esbuild-css.json'), {
  started,
  node: process.version,
  platform: process.platform,
  arch: process.arch,
  esbuild: version,
  engine: (await fingerprints()).engine,
  script: digest(await readFile(new URL(import.meta.url))),
  lock: digest(await readFile(join(lab, 'package-lock.json'))),
  cases,
})
console.log(
  JSON.stringify({
    cases: cases.length,
    incorrectExclusions: cases.filter((c) => c.present && c.state === 'EXCLUDED').length,
    jsOnlyExcluded: cases.filter((c) => !c.present && c.state === 'EXCLUDED').length,
    confirmed: cases.filter((c) => c.state === 'ARTIFACT_CONFIRMED').length,
    unresolved: cases.filter((c) => c.state === 'UNKNOWN').length,
  }),
)
