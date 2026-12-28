// esbuild can retain a package's notice between two other modules on
// the same output line. Compile fixed local fixtures, never execute them.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { build, version } from 'esbuild'
import { analyzeBuild, parseBuildAnalysis, resolveNpm, verifyArtifact } from '../../dist/index.js'
import { json } from './fixture.mjs'
import { fingerprints, lab, out } from './protocol.mjs'
import { digest } from './scoring.mjs'

const started = new Date().toISOString()
const marker = 'PAYLOAD_TEST_368754'
const notice = 'NOTICE_TEST_817352'
const pkg = { name: 'package-a', version: '8.1.4' }
const forms = {
  block: `/*! ${notice} */`,
  license: `/** @license ${notice} */`,
  line: `//! ${notice}`,
}
const modes = ['none', 'inline', 'eof', 'linked']
await mkdir(out, { recursive: true })
const projectDir = await realpath(await mkdtemp(join(out, 'inline-notices-')))
const installed = join(projectDir, 'node_modules', pkg.name)

async function fixture() {
  const product = {
    name: 'notice-assembly',
    version: '1.0.0',
    dependencies: { [pkg.name]: pkg.version },
  }
  await mkdir(installed, { recursive: true })
  await json(join(projectDir, 'package.json'), product)
  await json(join(installed, 'package.json'), pkg)
  await json(join(projectDir, 'package-lock.json'), {
    lockfileVersion: 3,
    packages: { '': product, [`node_modules/${pkg.name}`]: pkg },
  })
  return resolveNpm({ projectDir, includeDev: true })
}

async function sample(graph, extension, kind, form, minify, legalComments) {
  const css = extension === 'css'
  const file = `app.${extension}`
  const quoted = kind === 'string' ? `/*! ${marker} */` : marker
  const body =
    kind === 'only'
      ? ''
      : kind === 'unused'
        ? `export const s="${marker}"`
        : css
          ? `.a{content:"${quoted}"}`
          : `globalThis.call("${quoted}")`
  await writeFile(join(installed, file), `${forms[form]}\n${body}`)
  await writeFile(join(projectDir, `prefix.${extension}`), css ? 'a{color:blue}' : 'before()')
  await writeFile(
    join(projectDir, file),
    css
      ? '@import "./prefix.css"; @import "package-a/app.css"; p{color:red}'
      : 'import "./prefix.js"; import "package-a/app.js"; after()',
  )
  const result = await build({
    absWorkingDir: projectDir,
    entryPoints: [file],
    outdir: 'dist',
    bundle: true,
    write: false,
    format: 'esm',
    sourcemap: 'linked',
    metafile: true,
    minify,
    legalComments,
  })
  const artifacts = result.outputFiles
    .map((f) => ({
      path: relative(join(projectDir, 'dist'), f.path).replaceAll('\\', '/'),
      content: f.text,
    }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  const output = artifacts.find((f) => f.path === file).content
  const actual = output.includes(marker)
  assert.equal(actual, kind === 'live' || kind === 'string')
  const row = {
    extension,
    kind,
    form,
    minify,
    legalComments,
    actual,
    retained: output.includes(notice),
    fileHash: digest(JSON.stringify(artifacts)),
    metadataHash: digest(JSON.stringify(result.metafile)),
  }
  for (const method of ['sourcemap', 'combined']) {
    const analysis = analyzeBuild({
      method,
      graph,
      projectDir,
      directory: 'dist',
      artifacts,
      lockfile: 'package-lock.json',
      metadata: [{ path: 'metafile.json', data: result.metafile }],
    })
    assert.deepEqual(parseBuildAnalysis(JSON.stringify(analysis)), analysis)
    assert.equal(verifyArtifact(analysis, artifacts).status, 'match')
    const entry = analysis.components.find((c) => c.name === pkg.name)
    row[method] = entry.state
    if (process.argv.includes('--check'))
      assert.equal(entry.state === 'ARTIFACT_CONFIRMED', actual, JSON.stringify(row))
  }
  return row
}

const cases = []
try {
  const graph = await fixture()
  for (const extension of ['js', 'css'])
    for (const kind of extension === 'js'
      ? ['only', 'unused', 'live', 'string']
      : ['only', 'live', 'string'])
      for (const form of extension === 'js' ? Object.keys(forms) : ['block', 'license'])
        for (const minify of [false, true])
          for (const mode of modes)
            cases.push(await sample(graph, extension, kind, form, minify, mode))
} finally {
  await rm(projectDir, { recursive: true, force: true })
}
const inputs = {}
for (const path of ['inline-notices.mjs', 'fixture.mjs', 'package-lock.json'])
  inputs[path] = digest(await readFile(join(lab, path)))
const record = {
  started,
  engine: (await fingerprints()).engine,
  node: process.version,
  platform: process.platform,
  arch: process.arch,
  esbuild: version,
  inputs,
  cases,
}
await json(join(out, 'inline-notices.json'), record)
const summary = { builds: cases.length, actual: cases.filter((c) => c.actual).length }
for (const method of ['sourcemap', 'combined']) {
  const confirmed = cases.filter((c) => c[method] === 'ARTIFACT_CONFIRMED')
  summary[method] = {
    correct: confirmed.filter((c) => c.actual).length,
    incorrect: confirmed.filter((c) => !c.actual).length,
  }
}
console.log(JSON.stringify(summary))
