// Distinguish a preserved notice from generated code in a real bundle.
// Only compile these fixed local fixtures. Never run the emitted JavaScript.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { analyzeBuild, parseBuildAnalysis, resolveNpm } from '../../dist/index.js'
import { bundle } from './bundlers.mjs'
import { json, makeFixture, read } from './fixture.mjs'
import { fingerprints, lab, out } from './protocol.mjs'
import { digest } from './scoring.mjs'

const started = new Date().toISOString()
const notice = 'NOTICE_MARKER_938172'
const payload = 'CODE_MARKER_581636'
const bodies = {
  notice: `/*! @license ${notice} */\n`,
  multiline: `/*! @license\n * ${notice}\n */\n`,
  unused: `/*! @license ${notice} */\nexport const placeholder="${payload}";\n`,
  live: `/*! @license ${notice} */\nglobalThis.check("${payload}");\n`,
}

async function sample(dir, bundler, minify, kind) {
  const fixture = {
    name: 'notice-test',
    external: [],
    entry: "import 'theme';globalThis.product=1;",
    packages: [{ name: 'theme', version: '8.1.4', body: bodies[kind] }],
  }
  await makeFixture(dir, fixture)
  const manifest = join(dir, 'node_modules/theme/package.json')
  await json(manifest, { ...(await read(manifest)), sideEffects: true })
  const meta = await bundle(bundler, dir, fixture, { minify, maps: true })
  const dist = join(dir, 'dist')
  const files = []
  for (const file of await readdir(dist, { recursive: true, withFileTypes: true })) {
    if (!file.isFile()) continue
    const location = join(file.parentPath, file.name)
    files.push({
      path: relative(dist, location).replaceAll('\\', '/'),
      content: await readFile(location, 'utf8'),
    })
  }
  const texts = (suffix) =>
    files
      .filter((f) => f.path.endsWith(suffix))
      .map((f) => f.content)
      .join('\n')
  // An unused export may still be emitted without minification. Inspect the
  // actual scripts rather than inferring membership from the input category.
  const js = texts('.js')
  const actual = js.includes(payload)
  if (kind === 'live') assert(actual)
  if (kind === 'notice' || kind === 'multiline') assert(!actual)
  const graph = await resolveNpm({ projectDir: dir, includeDev: true })
  const input = {
    graph,
    directory: 'dist',
    lockfile: 'package-lock.json',
    projectDir: dir,
    metadata: [{ path: meta, data: await read(join(dir, meta)) }],
  }
  return [true, false].map((embedded) => {
    const artifacts = embedded
      ? files
      : files.map((file) => {
          if (!file.path.endsWith('.map')) return file
          const map = JSON.parse(file.content)
          delete map.sourcesContent
          return { path: file.path, content: JSON.stringify(map) }
        })
    const analysis = analyzeBuild({ ...input, artifacts })
    assert.deepEqual(parseBuildAnalysis(JSON.stringify(analysis)), analysis)
    const component = analysis.components.find((c) => c.name === 'theme')
    const row = {
      bundler,
      minify,
      kind,
      embedded,
      actual,
      inCode: js.includes(notice),
      inText: texts('.txt').includes(notice),
      jsHash: digest(js),
      state: component.state,
      mapped: component.evidence
        .filter((e) => e.signal === 'mapped')
        .reduce((n, e) => n + (e.positions ?? 0), 0),
      listed: component.evidence.some((e) => e.signal === 'listed'),
    }
    if (process.argv.includes('--check')) {
      assert.equal(row.state === 'ARTIFACT_CONFIRMED', actual, JSON.stringify(row))
      assert.equal(row.mapped > 0, actual, JSON.stringify(row))
    }
    return row
  })
}

await mkdir(out, { recursive: true })
const temp = await realpath(await mkdtemp(join(out, 'notices-')))
const cases = []
try {
  for (const bundler of ['vite', 'esbuild', 'rollup', 'webpack'])
    for (const minify of [false, true])
      for (const kind of Object.keys(bodies))
        cases.push(
          ...(await sample(join(temp, `${bundler}-${minify}-${kind}`), bundler, minify, kind)),
        )
} finally {
  await rm(temp, { recursive: true, force: true })
}
const inputs = {}
for (const path of ['notices.mjs', 'fixture.mjs', 'bundlers.mjs', 'package-lock.json'])
  inputs[path] = digest(await readFile(join(lab, path)))
await json(join(out, 'notices.json'), {
  started,
  node: process.version,
  platform: process.platform,
  arch: process.arch,
  engine: (await fingerprints()).engine,
  inputs,
  cases,
})
console.log(
  JSON.stringify({
    builds: cases.length / 2,
    cases: cases.length,
    present: cases.filter((c) => c.actual).length,
    trueConfirmed: cases.filter((c) => c.actual && c.state === 'ARTIFACT_CONFIRMED').length,
    falseConfirmed: cases.filter((c) => !c.actual && c.state === 'ARTIFACT_CONFIRMED').length,
  }),
)
