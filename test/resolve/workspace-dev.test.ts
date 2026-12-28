import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  buildBom,
  buildSpdx,
  type DependencyGraph,
  diffSboms,
  readSbom,
  resolveNpm,
  resolvePnpm,
  resolveYarn,
  sliceWorkspace,
} from '../../src/index.js'
import { cli, scratch } from '../support/cli.js'
import { copyProject, fixture } from '../support/fixtures.js'
import { validateBom, validateSpdx } from '../support/schema.js'

const meta = {
  timestamp: '2026-12-26T12:00:00Z',
  serialNumber: 'urn:uuid:11111111-2222-4333-8444-555555555555',
}
function names(graph: DependencyGraph) {
  return graph.components.map((pkg) => pkg.name).sort()
}

function roundTrip(graph: DependencyGraph) {
  const cdx = buildBom(graph, { ...meta, specVersion: '1.6' })
  const spdx = buildSpdx(graph, meta)
  expect(validateBom(cdx, '1.6').errors).toEqual([])
  expect(validateSpdx(spdx).errors).toEqual([])
  expect(spdx.relationships.some((rel) => rel.relationshipType === 'DEV_DEPENDENCY_OF')).toBe(true)
  return [cdx, spdx].map((document) => {
    const reloaded = readSbom(JSON.stringify(document), { path: 'release.json', projectDir: '.' })
    expect(diffSboms(graph, reloaded).kinds).toEqual([])
    return reloaded
  })
}

async function npmMonorepo() {
  const dir = await scratch()
  await copyProject(fixture('npm-vulnerable-workspaces'), dir)
  const file = join(dir, 'package-lock.json')
  const lock = JSON.parse(await readFile(file, 'utf8'))
  // The API uses ms in tests, while the repository and web ship it.
  const api = lock.packages['packages/api']
  api.devDependencies = { ...api.dependencies, ms: '2.1.3' }
  delete api.dependencies
  await writeFile(file, JSON.stringify(lock))
  await writeFile(join(dir, 'packages/api/package.json'), JSON.stringify(api))
  return dir
}

describe('workspace dependency scope', () => {
  it('omits member-only development tools and their findings from production', async () => {
    const projectDir = await npmMonorepo()
    const graph = await resolveNpm({ projectDir, includeDev: false })
    expect(names(graph)).toEqual(['@acme/api', '@acme/web', 'ms'])
    expect(names(sliceWorkspace(graph, '@acme/api'))).toEqual([])
    expect(names(sliceWorkspace(graph, '@acme/web'))).toEqual(['ms'])
    const args = ['check', projectDir, '--workspace', '@acme/api']
    expect((await cli(args)).code).toBe(0)
    expect((await cli([...args, '--include-dev'])).code).toBe(1)
  })
  it('classifies a shared package per workspace after either SBOM round trip', async () => {
    const projectDir = await npmMonorepo()
    const graph = await resolveNpm({ projectDir, includeDev: true })
    for (const input of [graph, ...roundTrip(graph)]) {
      const api = sliceWorkspace(input, '@acme/api')
      expect(names(api)).toEqual(['lodash', 'minimist', 'ms'])
      expect(api.components.every((pkg) => pkg.dev && pkg.direct)).toBe(true)
      expect(sliceWorkspace(input, '@acme/web').components[0]?.dev).toBe(false)
      expect(input.components.find((pkg) => pkg.name === 'ms')?.dev).toBe(false)
    }
  })
  it('keeps installed workspace dependencies nested and excludes sibling test tools', async () => {
    const projectDir = await npmMonorepo()
    const path = join(projectDir, 'package-lock.json')
    const lock = JSON.parse(await readFile(path, 'utf8'))
    lock.packages['packages/web'].dependencies['@acme/api'] = '1.4.0'
    lock.packages['packages/web/node_modules/ms'] = { version: '2.1.3', license: 'MIT' }
    await writeFile(path, JSON.stringify(lock))
    const graph = await resolveNpm({ projectDir, includeDev: true })
    expect(graph.workspaces).toEqual(['@acme/api', '@acme/web'])
    for (const input of [graph, ...roundTrip(graph)]) {
      const web = sliceWorkspace(input, '@acme/web')
      expect(names(web)).toEqual(['@acme/api', 'ms'])
      expect(web.components.every((pkg) => !pkg.dev)).toBe(true)
      expect(
        web.components.find((pkg) => pkg.name === '@acme/api')?.devDependencies,
      ).toBeUndefined()
    }
  })
  it('keeps sibling development declarations out of a workspace build analysis', async () => {
    const projectDir = await npmMonorepo()
    const path = join(projectDir, 'package-lock.json')
    const lock = JSON.parse(await readFile(path, 'utf8'))
    const web = lock.packages['packages/web']
    web.dependencies['@acme/api'] = '1.4.0'
    await writeFile(path, JSON.stringify(lock))
    await writeFile(join(projectDir, 'packages/web/package.json'), JSON.stringify(web))
    await mkdir(join(projectDir, 'dist'))
    await writeFile(join(projectDir, 'dist/app.js'), 'export default 1')
    const args = ['analyze-build', projectDir, '--format', 'json']
    const whole = await cli(args)
    const slice = await cli([...args, '--workspace', '@acme/web'])
    expect(whole.code).toBe(0)
    expect(slice.code).toBe(0)
    const packages = (json: string) =>
      JSON.parse(json)
        .components.map((c: { name: string }) => c.name)
        .sort()
    expect(packages(whole.out)).toEqual(['@acme/api', '@acme/web', 'lodash', 'minimist', 'ms'])
    expect(packages(slice.out)).toEqual(['@acme/api', 'ms'])
  })
  it('preserves the full pnpm workspace inventory while excluding a dev-only subtree in production', async () => {
    const projectDir = fileURLToPath(new URL('../corpus/pnpm-workspace', import.meta.url))
    const production = await resolvePnpm({ projectDir, includeDev: false })
    const graph = await resolvePnpm({ projectDir, includeDev: true })
    const dev = ['@types/node', 'undici-types']
    expect(names(graph).filter((name) => dev.includes(name))).toEqual(dev)
    expect(names(production).filter((name) => dev.includes(name))).toEqual([])
    for (const input of [graph, ...roundTrip(graph)]) {
      const api = sliceWorkspace(input, '@corpus/api')
      expect(names(api).filter((name) => dev.includes(name))).toEqual(dev)
      expect(api.components.filter((pkg) => dev.includes(pkg.name)).every((pkg) => pkg.dev)).toBe(
        true,
      )
    }
  })
})

describe.each(['yarn-classic', 'yarn-berry'] as const)('%s workspace inventory', (manager) => {
  const projectDir = fixture(`${manager}-workspaces`)
  it('uses the genuine member version and never leaks a sibling’s development tools', async () => {
    const production = await resolveYarn(manager, { projectDir, includeDev: false })
    expect(production.notes).toEqual([])
    expect(names(production)).toEqual(['@acme/app', '@acme/shared', 'debug', 'ms'])
    const graph = await resolveYarn(manager, { projectDir, includeDev: true })
    expect(graph.notes).toEqual([])
    expect(names(graph)).toEqual([
      '@acme/app',
      '@acme/shared',
      'debug',
      'is-number',
      'minimist',
      'ms',
    ])
    for (const input of [graph, ...roundTrip(graph)]) {
      const app = sliceWorkspace(input, '@acme/app')
      expect(app.root.version).toBe('2.0.0')
      expect(names(app)).toEqual(['@acme/shared', 'debug', 'minimist', 'ms'])
      expect(app.components.find((pkg) => pkg.name === '@acme/shared')).toMatchObject({
        version: '1.3.0',
        licenses: [{ kind: 'id', id: 'MIT' }],
        direct: true,
      })
      expect(app.components.find((pkg) => pkg.name === 'minimist')?.dev).toBe(true)
      expect(app.components.find((pkg) => pkg.name === 'debug')?.direct).toBe(false)
    }
  })
  it('gates only the workspace that uses the affected dependency', async () => {
    const args = ['check', projectDir, '--include-dev', '--workspace']
    expect((await cli([...args, '@acme/app'])).code).toBe(1)
    expect((await cli([...args, '@acme/shared'])).code).toBe(0)
    expect((await cli(['check', projectDir, '--workspace', '@acme/app'])).code).toBe(0)
  })
  it('reports an unresolved workspace dependency if the manifest is missing', async () => {
    const dir = await scratch()
    await cp(projectDir, dir, { recursive: true })
    await rm(join(dir, 'packages/shared/package.json'))
    const graph = await resolveYarn(manager, { projectDir: dir, includeDev: false })
    expect(graph.notes).toContainEqual(
      expect.objectContaining({ kind: 'unresolved-dependency', subject: '@acme/shared' }),
    )
    expect((await cli(['check', dir, '--offline', '--require-complete'])).code).toBe(2)
  })
})
describe('Yarn Classic member selection', () => {
  it('supports object patterns, excludes members and keeps incompatible ranges on the registry', async () => {
    const dir = await scratch()
    await cp(fixture('yarn-classic-workspaces'), dir, { recursive: true })
    const root = join(dir, 'package.json')
    const manifest = JSON.parse(await readFile(root, 'utf8'))
    manifest.workspaces = { packages: ['packages/*', '!packages/app'] }
    await writeFile(root, JSON.stringify(manifest))
    const path = join(dir, 'packages/app/package.json')
    await writeFile(path, JSON.stringify({ name: 'debug', version: '1.2.0', license: 'MIT' }))
    const filtered = await resolveYarn('yarn-classic', { projectDir: dir, includeDev: false })
    expect(filtered.workspaces).toEqual(['@acme/shared'])
    manifest.workspaces = { packages: ['packages/*'] }
    await writeFile(root, JSON.stringify(manifest))
    const all = await resolveYarn('yarn-classic', { projectDir: dir, includeDev: false })
    expect(all.workspaces).toEqual(['@acme/shared', 'debug'])
    const shared = sliceWorkspace(all, '@acme/shared')
    expect(shared.components.find((pkg) => pkg.name === 'debug')).toMatchObject({
      version: '4.3.7',
      workspace: false,
    })
  })
})
