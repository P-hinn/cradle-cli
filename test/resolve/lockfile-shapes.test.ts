import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CradleError } from '../../src/core/errors.js'
import { resolvePnpm, resolveYarn } from '../../src/index.js'
import { cli, scratch } from '../support/cli.js'

async function project(file: string, content: unknown) {
  const projectDir = await scratch()
  await writeFile(
    join(projectDir, 'package.json'),
    JSON.stringify({ name: 'repo', dependencies: { lib: '^1' } }),
  )
  await writeFile(
    join(projectDir, file),
    typeof content === 'string' ? content : JSON.stringify(content),
  )
  return { projectDir, includeDev: false }
}

const standard = {
  lockfileVersion: '9.0',
  importers: { '.': { dependencies: { lib: { specifier: '^1', version: '1.0.0' } } } },
  packages: { 'lib@1.0.0': {} },
  snapshots: { 'lib@1.0.0': {} },
}

describe('partial package manager metadata', () => {
  it.each([
    { lockfileVersion: '90.0' },
    { lockfileVersion: '100.0' },
    { lockfileVersion: '10rc' },
    { packages: [] },
    { packages: { 'lib@1.0.0': null } },
    { packages: { 'lib@1.0.0': { resolution: null } } },
    { importers: { '.': null } },
    { importers: { '.': { dependencies: { lib: null } } } },
    { snapshots: [1] },
    { snapshots: { 'lib@1.0.0': null } },
    { snapshots: { 'lib@1.0.0': { dependencies: { dep: 2 } } } },
    { snapshots: { 'lib@1.0.0': { optionalDependencies: { platform: null } } } },
  ])('reports a readable pnpm error for %j', async (override) => {
    const opts = await project('pnpm-lock.yaml', { ...standard, ...override })
    const error = await resolvePnpm(opts).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(CradleError)
    expect((error as CradleError).message).toContain('pnpm-lock.yaml')
    expect((error as CradleError).hint.length).toBeGreaterThan(0)
  })

  it('distinguishes an empty pnpm snapshot from missing dependency information', async () => {
    const opts = await project('pnpm-lock.yaml', { ...standard, snapshots: {} })
    const graph = await resolvePnpm(opts)
    expect(graph.components[0]?.purl).toBe('pkg:npm/lib@1.0.0')
    expect(graph.notes).toMatchObject([{ subject: 'lib@1.0.0', kind: 'unresolved-dependency' }])
    expect(graph.notes[0]?.message).toContain('snapshot')
    const result = await cli(['check', opts.projectDir, '--require-complete', '--offline'])
    expect(result.code).toBe(2)
    expect((await resolvePnpm(await project('pnpm-lock.yaml', standard))).notes).toEqual([])
  })

  it('accepts a lockfile that stores importer versions as strings', async () => {
    const opts = await project('pnpm-lock.yaml', {
      ...standard,
      importers: { '.': { dependencies: { lib: '1.0.0' } } },
    })
    const graph = await resolvePnpm(opts)
    expect(graph.components[0]?.purl).toBe('pkg:npm/lib@1.0.0')
    expect(graph.notes).toEqual([])
  })

  it.each([
    { resolution: 7 },
    { dependencies: [] },
    { dependencies: { dep: 1 } },
    { peerDependencies: { peer: null } },
    { dependenciesMeta: { lib: { optional: 'yes' } } },
  ])('reports a readable Yarn Berry error for %j', async (override) => {
    const entry = { version: '1.0.0', resolution: 'lib@npm:1.0.0', ...override }
    const opts = await project('yarn.lock', { __metadata: { version: 8 }, 'lib@npm:^1': entry })
    const error = await resolveYarn('yarn-berry', opts).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(CradleError)
    expect((error as CradleError).message).toContain('yarn.lock')
    expect((error as CradleError).message).toContain('lib@npm:^1')
  })
})
