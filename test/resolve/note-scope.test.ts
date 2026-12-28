import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  type DependencyGraph,
  resolveNpm,
  resolvePnpm,
  resolveYarn,
  sliceWorkspace,
} from '../../src/index.js'
import { cli, scratch } from '../support/cli.js'
import { copyProject, fixture } from '../support/fixtures.js'

const notes = (graph: DependencyGraph) => graph.notes.map((n) => n.subject).sort()
const write = (dir: string, file: string, value: unknown) =>
  writeFile(join(dir, file), JSON.stringify(value))

async function npmMembers() {
  const projectDir = await scratch()
  const root = { name: 'multi', workspaces: ['packages/*'] }
  const members = [
    {
      name: 'a',
      version: '1.0.0',
      dependencies: { missing: '1', child: '1' },
      devDependencies: { tool: '1' },
    },
    { name: 'b', version: '1.0.0', dependencies: { missing: '1' } },
    { name: 'c', version: '1.0.0', dependencies: { a: '1' } },
    { name: 'd', version: '1.0.0', dependencies: { child: '1' } },
  ]
  const packages: Record<string, unknown> = {
    '': root,
    'packages/b/node_modules/missing': { version: '1.0.0' },
    'node_modules/child': { version: '1.0.0', dependencies: { nested: '1' } },
  }
  await write(projectDir, 'package.json', root)
  for (const member of members) {
    const location = `packages/${member.name}`
    await mkdir(join(projectDir, location), { recursive: true })
    await write(projectDir, join(location, 'package.json'), member)
    packages[location] = member
    packages[`node_modules/${member.name}`] = { link: true, resolved: location }
  }
  await write(projectDir, 'package-lock.json', { lockfileVersion: 3, packages })
  return projectDir
}

describe('resolution notes belong to the declaring edge', () => {
  it('distinguishes one missing installation from a copy installed by a sibling', async () => {
    const projectDir = await npmMembers()
    const graph = await resolveNpm({ projectDir, includeDev: true })
    expect(notes(graph)).toEqual(['missing', 'nested', 'tool'])
    expect(notes(sliceWorkspace(graph, 'a'))).toEqual(['missing', 'nested', 'tool'])
    expect(notes(sliceWorkspace(graph, 'b'))).toEqual([])
    expect(notes(sliceWorkspace(graph, 'c'))).toEqual(['missing', 'nested'])
    expect(notes(sliceWorkspace(graph, 'd'))).toEqual(['nested'])
    const check = (name: string) =>
      cli([
        'check',
        projectDir,
        '--workspace',
        name,
        '--require-complete',
        '--include-dev',
        '--offline',
      ])
    expect((await check('a')).code).toBe(2)
    expect((await check('b')).code).toBe(0)
    expect((await check('c')).err).not.toContain('requires tool')
  })

  it('keeps a shared missing dependency once, with the right requester in each slice', async () => {
    const projectDir = await npmMembers()
    const path = join(projectDir, 'package-lock.json')
    const lock = JSON.parse(await readFile(path, 'utf8'))
    lock.packages['packages/d'].dependencies.missing = '2'
    await write(projectDir, 'package-lock.json', lock)
    const graph = await resolveNpm({ projectDir, includeDev: false })
    expect(notes(graph)).toEqual(['missing', 'nested'])
    expect(notes(sliceWorkspace(graph, 'b'))).toEqual([])
    for (const name of ['a', 'd']) {
      const current = sliceWorkspace(graph, name)
      const missing = current.notes.find((n) => n.subject === 'missing')
      expect(missing?.message).toContain(`packages/${name}`)
      expect(missing?.message).not.toContain(name === 'd' ? 'packages/a' : 'packages/d')
    }
  })

  it('ignores a dev-only root omission and follows pnpm requester paths', async () => {
    const projectDir = await scratch()
    await write(projectDir, 'package.json', { name: 'repo', devDependencies: { rootTool: '1' } })
    for (const dir of ['packages/api', 'packages/site']) {
      await mkdir(join(projectDir, dir), { recursive: true })
      await write(projectDir, `${dir}/package.json`, { name: dir.split('/')[1], version: '1.0.0' })
    }
    const version = { specifier: '1', version: '1.0.0' }
    await write(projectDir, 'pnpm-lock.yaml', {
      lockfileVersion: '9.0',
      importers: {
        '.': { devDependencies: { rootTool: version } },
        'packages/api': { dependencies: { missing: version }, devDependencies: { tool: version } },
        'packages/site': {},
      },
      packages: {},
      snapshots: {},
    })
    const prod = await resolvePnpm({ projectDir, includeDev: false })
    expect(notes(prod)).toEqual(['missing'])
    const all = await resolvePnpm({ projectDir, includeDev: true })
    expect(notes(all)).toEqual(['missing', 'rootTool', 'tool'])
    expect(notes(sliceWorkspace(all, 'api'))).toEqual(['missing', 'tool'])
    expect(notes(sliceWorkspace(all, 'site'))).toEqual([])
  })

  it.each(['yarn-classic', 'yarn-berry'] as const)(
    'scopes %s root and member omissions',
    async (manager) => {
      const projectDir = await scratch()
      await copyProject(fixture(`${manager}-workspaces`), projectDir)
      for (const [path, name] of [
        ['package.json', 'rootTool'],
        ['packages/shared/package.json', 'tool'],
      ] as const) {
        const m = JSON.parse(await readFile(join(projectDir, path), 'utf8'))
        m.devDependencies = { ...m.devDependencies, [name]: '1' }
        await write(projectDir, path, m)
      }
      expect(notes(await resolveYarn(manager, { projectDir, includeDev: false }))).toEqual([])
      const graph = await resolveYarn(manager, { projectDir, includeDev: true })
      expect(notes(graph)).toEqual(['rootTool', 'tool'])
      expect(notes(sliceWorkspace(graph, '@acme/shared'))).toEqual(['tool'])
      expect(notes(sliceWorkspace(graph, '@acme/app'))).toEqual([])
    },
  )
})

describe('incomplete transitive lockfile entries', () => {
  it.each(['pnpm', 'yarn-classic', 'yarn-berry'] as const)(
    'reports only reachable required edges for %s',
    async (manager) => {
      const projectDir = await scratch()
      await write(projectDir, 'package.json', {
        name: 'repo',
        dependencies: { lib: '1' },
        devDependencies: { tool: '1' },
      })
      if (manager === 'pnpm') {
        const version = { specifier: '1', version: '1.0.0' }
        await write(projectDir, 'pnpm-lock.yaml', {
          lockfileVersion: '9.0',
          importers: {
            '.': { dependencies: { lib: version }, devDependencies: { tool: version } },
          },
          packages: { 'lib@1.0.0': {}, 'tool@1.0.0': {}, 'platform@1.0.0': {} },
          snapshots: {
            'lib@1.0.0': {
              dependencies: { missing: '1.0.0' },
              optionalDependencies: { platform: '1.0.0', other: '1.0.0' },
            },
            'tool@1.0.0': { dependencies: { devOnly: '1.0.0' } },
            'platform@1.0.0': {},
          },
        })
      } else if (manager === 'yarn-classic') {
        await writeFile(
          join(projectDir, 'yarn.lock'),
          [
            '# yarn lockfile v1',
            'lib@1:',
            '  version "1.0.0"',
            '  dependencies:',
            '    missing "1"',
            '  peerDependencies:',
            '    peer "1"',
            '  optionalDependencies:',
            '    platform "1"',
            '    other "1"',
            '',
            'platform@1:',
            '  version "1.0.0"',
            '',
            'tool@1:',
            '  version "1.0.0"',
            '  dependencies:',
            '    devOnly "1"',
          ].join('\n'),
        )
      } else {
        await writeFile(
          join(projectDir, 'yarn.lock'),
          [
            '__metadata:',
            '  version: 8',
            '"lib@npm:1":',
            '  version: 1.0.0',
            '  resolution: "lib@npm:1.0.0"',
            '  dependencies:',
            '    missing: "npm:1"',
            '    platform: "npm:1"',
            '    other: "npm:1"',
            '  peerDependencies:',
            '    peer: "1"',
            '  dependenciesMeta:',
            '    other:',
            '      optional: true',
            '    platform:',
            '      optional: true',
            '"platform@npm:1":',
            '  version: 1.0.0',
            '  resolution: "platform@npm:1.0.0"',
            '"tool@npm:1":',
            '  version: 1.0.0',
            '  resolution: "tool@npm:1.0.0"',
            '  dependencies:',
            '    devOnly: "npm:1"',
          ].join('\n'),
        )
      }
      const graph = (includeDev: boolean) =>
        manager === 'pnpm'
          ? resolvePnpm({ projectDir, includeDev })
          : resolveYarn(manager, { projectDir, includeDev })
      const prod = await graph(false)
      expect(notes(prod)).toEqual(['missing'])
      expect(prod.notes[0]?.requiredBy).toEqual([{ location: 'lib@1.0.0', dev: false }])
      expect(prod.components.find((c) => c.name === 'platform')?.kinds).toEqual(['optional'])
      expect(notes(await graph(true))).toEqual(['devOnly', 'missing'])
      const gated = await cli(['check', projectDir, '--offline', '--require-complete'])
      expect(gated.code).toBe(2)
      expect(gated.err).toContain('lib@1.0.0 requires missing')
      expect(gated.err).not.toContain('devOnly')
    },
  )

  it('keeps Yarn patch notices with the patched installation even if it is dev-only', async () => {
    const projectDir = await scratch()
    await write(projectDir, 'package.json', { name: 'root', devDependencies: { tool: '1' } })
    await writeFile(
      join(projectDir, 'yarn.lock'),
      [
        '__metadata:',
        '  version: 8',
        '"tool@patch:tool%40npm%3A1#./tool.patch":',
        '  version: 1.0.0',
        '  resolution: "tool@patch:tool%40npm%3A1.0.0#./tool.patch"',
        '"tool@npm:1":',
        '  version: 1.0.0',
        '  resolution: "tool@npm:1.0.0"',
      ].join('\n'),
    )
    const graph = (includeDev: boolean) => resolveYarn('yarn-berry', { projectDir, includeDev })
    expect(notes(await graph(false))).toEqual([])
    expect(notes(await graph(true))).toEqual(['tool@1.0.0'])
    expect((await graph(true)).components).toHaveLength(1)
  })
})
