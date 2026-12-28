import { mkdir, rename, symlink, truncate, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  analyzeBuild,
  analyzeBuildWithSources,
  parseBuildAnalysis,
  resolveNpm,
  resolvePnpm,
  resolveYarn,
} from '../../src/index.js'
import { cli, scratch } from '../support/cli.js'
import { fakeOsv } from '../support/osv.js'

// Minimal forms of the same manifest resolved by npm 11, pnpm 10,
// Yarn Classic 1.22 and Yarn Berry 4.5. ms is present at two versions.
const manifest = {
  name: 'alias-tree',
  version: '1.0.0',
  private: true,
  dependencies: {
    logger: 'npm:debug@4.3.7',
    'my-is': 'npm:@sindresorhus/is@7.0.1',
    first: 'npm:ms@1.0.0',
  },
  devDependencies: { 'dep-alias': 'npm:minimist@1.2.0' },
}
const packages = [
  ['first', 'ms', '1.0.0'],
  ['logger', 'debug', '4.3.7'],
  ['my-is', '@sindresorhus/is', '7.0.1'],
  ['dep-alias', 'minimist', '1.2.0'],
  ['ms', 'ms', '2.1.3'],
] as const
const managers = ['npm', 'pnpm', 'yarn-classic', 'yarn-berry'] as const

const first = 'export const value = "first source bytes"'
const second = 'export const value = "second source bytes"'
async function localSources(manager: (typeof managers)[number]) {
  const { projectDir, resolve } = await project(manager)
  await writeFile(join(projectDir, 'node_modules/first/index.js'), first)
  await writeFile(join(projectDir, 'node_modules/ms/index.js'), second)
  const graph = await resolve(false)
  const input = (contents = first, source = '../virtual/node_modules/ms/index.js') => ({
    graph,
    directory: 'dist',
    artifacts: [
      { path: 'app.js', content: '123\n//# sourceMappingURL=app.js.map' },
      {
        path: 'app.js.map',
        content: JSON.stringify({
          version: 3,
          sources: [source],
          sourcesContent: [contents],
          mappings: 'AAAA',
        }),
      },
    ],
  })
  return { projectDir, input }
}

async function project(manager: (typeof managers)[number]) {
  const projectDir = await scratch()
  const write = (file: string, data: unknown) =>
    writeFile(join(projectDir, file), typeof data === 'string' ? data : JSON.stringify(data))
  await write('package.json', manifest)
  const rows = packages.map(([alias, name, version]) => ({
    alias,
    name,
    version,
    dependencies: name === 'debug' ? { ms: '2.1.3' } : {},
    descriptor: alias === name ? version : `npm:${name}@${version}`,
  }))
  if (manager === 'npm') {
    const records = rows.map(({ alias, name, version, dependencies }) => [
      `node_modules/${alias}`,
      { name, version, dependencies, license: 'MIT' },
    ])
    await write('package-lock.json', {
      lockfileVersion: 3,
      packages: { '': manifest, ...Object.fromEntries(records) },
    })
  } else if (manager === 'pnpm') {
    const edges = (dependencies: Record<string, string>) =>
      Object.fromEntries(
        Object.entries(dependencies).map(([name, specifier]) => [
          name,
          { specifier, version: specifier.slice(4) },
        ]),
      )
    await write('pnpm-lock.yaml', {
      lockfileVersion: '9.0',
      importers: {
        '.': {
          dependencies: edges(manifest.dependencies),
          devDependencies: edges(manifest.devDependencies),
        },
      },
      packages: Object.fromEntries(rows.map(({ name, version }) => [`${name}@${version}`, {}])),
      snapshots: Object.fromEntries(
        rows.map(({ name, version, dependencies }) => [`${name}@${version}`, { dependencies }]),
      ),
    })
  } else if (manager === 'yarn-classic') {
    await write(
      'yarn.lock',
      '# yarn lockfile v1\n' +
        rows
          .map(
            ({ alias, descriptor, name, version }) =>
              `"${alias}@${descriptor}":\n  version "${version}"\n${name === 'debug' ? '  dependencies:\n    ms "2.1.3"\n' : ''}`,
          )
          .join('\n'),
    )
  } else {
    const lock = rows.map(({ alias, name, version, descriptor, dependencies }) =>
      [
        `"${alias}@${alias === name ? 'npm:' : ''}${descriptor}":`,
        `  version: ${version}`,
        `  resolution: "${name}@npm:${version}"`,
        ...(dependencies.ms ? ['  dependencies:', '    ms: "npm:2.1.3"'] : []),
      ].join('\n'),
    )
    await write('yarn.lock', ['__metadata:', '  version: 8', ...lock].join('\n'))
  }
  for (const [alias, name, version] of packages) {
    await mkdir(join(projectDir, 'node_modules', alias), { recursive: true })
    await write(`node_modules/${alias}/package.json`, { name, version, license: 'MIT' })
  }
  const resolve = (includeDev: boolean) => {
    const options = { projectDir, includeDev }
    if (manager === 'npm') return resolveNpm(options)
    if (manager === 'pnpm') return resolvePnpm(options)
    return resolveYarn(manager, options)
  }
  return { projectDir, resolve }
}

describe.each(managers)('%s registry aliases', (manager) => {
  it('uses the specific plugin source path for aliased and hoisted copies', async () => {
    const { input } = await localSources(manager)
    const { graph, directory } = input()
    for (const [source, content, version] of [
      ['node_modules/first/index.js', first, '1.0.0'],
      ['node_modules/ms/index.js', second, '2.1.3'],
      ['node_modules/first/index.js', second, undefined],
    ] as const) {
      const report = await analyzeBuildWithSources({
        graph,
        directory,
        artifacts: [{ path: 'vendor.js', content }],
        metadata: [
          {
            path: 'stats.json',
            data: {
              modules: [],
              assets: [{ name: 'vendor.js', info: { sourceFilename: source } }],
            },
          },
        ],
      })
      expect(parseBuildAnalysis(JSON.stringify(report))).toEqual(report)
      const matches = report.components.filter((c) => c.delivery === 'confirmed')
      expect(matches.map((c) => c.version)).toEqual(version ? [version] : [])
      if (version) expect(matches[0]?.name).toBe('ms')
      else expect(report.issues.some((i) => i.code === 'asset-source-mismatch')).toBe(true)
    }
  })

  it('uses the published package and version for licensing, advisories and dependency edges', async () => {
    const { resolve, projectDir } = await project(manager)
    const graph = await resolve(false)
    expect(graph.components.map((c) => c.purl).sort()).toEqual([
      'pkg:npm/%40sindresorhus/is@7.0.1',
      'pkg:npm/debug@4.3.7',
      'pkg:npm/ms@1.0.0',
      'pkg:npm/ms@2.1.3',
    ])
    expect(graph.edges.get('pkg:npm/debug@4.3.7')).toEqual(['pkg:npm/ms@2.1.3'])
    expect(graph.components.every((c) => !c.licenseUnknown)).toBe(true)
    expect(graph.notes.map((n) => n.subject).sort()).toEqual([
      '@sindresorhus/is@7.0.1',
      'debug@4.3.7',
      'ms@1.0.0',
    ])
    expect(graph.notes.every((n) => n.kind === 'aliased-dependency')).toBe(true)
    const all = await resolve(true)
    expect(all.components.find((c) => c.name === 'minimist')).toMatchObject({
      dev: true,
      direct: true,
    })
    expect(all.notes).toHaveLength(4)
    const server = fakeOsv()
    const result = await cli(['check', projectDir, '--fail-on', 'never'], server)
    expect(result.code, result.err).toBe(0)
    const queries = (
      server.batchBodies[0] as { queries: { package: { name: string }; version: string }[] }
    ).queries
    expect(queries.map((q) => `${q.package.name}@${q.version}`).sort()).toEqual([
      '@sindresorhus/is@7.0.1',
      'debug@4.3.7',
      'ms@1.0.0',
      'ms@2.1.3',
    ])
  })

  it('checks hoisted and aliased sources across logical releases without storing their text', async () => {
    const { projectDir, input } = await localSources(manager)
    expect(analyzeBuild(input()).summary.confirmed).toBe(0)
    for (const [body, version, path] of [
      [first, '1.0.0', 'first'],
      [second, '2.1.3', 'ms'],
    ] as const) {
      const report = await analyzeBuildWithSources(input(body))
      expect(report.summary.confirmed).toBe(1)
      const row = report.components.find((c) => c.delivery === 'confirmed')
      expect(row?.version).toBe(version)
      expect(row?.evidence).toContainEqual(
        expect.objectContaining({ matchedSource: `node_modules/${path}/index.js` }),
      )
      const saved = JSON.stringify(report)
      expect(saved).not.toContain('source bytes')
      expect(parseBuildAnalysis(saved)).toEqual(report)
    }
    const wrong = await analyzeBuildWithSources(input(second, '../node_modules/first/index.js'))
    expect(wrong.issues.map((i) => i.code)).toContain('source-version-conflict')
    expect(wrong.summary.confirmed).toBe(0)
    const swapped = await analyzeBuildWithSources(input(first, '../node_modules/ms/index.js'))
    expect(swapped.issues.map((i) => i.code)).toContain('source-version-conflict')
    expect(swapped.summary.confirmed).toBe(0)
    expect(swapped.components.find((c) => c.version === '2.1.3')?.conflicts).toHaveLength(1)
    expect(swapped.components.find((c) => c.version === '1.0.0')?.conflicts).toHaveLength(0)
    await writeFile(join(projectDir, 'node_modules/ms/index.js'), first)
    expect((await analyzeBuildWithSources(input())).summary.confirmed).toBe(0)
    const other = await scratch()
    await rename(join(projectDir, 'node_modules/ms'), join(other, 'ms'))
    await symlink(join(other, 'ms'), join(projectDir, 'node_modules/ms'), 'junction')
    const incomplete = await analyzeBuildWithSources(input())
    expect(incomplete.summary.confirmed).toBe(0)
    expect(incomplete.inputs.some((i) => i.path.startsWith('node_modules/ms/'))).toBe(false)
  })

  it('binds an aliased source to its own release when a different version is also present', async () => {
    const { resolve } = await project(manager)
    const graph = await resolve(false)
    const analysis = analyzeBuild({
      graph,
      directory: 'dist',
      manifests: [{ path: 'package.json', manifest }],
      artifacts: [
        { path: 'app.js', content: '123\n//# sourceMappingURL=app.js.map' },
        {
          path: 'app.js.map',
          content: JSON.stringify({
            version: 3,
            sources: [
              '../node_modules/first/index.js',
              '../node_modules/logger/index.js',
              '../node_modules/my-is/index.js',
            ],
            mappings: 'AAAA,CCAA,CCAA',
          }),
        },
      ],
    })
    expect(analysis.issues).toEqual([])
    expect(
      analysis.components
        .filter((c) => c.delivery === 'confirmed')
        .map((c) => c.name)
        .sort(),
    ).toEqual(['@sindresorhus/is', 'debug', 'ms'])
    expect(
      analysis.components.find((c) => c.name === 'ms' && c.delivery === 'confirmed')?.version,
    ).toBe('1.0.0')
    expect(analysis.components).toHaveLength(4)
  })
})

it('cannot infer a unique version when a competing copy is empty or over the read limit', async () => {
  const { projectDir, input } = await localSources('npm')
  const path = 'node_modules/ms/index.js'
  const limit = 4 * 1024 * 1024
  for (const size of [0, limit + 1, limit]) {
    await truncate(join(projectDir, path), size)
    const report = await analyzeBuildWithSources(input())
    const selected = report.components.filter((c) => c.delivery === 'confirmed')
    expect(selected.map((c) => c.version)).toEqual(size === limit ? ['1.0.0'] : [])
    expect(report.inputs.some((i) => i.path === path)).toBe(size === limit)
    expect(report.summary.excluded).toBe(0)
    expect(parseBuildAnalysis(JSON.stringify(report))).toEqual(report)
  }
})

it('checks physical pnpm store copies without reading through install symlinks', async () => {
  const { projectDir, input } = await localSources('pnpm')
  for (const [name, version] of [
    ['first', '1.0.0'],
    ['ms', '2.1.3'],
  ] as const) {
    const slot = join(projectDir, `node_modules/.pnpm/ms@${version}/node_modules`)
    const file = join(projectDir, 'node_modules', name)
    await mkdir(slot, { recursive: true })
    await rename(file, join(slot, 'ms'))
    await symlink(join(slot, 'ms'), file, 'junction')
  }
  const report = await analyzeBuildWithSources(input())
  expect(report.summary.confirmed).toBe(1)
  const sources = report.inputs.filter((i) => i.provider === 'installation')
  expect(sources).toHaveLength(4)
  expect(sources.every((i) => i.path.startsWith('node_modules/.pnpm/'))).toBe(true)
  expect(parseBuildAnalysis(JSON.stringify(report))).toEqual(report)
})

it('keeps an ambiguous mapping unresolved when the checkout has disappeared', async () => {
  const { input, projectDir } = await localSources('npm')
  const moved = join(await scratch(), 'archive')
  await rename(projectDir, moved)
  const report = await analyzeBuildWithSources(input())
  expect(report.summary.confirmed).toBe(0)
  expect(report.inputs.some((i) => i.provider === 'installation')).toBe(false)
  expect(report.issues.some((i) => i.code === 'installation-unavailable')).toBe(true)
  expect(parseBuildAnalysis(JSON.stringify(report))).toEqual(report)
})
