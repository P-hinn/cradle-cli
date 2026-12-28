import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  analyzeBuild,
  analyzeBuildWithSources,
  buildBom,
  buildSpdx,
  type DependencyGraph,
  diffSboms,
  evaluateLicenses,
  parseBuildAnalysis,
  readSbom,
  resolvePnpm,
  sliceWorkspace,
} from '../../src/index.js'
import { cli, scratch } from '../support/cli.js'
import { validateBom, validateSarif, validateSpdx } from '../support/schema.js'

const releases = ['18.2.0', '18.3.1']
const dom = 'react-dom@18.2.0'
const render = 'pkg:npm/react-dom@18.2.0'
const write = (dir: string, file: string, value: unknown) =>
  writeFile(join(dir, file), JSON.stringify(value))

// pnpm 10.18.0 installs the same react-dom release twice against two peer
// versions. The SBOM lists one release. Each workspace follows just its copy.
async function repo({
  reverse = false,
  dev = false,
  nested = false,
  single = false,
  optional = false,
} = {}) {
  const projectDir = await scratch()
  await write(projectDir, 'package.json', { name: 'repo', private: true })
  const importers: Record<string, object> = { '.': {} }
  const packages: Record<string, object> = { [dom]: { peerDependencies: { react: '^18.2.0' } } }
  const snapshots: Record<string, object> = {}
  for (const [i, version] of releases.entries()) {
    if (single && i > 0) break
    const name = i ? 'b' : 'a'
    const path = `apps/${name}`
    await mkdir(join(projectDir, path), { recursive: true })
    const group =
      i && dev
        ? 'devDependencies'
        : i && optional && !nested
          ? 'optionalDependencies'
          : 'dependencies'
    const spec = nested ? 'adapter' : 'react-dom'
    const specVersion = nested ? '1.0.0' : '18.2.0'
    const suffix = `(react@${version})`
    await write(projectDir, `${path}/package.json`, {
      name,
      version: '1.0.0',
      [group]: { react: version, [spec]: specVersion },
    })
    importers[path] = {
      [group]: {
        react: { specifier: version, version },
        [spec]: { specifier: specVersion, version: specVersion + suffix },
      },
    }
    packages[`react@${version}`] = {}
    snapshots[`react@${version}`] = {}
    snapshots[dom + suffix] = { dependencies: { react: version } }
    if (nested) {
      packages['adapter@1.0.0'] = {}
      snapshots[`adapter@1.0.0${suffix}`] = {
        [i && optional ? 'optionalDependencies' : 'dependencies']: {
          'react-dom': `18.2.0${suffix}`,
        },
      }
    }
  }
  await write(projectDir, 'pnpm-lock.yaml', {
    lockfileVersion: '9.0',
    importers,
    packages,
    snapshots: reverse ? Object.fromEntries(Object.entries(snapshots).reverse()) : snapshots,
  })
  return projectDir
}
const peerVersions = (g: DependencyGraph) =>
  g.components
    .filter((c) => c.name === 'react')
    .map((c) => c.version)
    .sort()
const read = (projectDir: string, includeDev = false) => resolvePnpm({ projectDir, includeDev })
const options = {
  timestamp: '2026-01-01T00:00:00Z',
  serialNumber: 'urn:uuid:11111111-2222-4333-8444-555555555555',
  specVersion: '1.6' as const,
}

async function installPeers(projectDir: string, licenses: (string | undefined)[]) {
  for (const [i, version] of releases.entries()) {
    const license = licenses[i]
    if (!license) continue
    const path = `node_modules/.pnpm/react-dom@18.2.0_react@${version}/node_modules/react-dom`
    await mkdir(join(projectDir, path), { recursive: true })
    await write(projectDir, `${path}/package.json`, {
      name: 'react-dom',
      version: '18.2.0',
      license,
    })
  }
}

describe('pnpm peer contexts', () => {
  it.each([false, true])(
    'scopes optional edges to the active peer snapshot (nested %s)',
    async (nested) => {
      for (const reverse of [false, true]) {
        const graph = await read(await repo({ reverse, optional: true, nested }))
        const a = sliceWorkspace(graph, 'a')
        const b = sliceWorkspace(graph, 'b')
        const kinds = (g: DependencyGraph) =>
          g.components.find((c) => c.name === 'react-dom')?.kinds
        expect(kinds(a)).toEqual([nested ? 'prod' : 'workspace'])
        expect(kinds(b)).toEqual(['optional'])
        expect(kinds(graph)).toEqual(['optional', nested ? 'prod' : 'workspace'])
        expect(peerVersions(a)).toEqual(['18.2.0'])
        expect(peerVersions(b)).toEqual(['18.3.1'])
        // The merged adapter release has both a required and an optional edge.
        // One shared SPDX relationship must stay required in that case.
        const count = (g: DependencyGraph) =>
          buildSpdx(g, options).relationships.filter(
            (edge) =>
              edge.comment === 'cradle:optional=true' &&
              edge.relatedSpdxElement.includes('react-dom'),
          ).length
        expect(count(a)).toBe(0)
        expect(count(b)).toBe(1)
        expect(count(graph)).toBe(nested ? 0 : 1)
      }
    },
  )
  it.each([false, true])(
    'keeps the union in the repository and only the selected peer in each workspace (reversed %s)',
    async (reverse) => {
      const all = await read(await repo({ reverse }))
      expect(all.components.filter((c) => c.name === 'react-dom')).toHaveLength(1)
      expect(all.edges.get(render)).toEqual(['pkg:npm/react@18.2.0', 'pkg:npm/react@18.3.1'])
      for (const [i, name] of ['a', 'b'].entries()) {
        const scoped = sliceWorkspace(all, name)
        expect(peerVersions(scoped)).toEqual([releases[i]])
        expect(scoped.edges.get(render)).toEqual([`pkg:npm/react@${releases[i]}`])
        expect(scoped.components.find((c) => c.name === 'react-dom')?.location).toBe(dom)
        expect(scoped.notes).toEqual([])
      }
    },
  )
  it('does not pull a dev-only peer into production through a shared dependency', async () => {
    const projectDir = await repo({ dev: true })
    const production = await read(projectDir)
    expect(peerVersions(production)).toEqual(['18.2.0'])
    expect(production.edges.get(render)).toEqual(['pkg:npm/react@18.2.0'])
    const all = await read(projectDir, true)
    expect(all.components.find((c) => c.name === 'react' && c.version === '18.3.1')?.dev).toBe(true)
    const b = sliceWorkspace(all, 'b')
    expect(b.components).toHaveLength(2)
    expect(b.components.every((c) => c.dev)).toBe(true)
    expect(peerVersions(sliceWorkspace(all, 'a'))).toEqual(['18.2.0'])
  })
  it('follows contexts through indirect snapshots and the workspace CLI', async () => {
    const projectDir = await repo({ nested: true })
    const graph = await read(projectDir)
    const selected = sliceWorkspace(graph, 'a')
    expect(peerVersions(selected)).toEqual(['18.2.0'])
    expect(selected.edges.get('pkg:npm/adapter@1.0.0')).toEqual([render])
    expect(selected.edges.get(render)).toEqual(['pkg:npm/react@18.2.0'])
    const result = await cli([
      'check',
      projectDir,
      '--workspace',
      'a',
      '--offline',
      '--require-complete',
    ])
    expect(result.code, result.err).toBe(0)
  })
  it('finds an installed peer context on disk even with a single importer', async () => {
    const projectDir = await repo({ single: true })
    const path = 'node_modules/.pnpm/react-dom@18.2.0_react@18.2.0/node_modules/react-dom'
    await mkdir(join(projectDir, path), { recursive: true })
    await write(projectDir, `${path}/package.json`, {
      name: 'react-dom',
      version: '18.2.0',
      license: 'MIT',
    })
    const graph = await read(projectDir)
    expect(graph.components.find((c) => c.name === 'react-dom')?.licenses).toEqual([
      { kind: 'id', id: 'MIT' },
    ])
  })

  it('leaves conflicting declarations open globally and evaluates the selected installation locally', async () => {
    const projectDir = await repo()
    await installPeers(projectDir, ['MIT', 'Apache-2.0'])
    const graph = await read(projectDir)
    expect(graph.components.find((c) => c.name === 'react-dom')).toMatchObject({
      licenses: [],
      licenseUnknown: true,
    })
    await write(projectDir, 'policy.json', { deny: ['Apache-2.0'], unknown: 'warn' })
    for (const [workspace, license, exit] of [
      ['b', 'Apache-2.0', 1],
      ['a', 'MIT', 0],
    ] as const) {
      const result = await cli([
        'licenses',
        projectDir,
        '--policy',
        join(projectDir, 'policy.json'),
        '--workspace',
        workspace,
        '--format',
        'json',
      ])
      expect(result.code, result.err).toBe(exit)
      expect(result.out).toContain(license)
      const selected = sliceWorkspace(graph, workspace)
      const component = selected.components.find((c) => c.name === 'react-dom')
      expect(component).toMatchObject({
        licenses: [{ kind: 'id', id: license }],
        licenseUnknown: false,
      })
      for (const doc of [buildBom(selected, options), buildSpdx(selected, options)]) {
        const restored = readSbom(JSON.stringify(doc), { projectDir, path: 'sbom.json' })
        expect(restored.components.find((c) => c.name === 'react-dom')?.licenses).toEqual(
          component?.licenses,
        )
      }
    }
    expect(graph.components.find((c) => c.name === 'react-dom')?.licenseUnknown).toBe(true)
  })

  it.each([
    { other: 'MIT', expected: 'blocked', observed: ['Apache-2.0', 'MIT'] },
    { other: undefined, expected: 'blocked', observed: ['Apache-2.0'] },
  ])(
    'keeps denied terms when another snapshot declares $other or has no declaration',
    async ({ other, expected, observed }) => {
      const projectDir = await repo()
      await installPeers(projectDir, ['Apache-2.0', other])
      const graph = await read(projectDir)
      const control = await read(await repo())
      const check = (g: DependencyGraph) => {
        const peer = g.components.find((c) => c.name === 'react-dom')
        expect(peer).toMatchObject({
          licenses: [],
          licenseUnknown: true,
          licenseObservations: observed,
        })
        const decision = evaluateLicenses(g, {
          deny: ['Apache-2.0'],
          unknown: 'warn',
        }).entries.find((e) => e.name === 'react-dom')
        expect(decision).toMatchObject({
          licenses: observed,
          partial: true,
          decision: expected,
          reasons: ['denied'],
        })
        expect(evaluateLicenses(g).entries.find((e) => e.name === 'react-dom')?.decision).toBe(
          'review',
        )
        expect(
          evaluateLicenses(g, { unknown: 'fail' }).entries.find((e) => e.name === 'react-dom')
            ?.decision,
        ).toBe('blocked')
        expect(diffSboms(control, g).kinds).toContain('license')
      }
      check(graph)
      for (const doc of [
        buildBom(graph, options),
        buildBom(graph, { ...options, specVersion: '1.7' }),
        buildSpdx(graph, options),
      ]) {
        const validated =
          'spdxVersion' in doc ? validateSpdx(doc) : validateBom(doc, doc.specVersion)
        expect(validated.errors).toEqual([])
        const restored = readSbom(JSON.stringify(doc), { projectDir, path: 'sbom.json' })
        check(restored)
        expect(diffSboms(graph, restored).kinds).toEqual([])
      }
    },
  )

  it('prevents a caller from exporting contradictory declarations in either format', async () => {
    const projectDir = await repo()
    await installPeers(projectDir, ['MIT', 'MIT'])
    const graph = await read(projectDir)
    const release = graph.components.find((c) => c.name === 'react-dom')
    expect(release?.licenseObservations).toBeUndefined()
    if (!release) throw new Error('Expected the peer release')
    release.licenseObservations = ['Apache-2.0']
    expect(() => buildBom(graph, options)).toThrow(/Invalid license observations/)
    expect(() => buildSpdx(graph, options)).toThrow(/Invalid license observations/)
  })

  it('labels observations consistently in CLI, reports, policy gates and both SBOM imports', async () => {
    const dir = await repo()
    await installPeers(dir, ['MIT', 'Apache-2.0'])
    await write(dir, 'policy.json', { deny: ['Apache-2.0'], unknown: 'warn' })
    const policy = join(dir, 'policy.json')
    const gate = ['--license-policy', policy, '--offline']
    const out = join(dir, 'output')
    const result = await cli([
      'scan',
      dir,
      ...gate,
      '--sbom-format',
      'both',
      '--output-dir',
      out,
      '--lang',
      'de',
    ])
    expect(result.code, result.err).toBe(0)
    expect(await readFile(join(out, 'report.html'), 'utf8')).toContain(
      'Apache-2.0, MIT (keine einheitliche Angabe)',
    )
    const sarif = await cli(['check', dir, ...gate, '--format', 'sarif'])
    expect(sarif.code, sarif.err).toBe(1)
    expect(validateSarif(JSON.parse(sarif.out)).valid).toBe(true)
    expect(sarif.out).toContain('Apache-2.0, MIT (no common declaration)')
    for (const format of ['cdx', 'spdx']) {
      const report = await cli([
        'licenses',
        '--from-sbom',
        join(out, `sbom.${format}.json`),
        '--policy',
        policy,
        '--format',
        'markdown',
      ])
      expect(report.code, report.err).toBe(1)
      expect(report.out).toContain('Apache-2.0, MIT (no common declaration)')
    }
  })

  it('does not use a hoist or a redirected store slot as evidence for another snapshot', async () => {
    const projectDir = await repo()
    await installPeers(projectDir, ['MIT'])
    const store = join(projectDir, 'node_modules/.pnpm')
    const owner = join(store, `${dom}_react@18.2.0/node_modules/react-dom`)
    const redirected = join(store, `${dom}_react@18.3.1/node_modules`)
    await mkdir(redirected, { recursive: true })
    for (const link of [
      join(projectDir, 'node_modules/react-dom'),
      join(redirected, 'react-dom'),
    ]) {
      await symlink(owner, link, 'junction')
      const graph = await read(projectDir)
      const info = (workspace: string) =>
        sliceWorkspace(graph, workspace).components.find((c) => c.name === 'react-dom')
      expect(info('b')?.licenseUnknown).toBe(true)
      expect(info('a')?.licenses).toEqual([{ kind: 'id', id: 'MIT' }])
    }
  })

  it.each([false, true])(
    'never borrows a license from an unrelated peer context (nested %s)',
    async (nested) => {
      for (const reverse of [false, true]) {
        for (const known of [0, 1]) {
          const projectDir = await repo({ nested, reverse })
          await installPeers(
            projectDir,
            releases.map((_, i) => (i === known ? 'MIT' : undefined)),
          )
          const graph = await read(projectDir)
          const component = (scope: DependencyGraph) =>
            scope.components.find((c) => c.name === 'react-dom')
          for (const [index, name] of ['a', 'b'].entries()) {
            expect(component(sliceWorkspace(graph, name))).toMatchObject({
              licenses: known === index ? [{ kind: 'id', id: 'MIT' }] : [],
              licenseUnknown: known !== index,
            })
          }
        }
      }
    },
  )

  it.each([false, true])(
    'does not use another peer installation as proof (single %s)',
    async (single) => {
      const graph = sliceWorkspace(await read(await repo({ single })), 'a')
      for (const version of releases) {
        const path = `../node_modules/.pnpm/react-dom@18.2.0_react@${version}/node_modules/react-dom/client.js`
        const report = analyzeBuild({
          graph,
          directory: 'dist',
          artifacts: [
            { path: 'app.js', content: '123\n//# sourceMappingURL=app.js.map' },
            {
              path: 'app.js.map',
              content: JSON.stringify({ version: 3, sources: [path], mappings: 'AAAA' }),
            },
          ],
        })
        const row = report.components.find((c) => c.name === 'react-dom')
        expect(row?.delivery).toBe(version === '18.2.0' ? 'confirmed' : 'unknown')
        if (version !== '18.2.0')
          expect(report.issues.some((i) => i.code === 'unmatched-installation')).toBe(true)
      }
    },
  )
})

describe('artifact evidence across peer contexts', () => {
  it('compares the two release copies in the physical store even when peer variants coexist', async () => {
    const dir = await repo()
    const graph = await read(dir)
    expect(graph.pnpmContexts?.size).toBeGreaterThan(0)
    for (const version of releases) {
      const path = join(dir, `node_modules/.pnpm/react@${version}/node_modules/react`)
      await mkdir(path, { recursive: true })
      await write(path, 'package.json', { name: 'react', version })
      await writeFile(join(path, 'index.js'), `export default '${version}'`)
    }
    const report = await analyzeBuildWithSources({
      graph,
      directory: 'dist',
      artifacts: [
        { path: 'app.js', content: '123' },
        {
          path: 'app.js.map',
          content: JSON.stringify({
            version: 3,
            file: 'app.js',
            sources: ['../virtual/node_modules/react/index.js'],
            sourcesContent: ["export default '18.3.1'"],
            mappings: 'AAAA',
          }),
        },
      ],
    })
    expect(report.summary.confirmed).toBe(1)
    expect(report.inputs.filter((i) => i.provider === 'installation')).toHaveLength(4)
    expect(report.components.find((c) => c.delivery === 'confirmed')?.version).toBe('18.3.1')
    expect(parseBuildAnalysis(JSON.stringify(report))).toEqual(report)
  })

  it.each([false, true])(
    'keeps only dev edges whose endpoints are both confirmed (include child %s)',
    async (includeChild) => {
      const graph = await read(await repo({ dev: true }), true)
      const sources = ['../apps/b/main.js']
      if (includeChild)
        sources.push('../node_modules/.pnpm/react@18.3.1/node_modules/react/index.js')
      const analysis = analyzeBuild({
        graph,
        directory: 'dist',
        artifacts: [
          { path: 'app.js', content: '12' },
          {
            path: 'app.js.map',
            content: JSON.stringify({
              version: 3,
              file: 'app.js',
              sources,
              mappings: includeChild ? 'AAAA,CCAA' : 'AAAA',
            }),
          },
        ],
      })
      const exportOptions = { ...options, build: { analysis, confirmedOnly: true } }
      const original = graph.components.find((c) => c.name === 'b')?.devDependencies
      expect(original).toHaveLength(2)
      const bom = buildBom(graph, exportOptions)
      const spdx = buildSpdx(graph, exportOptions)
      expect(validateBom(bom, '1.6').errors).toEqual([])
      expect(validateSpdx(spdx).errors).toEqual([])
      for (const doc of [bom, spdx]) {
        const readBack = readSbom(JSON.stringify(doc), { path: 'release.json', projectDir: '.' })
        expect(readBack.components).toHaveLength(includeChild ? 2 : 1)
        const member = readBack.components.find((c) => c.name === 'b')
        expect(member?.workspace).toBe(true)
        expect(member?.devDependencies ?? []).toHaveLength(includeChild ? 1 : 0)
        expect(readBack.edges.get(member?.bomRef ?? '')).toEqual(member?.devDependencies ?? [])
      }
      expect(original).toHaveLength(2)
    },
  )
})
