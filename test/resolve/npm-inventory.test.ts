import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { analyzeBuild } from '../../src/core/build/analyze.js'
import { CradleError } from '../../src/core/errors.js'
import { detectPackageManager } from '../../src/core/resolve/detect.js'
import { resolveNpm } from '../../src/core/resolve/npm.js'
import { cli, scratch } from '../support/cli.js'

const root = { name: 'example', version: '1.0.0', dependencies: { leaf: '*' } }
const leaf = { version: '1.2.3' }

async function project(packages: unknown, manifest: unknown = root) {
  const projectDir = await scratch()
  await writeFile(join(projectDir, 'package.json'), JSON.stringify(manifest))
  await writeFile(
    join(projectDir, 'package-lock.json'),
    JSON.stringify({ lockfileVersion: 3, packages }),
  )
  return projectDir
}

describe('npm inventory and provenance', () => {
  it('keeps installed root peers without requiring absent host-provided peers', async () => {
    const manifest = {
      name: 'only-peers',
      peerDependencies: { leaf: '^1', optional: '*' },
      peerDependenciesMeta: { optional: { optional: true } },
    }
    const projectDir = await project(
      { '': manifest, 'node_modules/leaf': { ...leaf, peer: true } },
      manifest,
    )
    for (const includeDev of [false, true]) {
      const graph = await resolveNpm({ projectDir, includeDev })
      expect(graph.components).toMatchObject([
        { name: 'leaf', version: '1.2.3', direct: true, kinds: ['peer'], dev: false },
      ])
      expect(graph.edges.get(graph.root.bomRef)).toEqual(['pkg:npm/leaf@1.2.3'])
      expect(graph.notes).toEqual([])
    }
  })

  it('keeps a peer installed only for development outside the production tree', async () => {
    const manifest = {
      name: 'lib',
      peerDependencies: { leaf: '^1' },
      devDependencies: { leaf: '1.2.3' },
    }
    const projectDir = await project(
      { '': manifest, 'node_modules/leaf': { ...leaf, dev: true } },
      manifest,
    )
    expect((await resolveNpm({ projectDir, includeDev: false })).components).toEqual([])
    expect((await resolveNpm({ projectDir, includeDev: true })).components).toMatchObject([
      { name: 'leaf', kinds: ['dev'], dev: true },
    ])
  })

  it('restores npm workspace names from links and respects member peer and dev precedence', async () => {
    const manifest = { name: 'monorepo', workspaces: ['packages/*'] }
    const member = {
      version: '1.0.0',
      peerDependencies: { leaf: '^1', tool: '^1' },
      devDependencies: { tool: '1.2.3' },
    }
    const projectDir = await project(
      {
        '': manifest,
        'node_modules/api': { link: true, resolved: 'packages/api' },
        'packages/api': member,
        'node_modules/tool': { ...leaf, dev: true },
        'node_modules/leaf': leaf,
      },
      manifest,
    )
    await mkdir(join(projectDir, 'packages/api'), { recursive: true })
    await writeFile(
      join(projectDir, 'packages/api/package.json'),
      JSON.stringify({ ...member, name: 'api' }),
    )
    const graph = await resolveNpm({ projectDir, includeDev: false })
    expect(graph.workspaces).toEqual(['api'])
    expect(graph.components.map((c) => c.name)).toEqual(['api', 'leaf'])
    expect(graph.edges.get('pkg:npm/api@1.0.0')).toEqual(['pkg:npm/leaf@1.2.3'])
    const all = await resolveNpm({ projectDir, includeDev: true })
    expect(all.components.find((c) => c.name === 'tool')).toMatchObject({
      dev: true,
      kinds: ['dev'],
    })
    await mkdir(join(projectDir, 'dist'))
    await writeFile(join(projectDir, 'dist/demo.js'), 'x')
    const selected = await cli([
      'analyze-build',
      projectDir,
      '--workspace',
      'api',
      '--format',
      'json',
    ])
    expect(selected.code, selected.err).toBe(0)
    expect(JSON.parse(selected.out).components).toMatchObject([
      { name: 'leaf', version: '1.2.3', stages: ['DECLARED', 'RESOLVED'] },
      { name: 'tool', version: '1.2.3', stages: ['DECLARED', 'RESOLVED'] },
    ])
  })

  it('keeps local aliases separate from workspaces and same-name registry installs', async () => {
    const manifest = {
      name: 'project',
      dependencies: { alias: 'file:custom/lib', parent: '*', elf: 'file:external/elf' },
    }
    const projectDir = await project(
      {
        '': manifest,
        'node_modules/alias': { link: true, resolved: 'custom/lib' },
        'custom/lib': { name: 'lib', version: '3.0.0' },
        'node_modules/elf': { link: true, resolved: 'external/elf' },
        'external/elf': { version: '4.0.0' },
        'node_modules/parent': { ...leaf, dependencies: { elf: '^1' } },
        'node_modules/parent/node_modules/elf': leaf,
      },
      manifest,
    )
    const graph = await resolveNpm({ projectDir, includeDev: false })
    expect(graph.workspaces).toEqual([])
    expect(graph.components.filter((c) => c.direct).map((c) => c.name)).toEqual([
      'elf',
      'lib',
      'parent',
    ])
    expect(graph.notes.map((n) => n.subject)).toEqual(['elf@4.0.0', 'lib@3.0.0'])
    const sources = [
      'custom/lib/src.js',
      'node_modules/alias/index.js',
      'external/elf/index.js',
      'node_modules/parent/node_modules/elf/test.js',
      'src/custom/lib/unrelated.js',
    ]
    const result = analyzeBuild({
      graph,
      directory: 'dist',
      manifests: [{ path: 'package.json', manifest }],
      artifacts: [
        { path: 'app.js', content: '12345\n//# sourceMappingURL=app.js.map' },
        {
          path: 'app.js.map',
          content: JSON.stringify({
            version: 3,
            sources: sources.map((path) => `../${path}`),
            mappings: 'AAAA,CCAA,CCAA,CCAA,CCAA',
            names: [],
          }),
        },
      ],
    })
    expect(result.issues).toEqual([])
    expect(result.components.map((c) => c.name)).not.toContain('alias')
    const lib = result.components.find((c) => c.name === 'lib')
    expect(lib?.stages).toEqual(['DECLARED', 'RESOLVED', 'ARTIFACT_CONFIRMED'])
    expect(
      lib?.evidence
        .filter((e) => e.signal === 'mapped')
        .map((e) => e.module)
        .sort(),
    ).toEqual(sources.slice(0, 2))
    expect(
      result.components
        .filter((c) => c.name === 'elf' && c.delivery === 'confirmed')
        .map((c) => c.version)
        .sort(),
    ).toEqual(['1.2.3', '4.0.0'])
  })

  it('retains a declared workspace when a sibling also requests it via file:', async () => {
    const root = { name: 'repo', workspaces: ['apps/*', 'packages/*', '!packages/vendor'] }
    const projectDir = await project(
      {
        '': root,
        'node_modules/client': { link: true, resolved: 'apps/client' },
        'node_modules/shared': { link: true, resolved: 'packages/shared' },
        'node_modules/vendor': { link: true, resolved: 'packages/vendor' },
        'node_modules/tool': leaf,
        'apps/client': {
          version: '1.0.0',
          dependencies: {
            shared: 'file:../../packages/shared',
            vendor: 'file:../../packages/vendor',
          },
        },
        'packages/shared': { ...leaf, devDependencies: { tool: '1.2.3' } },
        'packages/vendor': leaf,
      },
      root,
    )
    const graph = await resolveNpm({ projectDir, includeDev: true })
    expect(graph.workspaces).toEqual(['client', 'shared'])
    expect(graph.components.find((c) => c.name === 'tool')).toMatchObject({ dev: true })
    expect(graph.notes.map((n) => n.subject)).toEqual(['vendor@1.2.3'])
  })

  it.each(['file:./replacement', 'file:///other/clone/lib', 'file:malformed%2'])(
    'does not credit %s to the former link destination',
    async (alias) => {
      const current = { name: 'project', dependencies: { alias } }
      const projectDir = await project(
        {
          '': { name: 'project', dependencies: { alias: 'file:./lib' } },
          'node_modules/alias': { link: true, resolved: 'lib' },
          lib: { name: 'actual', version: '3.0.0' },
        },
        current,
      )
      const graph = await resolveNpm({ projectDir, includeDev: false })
      const result = analyzeBuild({
        graph,
        directory: 'dist',
        manifests: [{ path: 'package.json', manifest: current }],
        artifacts: [{ path: 'app.js', content: 'someCode()' }],
      })
      expect(result.issues.map((i) => i.code)).toContain('declaration-mismatch')
      expect(result.components.find((c) => c.name === 'actual')?.stages).not.toContain('DECLARED')
      expect(result.components.find((c) => c.name === 'alias')?.delivery).toBe('unknown')
    },
  )

  it('matches encoded local paths and stable graph fingerprints while keeping real link changes visible', async () => {
    const root = { name: 'repo', dependencies: { alias: 'file:./local%20dir' } }
    const projectDir = await project(
      {
        '': root,
        'node_modules/alias': { link: true, resolved: 'local dir' },
        'local dir': { name: 'actual', version: '1.0.0' },
      },
      root,
    )
    const graph = await resolveNpm({ projectDir, includeDev: false })
    const input = {
      graph,
      directory: 'dist',
      manifests: [{ path: 'package.json', manifest: root }],
      artifacts: [{ path: 'app.js', content: '1234' }],
    }
    const result = analyzeBuild(input)
    expect(result.issues).toEqual([])
    expect(result.components[0]?.stages).toContain('DECLARED')
    expect(graph.components[0]?.localLinks).toEqual(['node_modules/alias'])
    const changed = {
      ...graph,
      components: graph.components.map((c) => ({ ...c, localLinks: ['node_modules/other'] })),
    }
    expect(analyzeBuild({ ...input, graph: changed }).graphSha256).not.toBe(result.graphSha256)
  })

  it('records multiple local links to one package only once, including a workspace-relative alias', async () => {
    const manifest = {
      name: 'monorepo',
      workspaces: ['apps/*'],
      dependencies: { alias: 'file:lib' },
    }
    const member = { name: 'backend', version: '1.0.0', dependencies: { alias: 'file:../../lib' } }
    const projectDir = await project(
      {
        '': manifest,
        'node_modules/alias': { link: true, resolved: 'lib' },
        'node_modules/backend': { link: true, resolved: 'apps/backend' },
        'apps/backend': member,
        'apps/backend/node_modules/alias': { link: true, resolved: 'lib' },
        lib: { name: 'published', version: '2.0.0' },
      },
      manifest,
    )
    const graph = await resolveNpm({ projectDir, includeDev: false })
    const result = analyzeBuild({
      graph,
      directory: 'dist',
      manifests: [
        { path: 'package.json', manifest },
        { path: 'apps/backend/package.json', manifest: member },
      ],
      artifacts: [{ path: 'app.js', content: '1' }],
      metadata: [
        {
          path: 'meta.json',
          data: {
            inputs: {},
            outputs: {
              'dist/app.js': { inputs: {}, imports: [{ path: 'alias', external: true }] },
            },
          },
        },
      ],
    })
    expect(result.issues).toEqual([])
    const rows = result.components.filter((c) => c.name === 'published' || c.name === 'alias')
    expect(rows).toHaveLength(1)
    expect(rows[0]?.evidence.filter((e) => e.signal === 'declared')).toHaveLength(2)
    expect(rows[0]?.evidence.filter((e) => e.signal === 'external')).toHaveLength(1)
    expect(rows[0]?.delivery).toBe('unknown')
  })
  it('links a manifest-only requirement only when its installation can be reached from the root', async () => {
    const manifest = { ...root, dependencies: { leaf: '*', nested: '*' } }
    const projectDir = await project(
      {
        '': { name: root.name },
        'node_modules/leaf': leaf,
        'node_modules/parent/node_modules/nested': leaf,
      },
      manifest,
    )
    const graph = await resolveNpm({ projectDir, includeDev: false })
    expect(graph.components).toMatchObject([{ name: 'leaf', direct: true }])
    expect(graph.notes).toMatchObject([{ kind: 'unresolved-dependency', subject: 'nested' }])
  })
  it('uses the same authoritative shrinkwrap for the graph, build evidence and digest', async () => {
    const projectDir = await project({ '': root, 'node_modules/leaf': leaf })
    const shrinkwrap = JSON.stringify({
      lockfileVersion: 3,
      packages: { '': root, 'node_modules/leaf': { version: '2.0.0' } },
    })
    const file = 'npm-shrinkwrap.json'
    await writeFile(join(projectDir, file), shrinkwrap)
    await mkdir(join(projectDir, 'dist'))
    await writeFile(join(projectDir, 'dist/app.js'), 'x')
    expect(await detectPackageManager(projectDir)).toEqual({ manager: 'npm', lockfile: file })
    const graph = await resolveNpm({ projectDir, includeDev: false })
    expect(graph.components).toMatchObject([{ name: 'leaf', version: '2.0.0' }])
    const result = await cli(['analyze-build', projectDir, '--format', 'json'])
    expect(result.code, result.err).toBe(0)
    const analysis = JSON.parse(result.out)
    expect(analysis.inputs).toContainEqual({
      provider: 'lockfile',
      path: file,
      sha256: createHash('sha256').update(shrinkwrap).digest('hex'),
    })
    expect(analysis.components).toMatchObject([{ name: 'leaf', version: '2.0.0' }])
    await writeFile(join(projectDir, file), '{')
    await expect(resolveNpm({ projectDir, includeDev: false })).rejects.toThrow(file)
  })

  it('uses the nearest parent node_modules when a workspace is nested outside node_modules', async () => {
    const member = { ...root, name: 'member' }
    const projectDir = await project({
      '': root,
      'packages/tools/one': member,
      'node_modules/member': { link: true, resolved: 'packages/tools/one' },
      'node_modules/leaf': leaf,
      'packages/node_modules/leaf': { version: '2.0.0' },
    })
    const graph = await resolveNpm({ projectDir, includeDev: false })
    const ref = graph.components.find((c) => c.name === 'member')?.bomRef ?? ''
    expect(graph.edges.get(ref)).toEqual(['pkg:npm/leaf@2.0.0'])
    const analysis = analyzeBuild({
      graph,
      directory: 'dist',
      artifacts: [{ path: 'app.js', content: 'x' }],
      manifests: [{ path: 'packages/tools/one/package.json', manifest: member }],
    })
    const declared = analysis.components.filter((c) => c.stages.includes('DECLARED'))
    expect(declared).toMatchObject([{ name: 'leaf', version: '2.0.0' }])
  })

  it('keeps stale required declarations visible to CI and prevents an unwarranted exclusion', async () => {
    const projectDir = await project(
      { '': root, 'node_modules/leaf': leaf },
      {
        ...root,
        dependencies: { ...root.dependencies, missing: '^1.0.0' },
        optionalDependencies: { platform: '*' },
        devDependencies: { tooling: '*' },
      },
    )
    const graph = await resolveNpm({ projectDir, includeDev: false })
    expect(graph.notes).toMatchObject([{ kind: 'unresolved-dependency', subject: 'missing' }])
    const all = await resolveNpm({ projectDir, includeDev: true })
    expect(all.notes.map((n) => n.subject)).toEqual(['missing', 'tooling'])
    const gate = await cli(['check', projectDir, '--offline', '--require-complete'])
    expect(gate.code).toBe(2)
    expect(gate.err).toContain('missing')
    const result = analyzeBuild({
      graph,
      directory: 'dist',
      lockfile: 'package-lock.json',
      completeMetadata: true,
      artifacts: [{ path: 'app.js', content: 'x' }],
      metadata: [
        {
          path: 'meta.json',
          data: {
            inputs: {},
            outputs: {
              'dist/app.js': {
                bytes: 1,
                inputs: { 'node_modules/leaf/index.js': { bytesInOutput: 0 } },
              },
            },
          },
        },
      ],
    })
    expect(result.completeMetadata).toBe(false)
    expect(result.issues).toContainEqual(expect.objectContaining({ code: 'unresolved-dependency' }))
    expect(result.components[0]?.state).not.toBe('EXCLUDED')
  })

  it('reports unresolved required edges only inside the selected dependency scope', async () => {
    const manifest = { ...root, devDependencies: { tool: '*' } }
    const projectDir = await project(
      {
        '': manifest,
        'node_modules/leaf': {
          ...leaf,
          dependencies: { missing: '*', platform: '*' },
          optionalDependencies: { platform: '*' },
          peerDependencies: { peer: '*' },
        },
        'node_modules/tool': { ...leaf, dependencies: { missingDev: '*' } },
        'node_modules/orphan': { ...leaf, dependencies: { ignored: '*' } },
      },
      manifest,
    )
    const graph = await resolveNpm({ projectDir, includeDev: false })
    expect(graph.notes).toMatchObject([{ kind: 'unresolved-dependency', subject: 'missing' }])
    expect(graph.notes[0]?.message).toContain('leaf')
    const all = await resolveNpm({ projectDir, includeDev: true })
    expect(all.notes.map((n) => n.subject)).toEqual(['missing', 'missingDev'])
  })

  it.each(
    [
      null,
      [],
      'invalid',
      { '': null },
      { '': root, 'node_modules/leaf': null },
      { '': root, 'node_modules/leaf': { version: 123 } },
      { '': root, 'node_modules/leaf': { name: [], ...leaf } },
      { '': { ...root, dependencies: ['leaf'] } },
    ].map((packages) => ({ packages })),
  )('refuses malformed package records %j with a user-facing error', async ({ packages }) => {
    const projectDir = await project(packages)
    await expect(resolveNpm({ projectDir, includeDev: false })).rejects.toThrow(CradleError)
  })
})
