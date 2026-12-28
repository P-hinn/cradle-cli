// Compare the published CLI and the local build on identical Yarn installations.
// Only generated modules are bundled. Neither the application nor a PnP hook runs.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { bundle } from './bundlers.mjs'
import { json, read } from './fixture.mjs'
import { lab, out, repo } from './protocol.mjs'
import { digest } from './scoring.mjs'

const run = (entry, args, cwd = repo, env = process.env) =>
  execFileSync(process.execPath, [entry, ...args], {
    cwd,
    env,
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  })
const fingerprint = () => JSON.parse(run(join(lab, 'chunks.mjs'), ['--fingerprint'])).implementation
const started = new Date().toISOString()
const source = fingerprint()
const current = join(repo, 'dist/cli/index.js')
const [yarnFile, oldDist] = process.argv.slice(2)
assert(
  yarnFile && oldDist,
  'Pass Yarn 4.5.0 yarn.js and the installed cradle-cli@1.1.0 dist directory.',
)
const yarnBytes = await readFile(resolve(yarnFile))
const baseline = resolve(oldDist, 'cli/index.js')
const sha = async (file) => digest(await readFile(file))
const yarnSha = digest(yarnBytes)
assert.equal(yarnSha, 'cc00dce5de4f68d11450519a0f69eadf2a1cbe5cc0d8e740bfac817a31d76874')
assert.equal(
  await sha(baseline),
  '3d7edf5c99fb9eb637a1d519334b6895d5f6986395b8727d4962095e299cb9bb',
)
assert.equal(
  await sha(resolve(oldDist, 'sarif-D85jGizN.js')),
  'eb4f37ff0593614b01a03af31bfe2acb2e10c3beb8f1773d61a418fb2b6cba78',
)
const apps = ['alpha', 'beta', 'gamma']
const variants = {
  readable: { maps: true, minify: false },
  minified: { maps: true, minify: true },
  selective: { maps: true, minify: true },
  noMaps: { maps: false, minify: true },
}
const state = 'node_modules/.yarn-state.yml'
const views = []
const projects = []
const packageId = ({ name, version }) => `${name}@${version}`
const childNames = ['library', 'child', 'other', 'sub']
const aliases = ['@local/linked', '@local/linked-child', '@local/copy', '@local/copy-child']
const paths = ['vendor', 'vendor/nested', 'copied', 'copied/nested']
const manifest = async (dir, payload) => json(join(dir, 'package.json'), payload)

async function fixture(dir, mode, alias) {
  await manifest(dir, {
    name: 'demo',
    version: '1.0.0',
    private: true,
    workspaces: ['apps/*'],
    packageManager: 'yarn@4.5.0',
  })
  const rows = []
  for (const [j, app] of apps.entries()) {
    const home = join(dir, 'apps', app)
    await mkdir(home, { recursive: true })
    await manifest(home, {
      name: `@department/${app}`,
      version: '1.0.0',
      dependencies: { library: 'portal:./vendor', other: 'file:./copied' },
    })
    await writeFile(
      join(home, 'main.js'),
      'import {payload as a} from "library"; import {payload as b} from "other"; console.log(a,b)',
    )
    for (const [k, path] of paths.entries()) {
      const name = (alias ? aliases : childNames)[k]
      const version = `${j + 1}.${k}.0`
      const child = k % 2 === 0 ? childNames[k + 1] : undefined
      const folder = join(home, path)
      await mkdir(folder, { recursive: true })
      const token = `YARN_${j}_PKG_${k}_END`
      rows.push({ app, name, version, token, protocol: k < 2 ? 'portal' : 'file' })
      await manifest(folder, {
        name,
        version,
        type: 'module',
        main: 'index.js',
        license: 'MIT',
        ...(child && { dependencies: { [child]: k === 0 ? 'portal:./nested' : 'file:./nested' } }),
      })
      await writeFile(
        join(folder, 'index.js'),
        (child ? `import {payload as dep} from "${child}";` : '') +
          `export const payload=["${token}"${child ? ',dep' : ''}];`,
      )
    }
  }
  // Run only the verified CLI bytes as CommonJS, even when the supplied
  // yarn.js came from a checkout using type=module. This new fixture
  // needs permission to create its first lockfile even in a CI environment.
  const tool = join(dir, 'yarn.cjs')
  await writeFile(tool, yarnBytes, { flag: 'wx' })
  run(tool, ['install', '--mode=skip-build'], dir, {
    ...process.env,
    YARN_ENABLE_IMMUTABLE_INSTALLS: 'false',
    YARN_ENABLE_SCRIPTS: 'false',
    YARN_ENABLE_NETWORK: 'false',
    YARN_ENABLE_TELEMETRY: 'false',
    YARN_IGNORE_PATH: '1',
    YARN_ENABLE_GLOBAL_CACHE: 'false',
    YARN_RC_FILENAME: '.cradle-lab-yarnrc.yml',
    YARN_NODE_LINKER: 'node-modules',
    YARN_NM_HOISTING_LIMITS: mode,
  })
  await rm(tool)
  return rows
}

async function emitted(dir, rows, active, readableVite) {
  const dist = join(dir, 'dist')
  const files = (await readdir(dist, { recursive: true })).filter((f) => f.endsWith('.js')).sort()
  const code = (await Promise.all(files.map((f) => readFile(join(dist, f), 'utf8')))).join('\n')
  // Tokens are specific to one physical package and unique among all releases.
  // Read only emitted JS, never maps, manifests or build metadata.
  const shipped = rows.filter(({ token }) => code.includes(token))
  assert.deepEqual(
    shipped,
    rows.filter((r) => active.includes(r.app)),
  )
  // Keep the raw digest. For a second diagnostic only, remove the random
  // folder and the resulting map name in Vite's generated comments.
  const portable = readableVite
    ? code
        .replace(
          /^\/\/ (?:\.\.\/)+cradle-yarn-[\w-]{6}\/apps\/(alpha|beta|gamma)\/main\.js$/gm,
          '// ../fixture/apps/$1/main.js',
        )
        .replace(
          /^\/\/# sourceMappingURL=main-[\w-]+\.js\.map$/gm,
          '//# sourceMappingURL=main.js.map',
        )
    : code
  if (readableVite)
    assert(
      !portable.includes(basename(dir)),
      'A temporary project path survived in the portable comparison.',
    )
  return {
    scripts: digest(code),
    portable: digest(portable),
    expected: shipped.map(packageId).sort(),
  }
}

function analyze(cli, dir, metadata, workspace) {
  const flags = workspace ? ['--workspace', workspace] : []
  const data = JSON.parse(
    run(
      cli,
      [
        'analyze-build',
        dir,
        ...flags,
        '--format',
        'json',
        '--metadata',
        metadata,
        '--sbom-format',
        'both',
      ],
      dir,
    ),
  )
  const packages = data.components.filter((c) => !c.name.startsWith('@department/'))
  const select = (filter) => packages.filter(filter).map(packageId).sort()
  const inputs = data.inputs
    .filter((i) => i.provider === 'installation')
    .map((i) => [i.path, i.sha256])
    .sort()
  return {
    resolved: select((c) => c.location && c.version),
    confirmed: select((c) => c.delivery === 'confirmed'),
    excluded: select((c) => c.delivery === 'excluded'),
    supportingFiles: inputs.length,
    evidence: digest(JSON.stringify(inputs)),
  }
}

async function withControl(dir, control, test) {
  const file = join(dir, state)
  const bytes = await readFile(file)
  const restore = []
  try {
    if (control === 'missing-state') await rm(file)
    else if (control === 'duplicate-slot') {
      const match = /^"other@file:.+\n {2}locations:\n {4}- (".+")/m.exec(bytes.toString())
      assert(match)
      await writeFile(file, `${bytes}\n"other@npm:9.9.9":\n  locations:\n    - ${match[1]}\n`)
    } else {
      assert.equal(control, 'source-renamed')
      for (const app of apps) {
        for (const slot of [2, 3]) {
          const path = join(dir, 'apps', app, paths[slot], 'package.json')
          restore.push([path, await readFile(path)])
          await json(path, { ...(await read(path)), name: `renamed-${slot}` })
        }
      }
    }
    await test()
  } finally {
    await writeFile(file, bytes)
    for (const [path, content] of restore) await writeFile(path, content)
  }
}

for (const mode of ['none', 'workspaces'])
  for (const alias of [false, true]) {
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'cradle-yarn-')))
    const project = `${mode}-${alias ? 'aliases' : 'literal'}`
    try {
      const rows = await fixture(dir, mode, alias)
      projects.push({
        project,
        mode,
        alias,
        lock: await sha(join(dir, 'yarn.lock')),
        state: await sha(join(dir, state)),
        rows,
      })
      for (const [variant, options] of Object.entries(variants)) {
        const active = variant === 'selective' ? ['beta'] : apps
        await writeFile(
          join(dir, 'main.js'),
          active.map((app) => `import "./apps/${app}/main.js"`).join('\n'),
        )
        for (const bundler of ['esbuild', 'rollup', 'vite', 'webpack']) {
          await rm(join(dir, 'dist'), { recursive: true, force: true })
          const meta = await bundle(bundler, dir, { packages: [], external: [] }, options)
          const measurement = await emitted(
            dir,
            rows,
            active,
            bundler === 'vite' && variant === 'readable',
          )
          const record = async (control, app) => {
            const scope = rows.filter((r) => !app || r.app === app).map(packageId)
            const expected = measurement.expected.filter((item) => scope.includes(item))
            const workspace = app ? `@department/${app}` : undefined
            const before = analyze(baseline, dir, meta, workspace)
            const after = analyze(current, dir, meta, workspace)
            const id = [project, variant, bundler, control, app ?? 'all'].join('/')
            assert.deepEqual(
              after.confirmed.filter((item) => !expected.includes(item)),
              [],
              id,
            )
            assert.deepEqual(
              after.excluded.filter((item) => expected.includes(item)),
              [],
              id,
            )
            if (control === 'original') {
              assert.deepEqual(after.resolved, scope.sort(), id)
              assert.equal(after.supportingFiles, app ? 5 : 13, id)
            } else {
              assert.equal(after.supportingFiles, 0, id)
              const unverified = new Set(rows.filter((r) => r.protocol === 'file').map(packageId))
              assert(!after.confirmed.some((c) => unverified.has(c)), id)
            }
            for (const format of ['cdx', 'spdx']) {
              const verified = JSON.parse(
                run(
                  current,
                  [
                    'verify-artifact',
                    dir,
                    '--format',
                    'json',
                    '--require-binding',
                    '--sbom',
                    `.cradle/build/sbom.${format}.json`,
                  ],
                  dir,
                ),
              )
              assert.deepEqual(verified.failures, [], id)
            }
            views.push({
              id,
              project,
              variant,
              bundler,
              control,
              app: app ?? null,
              scripts: measurement.scripts,
              portable: measurement.portable,
              expected,
              before,
              after,
            })
          }
          await record('original')
          if (variant === 'minified') {
            for (const app of apps) await record('original', app)
            for (const control of ['missing-state', 'duplicate-slot', 'source-renamed']) {
              await withControl(dir, control, () => record(control))
            }
          }
        }
      }
      console.log(project, views.length)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
assert.equal(views.length, 160)
assert.equal(source, fingerprint())
await mkdir(out, { recursive: true })
const result = {
  started,
  finished: new Date().toISOString(),
  node: process.version,
  platform: process.platform,
  arch: process.arch,
  yarn: { version: '4.5.0', sha256: yarnSha },
  implementation: source,
  procedure: await sha(join(lab, 'yarn-locators.mjs')),
  bundlers: await sha(join(lab, 'bundlers.mjs')),
  toolchain: await sha(join(lab, 'package-lock.json')),
  projects,
  views,
}
await json(join(out, 'yarn-locators.json'), result)
