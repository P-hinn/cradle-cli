import { mkdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  analyzeBuild,
  buildBom,
  buildSpdx,
  readSbom,
  resolvePnpm,
  sbomQuality,
  sliceWorkspace,
} from '../../src/index.js'
import { cli, scratch } from '../support/cli.js'
import { validateBom, validateSpdx } from '../support/schema.js'

async function write(dir: string, path: string, value: unknown) {
  await writeFile(join(dir, path), JSON.stringify(value))
}

const lock = (importers: object, packages: object = {}) => ({
  lockfileVersion: '9.0',
  importers,
  packages,
  snapshots: packages,
})

// Based on a pnpm 10.18.0 lockfile. A registry copy of ms and a workspace
// have the exact same name and version but distinct identities and children.
async function collision() {
  const projectDir = await scratch()
  const root = {
    name: 'repo',
    dependencies: { ms: '2.1.3', x: 'npm:ms@1.0.0', 'from-local': 'file:./local/localdep' },
  }
  const api = {
    name: 'api',
    version: '1.0.0',
    dependencies: {
      ms: 'workspace:*',
      'different-name': 'npm:ms@2.1.3',
      'local-package': 'file:../../local/localdep',
    },
  }
  const ms = { name: 'ms', version: '2.1.3', dependencies: { 'is-number': '7.0.0' } }
  const manifests = [
    { path: 'package.json', manifest: root },
    { path: 'apps/api/package.json', manifest: api },
    { path: 'packages/ms/package.json', manifest: ms },
  ]
  for (const path of ['apps/api', 'packages/ms', 'local/localdep'])
    await mkdir(join(projectDir, path), { recursive: true })
  for (const item of manifests) await write(projectDir, item.path, item.manifest)
  await write(projectDir, 'local/localdep/package.json', {
    name: 'real-local',
    version: '1.2.3',
    license: 'ISC',
  })
  const importer = (m: { dependencies: Record<string, string> }) => ({
    dependencies: Object.fromEntries(
      Object.entries(m.dependencies).map(([name, specifier]) => [
        name,
        {
          specifier,
          version: specifier.startsWith('file:')
            ? 'real-local@file:local/localdep'
            : specifier.startsWith('workspace:')
              ? 'link:../../packages/ms'
              : specifier.replace(/^npm:/, ''),
        },
      ]),
    ),
  })
  const data = lock(
    { '.': importer(root), 'apps/api': importer(api), 'packages/ms': importer(ms) },
    {
      'ms@2.1.3': {},
      'ms@1.0.0': {},
      'is-number@7.0.0': {},
      'real-local@file:local/localdep': {
        resolution: { type: 'directory', directory: 'local/localdep' },
      },
    },
  )
  await write(projectDir, 'pnpm-lock.yaml', data)
  const graph = await resolvePnpm({ projectDir, includeDev: false })
  const analyze = (sources: string[]) =>
    analyzeBuild({
      graph,
      directory: 'dist',
      manifests,
      artifacts: [
        { path: 'app.js', content: '12345\n//# sourceMappingURL=app.js.map' },
        {
          path: 'app.js.map',
          content: JSON.stringify({
            version: 3,
            sources,
            mappings: sources.map((_, i) => (i ? 'CCAA' : 'AAAA')).join(','),
          }),
        },
      ],
    })
  return { projectDir, graph, analyze }
}

describe('pnpm importer identities', () => {
  it('keeps a registry path unresolved when only a matching local workspace exists', async () => {
    const projectDir = await scratch()
    await mkdir(join(projectDir, 'local'))
    await write(projectDir, 'package.json', { name: 'repo' })
    await write(projectDir, 'local/package.json', { name: 'lib', version: '1.0.0' })
    await write(projectDir, 'pnpm-lock.yaml', lock({ '.': {}, local: {} }))
    const graph = await resolvePnpm({ projectDir, includeDev: false })
    const map = {
      version: 3,
      file: 'app.js',
      sources: ['../node_modules/.pnpm/lib@1.0.0/node_modules/lib/index.js'],
      mappings: 'AAAA',
      names: [],
    }
    const report = analyzeBuild({
      graph,
      lockfile: 'pnpm-lock.yaml',
      directory: 'dist',
      artifacts: [
        { path: 'app.js', content: 'app()' },
        { path: 'app.js.map', content: JSON.stringify(map) },
      ],
    })
    expect(report.issues.map((i) => i.code)).toContain('unmatched-installation')
    expect(report.components).toMatchObject([
      { name: 'lib', state: 'UNKNOWN', delivery: 'unknown' },
    ])
  })

  it('reports absent importers and rejects duplicate member names', async () => {
    const projectDir = await scratch()
    await write(projectDir, 'package.json', { name: 'repo' })
    await write(projectDir, 'pnpm-lock.yaml', lock({ '.': {}, 'packages/a': {} }))
    const graph = await resolvePnpm({ projectDir, includeDev: false })
    expect(graph.notes).toMatchObject([{ kind: 'unresolved-dependency', subject: 'packages/a' }])
    await mkdir(join(projectDir, 'packages/a'), { recursive: true })
    await write(projectDir, 'packages/a/package.json', { name: 'repo', version: '1.0.0' })
    await expect(resolvePnpm({ projectDir, includeDev: false })).rejects.toThrow(
      "Duplicate workspace name 'repo'",
    )
  })

  it('keeps an installed optional root dependency while ignoring an absent platform package', async () => {
    const projectDir = await scratch()
    await write(projectDir, 'package.json', {
      name: 'repo',
      optionalDependencies: { lib: '1', unavailable: '1' },
    })
    const entry = { specifier: '1', version: '1.0.0' }
    await write(
      projectDir,
      'pnpm-lock.yaml',
      lock(
        {
          '.': { optionalDependencies: { lib: entry, unavailable: entry } },
        },
        { 'lib@1.0.0': {} },
      ),
    )
    const graph = await resolvePnpm({ projectDir, includeDev: false })
    expect(graph.components).toMatchObject([
      { name: 'lib', kinds: ['optional'], direct: true, dev: false },
    ])
    expect(graph.notes).toEqual([])
  })

  it('keeps workspace links separate from a registry installation with the same purl', async () => {
    const { graph, analyze } = await collision()
    const copies = graph.components.filter((c) => c.purl === 'pkg:npm/ms@2.1.3')
    expect(copies).toHaveLength(2)
    const published = copies.find((c) => !c.workspace)
    const local = copies.find((c) => c.workspace)
    expect(graph.edges.get(published?.bomRef ?? '')).toEqual([])
    expect(graph.edges.get(local?.bomRef ?? '')).toEqual(['pkg:npm/is-number@7.0.0'])
    expect(graph.edges.get(graph.root.bomRef)).toEqual(
      expect.arrayContaining(copies.map((c) => c.bomRef)),
    )
    expect(sliceWorkspace(graph, 'api').components.filter((c) => c.name === 'ms')).toHaveLength(2)
    for (const [path, location] of [
      ['../node_modules/.pnpm/ms@2.1.3/node_modules/ms/index.js', 'ms@2.1.3'],
      ['../packages/ms/index.js', 'packages/ms'],
      ['../node_modules/x/index.js', 'ms@1.0.0'],
      ['../local/localdep/index.js', 'local/localdep'],
      ['../apps/api/node_modules/local-package/index.js', 'local/localdep'],
    ] as const) {
      const report = analyze([path])
      expect(report.issues, path).toEqual([])
      expect(
        report.components.filter((c) => c.delivery === 'confirmed').map((c) => c.location),
        path,
      ).toEqual([location])
      expect(
        report.components.map((c) => c.version),
        path,
      ).not.toContain(null)
      expect(
        report.components
          .find((c) => c.location === 'packages/ms')
          ?.evidence.filter((e) => e.signal === 'declared')
          .map((e) => e.origin),
      ).toEqual(['apps/api/package.json'])
      expect(
        report.components
          .find((c) => c.location === 'ms@2.1.3')
          ?.evidence.filter((e) => e.signal === 'declared')
          .map((e) => e.origin)
          .sort(),
      ).toEqual(['apps/api/package.json', 'package.json'])
    }
  })
  it.each([false, true])(
    'preserves both copies through SBOM export and import with confirmedOnly=%s',
    async (confirmedOnly) => {
      const { graph, projectDir, analyze } = await collision()
      const analysis = analyze([
        '../node_modules/.pnpm/ms@2.1.3/node_modules/ms/index.js',
        '../packages/ms/index.js',
        '../node_modules/.pnpm/is-number@7.0.0/node_modules/is-number/index.js',
      ])
      const options = {
        timestamp: '2026-12-27T00:00:00Z',
        serialNumber: 'urn:uuid:11111111-2222-4333-8444-555555555555',
        build: { analysis, confirmedOnly },
      }
      const spdx = buildSpdx(graph, options)
      expect(validateSpdx(spdx).errors).toEqual([])
      const docs: unknown[] = [spdx]
      for (const specVersion of ['1.6', '1.7'] as const) {
        const doc = buildBom(graph, { ...options, specVersion })
        expect(validateBom(doc, specVersion).errors).toEqual([])
        docs.push(doc)
      }
      for (const doc of docs) {
        const raw = JSON.stringify(doc)
        const imported = readSbom(raw, { projectDir, path: 'result' })
        expect(imported.components).toHaveLength(confirmedOnly ? 3 : 6)
        const copies = imported.components.filter((c) => c.purl === 'pkg:npm/ms@2.1.3')
        expect(copies.map((c) => imported.edges.get(c.bomRef)?.length).sort()).toEqual([0, 1])
        expect(sbomQuality(raw, analysis).comparison).toMatchObject({
          binding: 'match',
          projectMatches: true,
          inventoryMatches: true,
        })
      }
    },
  )

  it('removes root-only alias names when selecting a workspace', async () => {
    const { graph } = await collision()
    const api = sliceWorkspace(graph, 'api')
    expect(
      api.notes.find((n) => n.subject === 'real-local@1.2.3' && n.kind === 'aliased-dependency')
        ?.message,
    ).toContain('local-package')
    expect(
      api.notes.find((n) => n.subject === 'real-local@1.2.3' && n.kind === 'aliased-dependency')
        ?.message,
    ).not.toContain('from-local')
  })
  it('compares required manifest edges to importer records including a missing root importer', async () => {
    const projectDir = await scratch()
    await write(projectDir, 'package.json', {
      name: 'root',
      dependencies: { lost: '1' },
      optionalDependencies: { platform: '1' },
      devDependencies: { tool: '1' },
    })
    await mkdir(join(projectDir, 'app'))
    await write(projectDir, 'app/package.json', {
      name: 'app',
      version: '1.0.0',
      dependencies: { missing: '1' },
    })
    await write(projectDir, 'pnpm-lock.yaml', lock({ app: {} }))
    const graph = await resolvePnpm({ projectDir, includeDev: false })
    expect(graph.notes.map((n) => n.subject)).toEqual(['lost', 'missing'])
    const all = await resolvePnpm({ projectDir, includeDev: true })
    expect(all.notes.map((n) => n.subject)).toEqual(['lost', 'missing', 'tool'])
    expect(sliceWorkspace(all, 'app').notes.map((n) => n.subject)).toEqual(['missing'])
    expect((await cli(['check', projectDir, '--require-complete', '--offline'])).code).toBe(2)
  })
  it('never obtains local package identities through paths outside the checkout', async () => {
    const base = await scratch()
    const projectDir = join(base, 'project')
    const external = join(base, 'external')
    await mkdir(projectDir)
    await mkdir(external)
    await symlink(external, join(projectDir, 'other'), 'junction')
    await write(external, 'package.json', { name: 'local', version: '4.5.6', license: 'MIT' })
    for (const directory of ['../external', 'other']) {
      const version = `file:${directory}`
      await write(projectDir, 'package.json', { name: 'root', dependencies: { local: version } })
      await write(
        projectDir,
        'pnpm-lock.yaml',
        lock(
          { '.': { dependencies: { local: { specifier: version, version } } } },
          { [`local@${version}`]: { resolution: { type: 'directory', directory } } },
        ),
      )
      const graph = await resolvePnpm({ projectDir, includeDev: false })
      expect(graph.components).toEqual([])
      expect(graph.notes.length).toBeGreaterThan(0)
    }
  })
})
