/**
 * Repeatable engineering workloads. Each sample has a fresh Node process.
 * The API timer excludes input generation. The CLI timer includes loading the
 * built CLI, filesystem access and output. RSS is the whole process high-water
 * mark in both cases. No timing thresholds or network access.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from 'node:fs'
import { cpus, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(import.meta.url)
const digest = (data) => createHash('sha256').update(data).digest('hex')
const runs = 5
const sizes = {
  maps: 1500,
  segments: 350000,
  modules: 16384,
  graph: 3000,
  vex: 1600,
  production: 6000,
}
const files = { tiny: 2000, large: 6 }
const spdxPackages = 4000
const copies = { 'spdx-unique': 1, 'spdx-four': 4, 'spdx-identical': spdxPackages }
const workspaceCount = 512
const managers = ['npm', 'pnpm', 'yarn-classic', 'yarn-berry']
const workspaceRuns = managers.flatMap((name) =>
  ['resolve', 'analyze-build'].map((step) => [`${name}/${step}`, workspaceCount]),
)
const fileSize = 32 * 1024 * 1024
const commands = ['analyze-build', 'verify-artifact']

function chain(buildGraph, count, group = 1) {
  const packages = new Map()
  const packageName = (index) => `pkg${Math.floor(index / group)}`
  for (let i = 0; i < count; i++) {
    const key = `pkg${i}`
    const next = `pkg${i + 1}`
    const name = packageName(i)
    packages.set(key, {
      name,
      version: '1.0.0',
      key,
      location:
        group === 1 ? `node_modules/${name}` : `node_modules/owner${i}/node_modules/${name}`,
      dependencies: new Map(i + 1 < count ? [[packageName(i + 1), next]] : []),
    })
  }
  return buildGraph({
    projectDir: '/bench',
    packageManager: 'npm',
    includeDev: true,
    manifest: { name: 'demo', version: '1.0.0' },
    packages,
    rootProd: new Map([['pkg0', 'pkg0']]),
    rootDev: new Map(),
  })
}

async function measure(run, check) {
  const start = performance.now()
  const value = await run()
  const ms = performance.now() - start
  const maxRssKiB = process.resourceUsage().maxRSS
  check(value)
  console.log(JSON.stringify({ ms, maxRssKiB, sha256: digest(JSON.stringify(value)) }))
}

async function apiSample(name, projectDir) {
  const {
    buildGraph,
    buildSpdx,
    analyzeBuild,
    resolveFindings,
    applyVex,
    resolveYarn,
    resolveNpm,
    resolvePnpm,
  } = await import('../dist/index.js')
  if (name.endsWith('/resolve')) {
    const [manager] = name.split('/')
    assert.ok(managers.includes(manager))
    const options = { projectDir, includeDev: true }
    return measure(
      async () => {
        const graph = await (manager === 'npm'
          ? resolveNpm(options)
          : manager === 'pnpm'
            ? resolvePnpm(options)
            : resolveYarn(manager, options))
        const { pnpmContexts, ...tree } = graph
        return {
          ...tree,
          projectDir: '.',
          edges: [...graph.edges],
          ...(pnpmContexts ? { pnpmContexts: [...pnpmContexts] } : {}),
        }
      },
      (tree) => {
        assert.equal(tree.workspaces.length, workspaceCount)
        assert.equal(tree.components.length, workspaceCount + 1)
        assert.equal(tree.notes.length, 0)
      },
    )
  }
  if (Object.hasOwn(copies, name)) {
    const graph = chain(buildGraph, spdxPackages, copies[name])
    const options = {
      timestamp: '2026-01-01T00:00:00Z',
      serialNumber: 'urn:uuid:11111111-2222-4333-8444-555555555555',
    }
    return measure(
      () => buildSpdx(graph, options),
      (doc) => {
        const ids = new Set(doc.packages.map((pkg) => pkg.SPDXID))
        assert.equal(ids.size, spdxPackages + 1)
        assert.equal(doc.relationships.length, ids.size)
        assert.equal(
          new Set(doc.packages.map((pkg) => pkg.name)).size,
          spdxPackages / copies[name] + 1,
        )
        for (const edge of doc.relationships) {
          assert.ok(ids.has(edge.relatedSpdxElement))
          assert.ok(edge.spdxElementId === doc.SPDXID || ids.has(edge.spdxElementId))
        }
      },
    )
  }
  const n = sizes[name]
  if (name === 'maps' || name === 'segments' || name === 'modules') {
    const artifacts =
      name === 'maps'
        ? Array.from({ length: n }, (_, i) => ({ path: `file-${i}.js`, content: 'var x=0;' }))
        : [{ path: 'app.js', content: 'x'.repeat(n) }]
    // Distinct module names in a reproducibly shuffled order stress the
    // canonical ordering of evidence for a single large package.
    const sources =
      name === 'modules'
        ? Array.from({ length: n }, (_, i) => `../node_modules/pkg0/lib/${(i * 7919) % n}.js`)
        : ['../node_modules/pkg0/lib.js']
    const maps = artifacts.map(({ path }, i) => ({
      path: `maps/${i}.map`,
      content: JSON.stringify({
        version: 3,
        file: path,
        sources,
        mappings:
          name === 'maps'
            ? 'AAAA'
            : `AAAA${(name === 'modules' ? ',CCAA' : ',CAAC').repeat(n - 1)}`,
      }),
    }))
    const input = { graph: chain(buildGraph, 1), directory: 'dist', artifacts, maps }
    await measure(
      () => analyzeBuild(input),
      (r) => {
        assert.equal(r.summary.confirmed, 1)
        if (name === 'modules')
          assert.equal(
            new Set(
              r.components[0].evidence.filter((e) => e.signal === 'mapped').map((e) => e.module),
            ).size,
            n,
          )
        assert.equal(
          r.components[0].evidence.reduce((sum, e) => sum + (e.positions ?? 0), 0),
          n,
        )
      },
    )
  } else if (name === 'graph') {
    const graph = chain(buildGraph, n)
    const advisories = new Map([[`pkg${n - 1}@1.0.0`, [{ id: 'test' }]]])
    await measure(
      () => resolveFindings(graph, advisories),
      (r) => {
        assert.equal(r.length, 1)
        assert.equal(r[0].path.length, n + 1)
        assert.equal(r[0].path.at(-1), `pkg${n - 1}`)
      },
    )
  } else if (name === 'production') {
    // Yarn Classic has no development marker in the lockfile. Only the
    // reachable production manifest can contribute a licence here.
    const projectDir = mkdtempSync(join(tmpdir(), 'cradle-bench-yarn-'))
    try {
      const tools = Array.from({ length: n }, (_, i) => `tool-${i}`)
      const root = {
        name: 'repo',
        version: '1.0.0',
        dependencies: { lib: '1' },
        devDependencies: Object.fromEntries(tools.map((name) => [name, '1'])),
      }
      writeFileSync(join(projectDir, 'package.json'), JSON.stringify(root))
      writeFileSync(
        join(projectDir, 'yarn.lock'),
        [
          '# yarn lockfile v1',
          ...['lib', ...tools].map((name) => `${name}@1:\n  version "1.0.0"`),
        ].join('\n\n'),
      )
      const lib = join(projectDir, 'node_modules/lib')
      mkdirSync(lib, { recursive: true })
      writeFileSync(
        join(lib, 'package.json'),
        JSON.stringify({ name: 'lib', version: '1.0.0', license: 'MIT' }),
      )
      await measure(
        async () => {
          const graph = await resolveYarn('yarn-classic', { projectDir, includeDev: false })
          return { ...graph, projectDir: '.', edges: [...graph.edges] }
        },
        (result) => {
          assert.equal(result.components.length, 1)
          assert.equal(result.components[0].purl, 'pkg:npm/lib@1.0.0')
          assert.equal(result.components[0].licenses[0].id, 'MIT')
          assert.equal(result.notes.length, 0)
        },
      )
    } finally {
      rmSync(projectDir, { recursive: true, force: true })
    }
  } else {
    assert.equal(name, 'vex')
    const findings = Array.from({ length: n }, (_, i) => ({
      id: `id-${i}`,
      aliases: [`alt-${i}`],
      component: { purl: `pkg:npm/pkg${i}@1.0.0` },
    }))
    const document = {
      statements: findings
        .map((f) => ({
          vulnerability: { name: f.aliases[0] },
          status: 'fixed',
          products: [{ '@id': f.component.purl }],
        }))
        .reverse(),
    }
    const now = new Date('2026-01-01')
    await measure(
      () => applyVex(findings, document, now),
      (r) => {
        assert.equal(r.suppressed.length, n)
        assert.equal(r.unmatched.length, 0)
      },
    )
  }
}

function prepareWorkspaces(dir, manager) {
  const put = (path, data) =>
    writeFileSync(join(dir, path), typeof data === 'string' ? data : JSON.stringify(data))
  const root = { name: 'repo', version: '1.0.0', private: true, workspaces: ['packages/*'] }
  mkdirSync(join(dir, 'dist'), { recursive: true })
  put('package.json', root)
  put('dist/app.js', 'export const id=1;')
  const packages = { '': root, 'node_modules/lib': { version: '2.0.0' } }
  const importers = { '.': {} }
  let berry =
    '__metadata:\n  version: 8\n\n"lib@npm:2.0.0":\n  version: 2.0.0\n  resolution: "lib@npm:2.0.0"\n'
  for (let i = 0; i < workspaceCount; i++) {
    const name = `member-${String(i).padStart(6, '0')}`
    const path = `packages/${name}`
    const field = ['dependencies', 'optionalDependencies', 'devDependencies'][i % 3]
    const manifest = { name, version: '1.0.0', license: 'MIT', [field]: { lib: '2.0.0' } }
    mkdirSync(join(dir, path), { recursive: true })
    put(`${path}/package.json`, manifest)
    packages[path] = manifest
    packages[`node_modules/${name}`] = { link: true, resolved: path }
    importers[path] = { [field]: { lib: { specifier: '2.0.0', version: '2.0.0' } } }
    berry += `\n"${name}@workspace:${path}":\n  version: 0.0.0-use.local\n  resolution: "${name}@workspace:${path}"\n`
  }
  if (manager === 'npm') put('package-lock.json', { lockfileVersion: 3, packages })
  else if (manager === 'pnpm') {
    const entries = { 'lib@2.0.0': {} }
    put('pnpm-lock.yaml', {
      lockfileVersion: '9.0',
      importers,
      packages: entries,
      snapshots: entries,
    })
  } else
    put(
      'yarn.lock',
      manager === 'yarn-berry' ? berry : '# yarn lockfile v1\n\nlib@2.0.0:\n  version "2.0.0"\n',
    )
}

function prepare(dir, name) {
  const root = { name: 'payload', version: '1.0.0' }
  const dist = join(dir, 'dist')
  mkdirSync(dist, { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify(root))
  writeFileSync(
    join(dir, 'package-lock.json'),
    JSON.stringify({ lockfileVersion: 3, packages: { '': root } }),
  )
  for (let i = 0; i < files[name]; i++) {
    if (name === 'tiny') writeFileSync(join(dist, `${i}.js`), `export const a=${i}`)
    else {
      const file = join(dist, `data${i}.bin`)
      writeFileSync(file, '')
      truncateSync(file, fileSize)
    }
  }
}

async function cliSample(command, dir) {
  assert(commands.includes(command))
  const cli = new URL('../dist/cli/index.js', import.meta.url)
  process.argv = [process.execPath, fileURLToPath(cli), command, dir, '--format', 'json']
  const start = performance.now()
  await import(cli.href)
  const ms = performance.now() - start
  process.stderr.write(`\n${JSON.stringify({ ms, maxRssKiB: process.resourceUsage().maxRSS })}\n`)
}

function medians(samples) {
  const median = (key) => samples.map((s) => s[key]).sort((a, b) => a - b)[Math.floor(runs / 2)]
  return { msMedian: median('ms'), rssMiBMedian: median('maxRssKiB') / 1024 }
}

function benchmark(id, size, dir, command) {
  const samples = []
  const args = command ? ['cli', command, dir] : ['api', id, ...(dir ? [dir] : [])]
  for (let run = 0; run < runs; run++) {
    const result = spawnSync(process.execPath, [script, ...args], {
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    })
    assert.equal(result.status, 0, result.error?.message ?? result.stderr)
    const value = JSON.parse(result.stdout)
    if (command) {
      if (managers.includes(id.split('/')[0])) {
        assert.equal(value.artifacts.length, 1)
        assert.equal(value.components.length, size + 1)
        assert.equal(value.inputs.filter((item) => item.provider === 'manifest').length, size + 1)
      } else if (command === 'analyze-build') assert.equal(value.artifacts.length, size)
      else {
        assert.equal(value.status, 'match')
        assert.equal(value.actualFiles, size)
      }
      // Older Node versions can report the experimental glob warning on stderr.
      const timing = JSON.parse(result.stderr.trim().split('\n').at(-1))
      samples.push({ ...timing, sha256: digest(JSON.stringify(value)) })
    } else samples.push(value)
  }
  assert.equal(new Set(samples.map((s) => s.sha256)).size, 1, `Unstable output for ${id}`)
  return {
    id,
    size,
    ...medians(samples),
    sha256: samples[0].sha256,
    samples: samples.map(({ ms, maxRssKiB }) => ({ ms, maxRssKiB })),
  }
}

// Compare correctness and measurement conditions before reporting speed.
// The timings themselves are descriptive and have no pass/fail threshold.
function compare(paths) {
  assert.equal(paths.length, 2, 'Pass the baseline and candidate JSON files.')
  const [before, after] = paths.map((path) => JSON.parse(readFileSync(path, 'utf8')))
  for (const key of ['script', 'node', 'arch', 'platform', 'cpu', 'runs', 'largeFileBytes'])
    assert.equal(before[key], after[key], key)
  for (const key of ['node', 'arch', 'platform', 'cpu'])
    assert.ok(typeof before[key] === 'string' && before[key].trim(), key)
  assert.match(before.script, /^[0-9a-f]{64}$/)
  assert.equal(before.largeFileBytes, fileSize)
  assert.equal(before.runs, runs)
  assert.equal(before.suite, after.suite)
  assert.ok([undefined, 'spdx', 'workspaces'].includes(before.suite))
  const expected =
    before.suite === 'workspaces'
      ? workspaceRuns
      : before.suite === 'spdx'
        ? Object.keys(copies).map((id) => [id, spdxPackages])
        : [
            ...Object.entries(sizes),
            ...Object.entries(files).flatMap(([label, size]) =>
              commands.map((cmd) => [`${label}/${cmd}`, size]),
            ),
          ]
  assert.deepEqual(
    before.results.map(({ id, size }) => [id, size]),
    expected,
  )
  assert.equal(before.results.length, after.results.length)
  const rows = before.results.map((a, i) => {
    const b = after.results[i]
    assert.match(a.sha256, /^[0-9a-f]{64}$/)
    for (const key of ['id', 'size', 'sha256']) assert.equal(a[key], b[key], `${a.id} ${key}`)
    for (const row of [a, b]) {
      assert.equal(row.samples.length, runs)
      for (const { ms, maxRssKiB } of row.samples) {
        assert.ok(Number.isFinite(ms) && ms >= 0)
        assert.ok(Number.isSafeInteger(maxRssKiB) && maxRssKiB > 0)
      }
      const { msMedian, rssMiBMedian } = medians(row.samples)
      assert.equal(row.msMedian, msMedian)
      assert.equal(row.rssMiBMedian, rssMiBMedian)
    }
    return {
      workload: a.id,
      'before ms': a.msMedian.toFixed(2),
      'after ms': b.msMedian.toFixed(2),
      'before MiB': a.rssMiBMedian.toFixed(2),
      'after MiB': b.rssMiBMedian.toFixed(2),
    }
  })
  console.table(rows)
}

async function main() {
  const [mode, name, dir] = process.argv.slice(2)
  if (mode === 'api') return apiSample(name, dir)
  if (mode === 'cli') return cliSample(name, dir)
  if (mode === '--compare') return compare(process.argv.slice(3))
  if (![undefined, '--spdx', '--workspaces'].includes(mode))
    throw new Error(
      'Usage: node scripts/benchmark.mjs [--spdx | --workspaces | --compare before.json after.json]',
    )
  const started = new Date().toISOString()
  const root = mkdtempSync(join(tmpdir(), 'cradle-bench-'))
  try {
    const suite = mode?.slice(2)
    const results = []
    if (suite === 'spdx') {
      for (const id of Object.keys(copies)) results.push(benchmark(id, spdxPackages))
    } else if (suite === 'workspaces') {
      for (const manager of managers) {
        const project = join(root, manager)
        prepareWorkspaces(project, manager)
        results.push(benchmark(`${manager}/resolve`, workspaceCount, project))
        results.push(
          benchmark(`${manager}/analyze-build`, workspaceCount, project, 'analyze-build'),
        )
      }
    } else {
      for (const [id, n] of Object.entries(sizes)) results.push(benchmark(id, n))
      for (const [label, size] of Object.entries(files)) {
        const project = join(root, label)
        prepare(project, label)
        for (const cmd of commands) results.push(benchmark(`${label}/${cmd}`, size, project, cmd))
      }
    }
    const dist = fileURLToPath(new URL('../dist/', import.meta.url))
    const bundles = readdirSync(dist, { recursive: true })
      .filter((name) => name.endsWith('.js'))
      .sort()
      .map((name) => [name.replaceAll('\\', '/'), digest(readFileSync(join(dist, name)))])
    console.log(
      JSON.stringify(
        {
          started,
          suite,
          finished: new Date().toISOString(),
          node: process.version,
          platform: process.platform,
          arch: process.arch,
          cpu: cpus()[0]?.model,
          script: digest(readFileSync(script)),
          bundles: Object.fromEntries(bundles),
          runs,
          largeFileBytes: fileSize,
          results,
        },
        null,
        2,
      ),
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

await main()
