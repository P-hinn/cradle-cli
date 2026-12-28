// Separate engineering control. Only compile these synthetic packages. No
// package installation, configuration discovery, or output execution.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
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
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { parseBuildAnalysis, readSbom, sbomQuality } from '../../dist/index.js'
import { bundle } from './bundlers.mjs'
import { json, makeFixture, oracle, read } from './fixture.mjs'
import { out, repo } from './protocol.mjs'
import { digest } from './scoring.mjs'

const managers = ['npm', 'pnpm', 'yarn-classic', 'yarn-berry']
const bundlers = ['vite', 'esbuild', 'rollup', 'webpack']
const id = (p) => `${p.name}@${p.version}`
const fixture = {
  name: 'alias-control',
  packages: [
    { name: '@sample/ink', alias: 'palette-retired', version: '0.9.0', present: false },
    { name: '@sample/ink', alias: 'palette-first', version: '1.4.0', present: true },
    { name: '@sample/ink', alias: 'palette-later', version: '2.0.0', present: true },
    { name: '@sample/ink', version: '3.1.0', direct: false, present: true },
    {
      name: '@sample/paint',
      alias: 'paint-box',
      version: '1.2.3',
      dependencies: { '@sample/ink': '3.1.0' },
      imports: 'import {marker as shade} from "@sample/ink";',
      value: '[TOKEN,shade]',
      present: true,
    },
    { name: '@sample/api', alias: 'runtime-api', version: '6.0.0', present: false },
    { name: '@sample/format', alias: 'tool', version: '7.0.0', dev: true, present: false },
  ],
  external: ['runtime-api'],
  entry: `import {marker as old} from 'palette-retired'
import {marker as first} from 'palette-first'
import {marker as paint} from 'paint-box'
import {marker as api} from 'runtime-api'
globalThis.colors=[first,paint,api,()=>import('palette-later').then(m=>m.marker)]`,
}

// Isolate lockfile differences. The installed files, including the direct
// aliases and a hoisted transitive version of the same package, stay fixed.
async function install(dir, manager) {
  await makeFixture(dir, fixture)
  const npm = join(dir, 'package-lock.json')
  if (manager === 'npm') return npm
  await rm(npm)
  const root = await read(join(dir, 'package.json'))
  const packages = fixture.packages
  if (manager === 'pnpm') {
    const path = join(dir, 'pnpm-lock.yaml')
    const edges = (deps) =>
      Object.fromEntries(
        Object.entries(deps).map(([name, specifier]) => [
          name,
          { specifier, version: specifier.replace(/^npm:/, '') },
        ]),
      )
    await json(path, {
      lockfileVersion: '9.0',
      importers: {
        '.': {
          dependencies: edges(root.dependencies),
          devDependencies: edges(root.devDependencies),
        },
      },
      packages: Object.fromEntries(packages.map((p) => [id(p), {}])),
      snapshots: Object.fromEntries(packages.map((p) => [id(p), { dependencies: p.dependencies }])),
    })
    return path
  }
  const path = join(dir, 'yarn.lock')
  if (manager === 'yarn-classic') {
    const records = packages.map((p) =>
      [
        `"${p.alias ? `${p.alias}@npm:` : ''}${id(p)}":`,
        `  version "${p.version}"`,
        ...(p.dependencies
          ? [
              '  dependencies:',
              ...Object.entries(p.dependencies).map(([name, v]) => `    "${name}" "${v}"`),
            ]
          : []),
      ].join('\n'),
    )
    await writeFile(path, ['# yarn lockfile v1', ...records].join('\n\n'))
  } else {
    const records = packages.map((p) =>
      [
        `"${p.alias ?? p.name}@npm:${p.alias ? id(p) : p.version}":`,
        `  version: ${p.version}`,
        `  resolution: "${p.name}@npm:${p.version}"`,
        ...(p.dependencies
          ? [
              '  dependencies:',
              ...Object.entries(p.dependencies).map(([name, v]) => `    "${name}": "npm:${v}"`),
            ]
          : []),
      ].join('\n'),
    )
    await writeFile(path, ['__metadata:\n  version: 8', ...records].join('\n\n'))
  }
  return path
}

function cli(...args) {
  return JSON.parse(
    execFileSync(process.execPath, [join(repo, 'dist/cli/index.js'), ...args, '--format', 'json'], {
      encoding: 'utf8',
      timeout: 30000,
    }),
  )
}

async function analyze(dir, bundler, metadata, mode, expected) {
  const output = join(dir, '.cradle', mode)
  const analysis = cli(
    'analyze-build',
    dir,
    '--metadata',
    metadata,
    '--bundler',
    bundler,
    '--output-dir',
    output,
    '--sbom-format',
    'both',
    ...(['attached', 'missing'].includes(mode) ? [] : ['--map-dir', 'private']),
    ...(['matched', 'incomplete', 'swapped'].includes(mode) ? ['--match-sources'] : []),
  )
  const path = join(output, 'analysis.json')
  assert.deepEqual(parseBuildAnalysis(await readFile(path, 'utf8')), analysis)
  if (bundler === 'webpack') {
    // Both the orphan and the concatenated module must survive stats
    // relocation, even when the version cannot be attributed uniquely.
    const observations = analysis.components
      .flatMap((c) => c.evidence)
      .filter((e) => e.provider === 'webpack' && e.module === 'node_modules/@sample/ink/index.js')
    assert(observations.some((e) => e.artifact === 'main.js'))
    assert(observations.some((e) => !e.artifact))
  }
  const confirmed = analysis.components
    .filter((c) => c.delivery === 'confirmed')
    .map(id)
    .sort()
  const excluded = analysis.components
    .filter((c) => c.delivery === 'excluded')
    .map(id)
    .sort()
  const resolved = analysis.components
    .filter((c) => c.stages.includes('RESOLVED'))
    .map(id)
    .sort()
  assert.deepEqual(resolved, expected.candidates)
  let checks = 0
  for (const scope of ['artifact', 'sbom'])
    for (const format of ['cdx', 'spdx']) {
      const file = join(output, `${scope}.${format}.json`)
      const raw = await readFile(file, 'utf8')
      const graph = readSbom(raw, { projectDir: dir, path: file })
      assert.deepEqual(graph.components.map(id).sort(), scope === 'artifact' ? confirmed : resolved)
      const quality = sbomQuality(raw, analysis)
      assert.equal(quality.comparison.binding, 'match')
      assert.equal(quality.comparison.inventoryMatches, true)
      const verification = cli(
        'verify-artifact',
        dir,
        '--analysis',
        path,
        '--sbom',
        file,
        '--require-binding',
      )
      assert.equal(verification.status, 'match')
      assert.deepEqual(verification.failures, [])
      checks++
    }
  return {
    confirmed,
    excluded,
    unresolved: analysis.summary.unresolved,
    issues: analysis.issues.map((i) => i.code).sort(),
    checks,
  }
}

// Challenge the opt-in matcher without changing the shipped JavaScript.
// The retired implementation has the same relative file name, but its
// marker is absent from every emitted chunk.
async function challenge(dir, maps) {
  const retired = await readFile(join(dir, 'node_modules/palette-retired/index.js'), 'utf8')
  let substitutions = 0
  for (const name of maps) {
    const file = join(dir, 'private', name)
    const map = await read(file)
    let modified = false
    for (const [i, path] of map.sources.entries()) {
      if (!path?.includes('node_modules/@sample/ink/index.js') || !map.sourcesContent?.[i]) continue
      map.sourcesContent[i] = retired
      modified = true
      substitutions++
    }
    if (modified) await json(file, map)
  }
  return substitutions
}

async function fingerprint(paths) {
  const hashes = []
  for (const path of paths.sort()) hashes.push([path, digest(await readFile(join(repo, path)))])
  return digest(JSON.stringify(hashes))
}

const result = {
  started: new Date().toISOString(),
  node: process.version,
  managers,
  bundlers,
  design: digest(JSON.stringify(fixture)),
  protocol: await fingerprint(
    ['alias-matrix.mjs', 'bundlers.mjs', 'fixture.mjs', 'package-lock.json', 'scoring.mjs'].map(
      (file) => `research/lab/${file}`,
    ),
  ),
  implementation: await fingerprint([
    'package-lock.json',
    ...(await readdir(join(repo, 'src'), { recursive: true }))
      .filter((file) => file.endsWith('.ts'))
      .map((file) => `src/${file.replaceAll('\\', '/')}`),
  ]),
  cases: [],
}
// Webpack uses the physical path for nameForCondition. Relocating stats
// relative to a symlinked temp root would leave part of the prefix behind.
const temp = await mkdtemp(join(await realpath(tmpdir()), 'cradle-alias-control-'))
try {
  for (const manager of managers)
    for (const bundler of bundlers) {
      const dir = join(temp, manager, bundler)
      const lock = await install(dir, manager)
      const metadata = await bundle(bundler, dir, fixture)
      const expected = await oracle(dir, fixture)
      if (result.truth) assert.deepEqual(expected.truth, result.truth)
      else {
        result.truth = expected.truth
        result.candidates = expected.candidates
      }
      const attached = await analyze(dir, bundler, metadata, 'attached', expected)
      const maps = (await readdir(join(dir, 'dist'), { recursive: true }))
        .filter((file) => file.endsWith('.map'))
        .sort()
      assert(maps.length)
      for (const file of maps) {
        const target = join(dir, 'private', file)
        await mkdir(dirname(target), { recursive: true })
        await rename(join(dir, 'dist', file), target)
      }
      const missing = await analyze(dir, bundler, metadata, 'missing', expected)
      const separate = await analyze(dir, bundler, metadata, 'private', expected)
      const matched = await analyze(dir, bundler, metadata, 'matched', expected)
      assert.deepEqual(separate.confirmed, attached.confirmed)
      assert.deepEqual(separate.excluded, attached.excluded)
      const source = join(dir, 'node_modules/palette-retired/index.js')
      await rename(source, `${source}.absent`)
      const incomplete = await analyze(dir, bundler, metadata, 'incomplete', expected)
      await rename(`${source}.absent`, source)
      assert.deepEqual(incomplete.confirmed, separate.confirmed)
      const substitutions = await challenge(dir, maps)
      const swapped = await analyze(dir, bundler, metadata, 'swapped', expected)
      assert.deepEqual(await oracle(dir, fixture), expected)
      result.cases.push({
        manager,
        bundler,
        lock: digest(await readFile(lock)),
        chunks: expected.files.length,
        maps: maps.length,
        attached,
        missing,
        private: separate,
        matched,
        incomplete,
        substitutions,
        swapped,
      })
      console.log(
        manager,
        bundler,
        attached.confirmed.length,
        missing.confirmed.length,
        separate.confirmed.length,
        matched.confirmed.length,
        attached.issues.join(','),
      )
    }
  await mkdir(out, { recursive: true })
  await json(join(out, 'alias-matrix.json'), { ...result, finished: new Date().toISOString() })
} finally {
  await rm(temp, { recursive: true, force: true })
}
