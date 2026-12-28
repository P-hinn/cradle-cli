import { mkdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { stringify } from 'yaml'
import { resolveYarnTree } from '../../src/core/resolve/yarn.js'
import {
  type BuildAnalysis,
  type DependencyGraph,
  resolveYarn,
  sliceWorkspace,
} from '../../src/index.js'
import { code, sourceMap } from '../build/support.js'
import { cli, scratch } from '../support/cli.js'
import { validateBom, validateSpdx } from '../support/schema.js'

type RecordInLock = {
  resolution: string
  version: string
  dependencies?: Record<string, string>
}
type Records = Record<string, RecordInLock>

const placeholder = '0.0.0-use.local'
async function project() {
  const projectDir = await scratch()
  const records: Records = {}
  async function write(location: string, value: unknown) {
    await mkdir(join(projectDir, location), { recursive: true })
    await writeFile(join(projectDir, location, 'package.json'), JSON.stringify(value))
  }
  async function resolve(reverse = false) {
    const ordered = reverse ? Object.fromEntries(Object.entries(records).reverse()) : records
    await writeFile(
      join(projectDir, 'yarn.lock'),
      stringify({ __metadata: { version: 8 }, ...ordered }, { lineWidth: 0 }),
    )
    return resolveYarn('yarn-berry', { projectDir, includeDev: true })
  }
  async function owner(name: string, location: string, dependencies: Record<string, string>) {
    const resolution = `${name}@workspace:${location}`
    records[resolution] = { resolution, version: placeholder, dependencies }
    await write(location, { name, version: '4.0.0', dependencies })
    return resolution
  }
  // Yarn 4.5 encodes the complete parent resolution once per level, including
  // its own hash and any already-escaped workspace locator.
  function dependency(
    issuer: string,
    name: string,
    range: string,
    version: string,
    dependencies?: Record<string, string>,
  ) {
    const parent = `locator=${encodeURIComponent(issuer)}`
    const descriptor = `${name}@${range}`
    const copy = range.startsWith('file:') ? `#${range.slice(5)}::hash=ab4321&` : '::'
    const resolution = `${descriptor}${copy}${parent}`
    records[`${descriptor}::${parent}`] = {
      resolution,
      version,
      ...(dependencies && { dependencies }),
    }
    return resolution
  }
  return { write, records, projectDir, resolve, owner, dependency }
}

function releases(graph: DependencyGraph) {
  return graph.components
    .filter((c) => !c.workspace)
    .map((c) => c.purl)
    .sort()
}

const members = [
  ['demo', '.'],
  ['@dept/alpha', 'apps/alpha'],
  ['@dept/beta', 'apps/beta'],
] as const

describe('Yarn Berry local locators', () => {
  it('binds a workspace build to both portal manifests, without treating portal development tools as shipped dependencies', async () => {
    const p = await project()
    await p.owner('demo', '.', {})
    const parent = await p.owner('app', 'apps/app', { alias: 'portal:./vendor' })
    const portal = p.dependency(parent, 'alias', 'portal:./vendor', placeholder, {
      child: 'portal:./nested',
    })
    p.dependency(portal, 'child', 'portal:./nested', placeholder)
    await p.write('apps/app/vendor', {
      name: 'lib',
      version: '2.0.0',
      dependencies: { child: 'portal:./nested' },
      devDependencies: { tool: '1.0.0' },
    })
    await p.write('apps/app/vendor/nested', { name: 'child', version: '2.1.0' })
    await p.resolve()
    const dist = join(p.projectDir, 'dist')
    await mkdir(dist)
    await writeFile(join(dist, 'app.js'), code)
    await writeFile(
      join(dist, 'app.js.map'),
      JSON.stringify(
        sourceMap({
          sources: ['../apps/app/vendor/index.js', '../apps/app/vendor/nested/index.js'],
          mappings: 'AAAA,CCAA',
        }),
      ),
    )
    const args = [p.projectDir, '--workspace', 'app', '--format', 'json']
    const check = await cli(['analyze-build', ...args, '--sbom-format', 'both'])
    expect(check.code, check.err).toBe(0)
    const report: BuildAnalysis = JSON.parse(check.out)
    expect(
      report.inputs
        .filter((i) => i.provider === 'manifest' && i.sha256)
        .map((i) => i.path)
        .sort(),
    ).toEqual([
      'apps/app/package.json',
      'apps/app/vendor/nested/package.json',
      'apps/app/vendor/package.json',
    ])
    expect(report.components.map((c) => c.name).sort()).toEqual(['child', 'lib'])
    for (const component of report.components) {
      expect(component.state).toBe('ARTIFACT_CONFIRMED')
      expect(component.stages).toContain('DECLARED')
    }
    for (const format of ['cdx', 'spdx']) {
      const path = join(p.projectDir, '.cradle', 'build', `sbom.${format}.json`)
      const bom = JSON.parse(await readFile(path, 'utf8'))
      const validation = format === 'cdx' ? validateBom(bom, bom.specVersion) : validateSpdx(bom)
      expect(validation.errors).toEqual([])
      const verify = await cli([
        'verify-artifact',
        p.projectDir,
        '--format',
        'json',
        '--require-binding',
        '--sbom',
        path,
        '--require-confirmed',
        'pkg:npm/lib@2.0.0',
      ])
      expect(verify.code, verify.err || verify.out).toBe(0)
    }
  })

  it('leaves a shared source directory ambiguous between two separately bound portals', async () => {
    const p = await project()
    await p.owner('demo', '.', {})
    for (const [member, dir] of members.slice(1)) {
      const parent = await p.owner(member, dir, { shared: 'portal:../../shared' })
      p.dependency(parent, 'shared', 'portal:../../shared', placeholder)
    }
    await p.write('shared', { name: 'shared', version: '1.0.0' })
    await p.resolve()
    await mkdir(join(p.projectDir, 'dist'))
    await writeFile(join(p.projectDir, 'dist', 'app.js'), code)
    await writeFile(
      join(p.projectDir, 'dist', 'app.js.map'),
      JSON.stringify(sourceMap({ sources: ['../shared/index.js'] })),
    )
    const result = await cli(['analyze-build', p.projectDir, '--format', 'json'])
    expect(result.code, result.err).toBe(0)
    const report: BuildAnalysis = JSON.parse(result.out)
    expect(report.inputs.filter((i) => i.path === 'shared/package.json')).toHaveLength(1)
    const rows = report.components.filter((c) => c.name === 'shared')
    expect(rows).toHaveLength(2)
    expect(rows.every((c) => c.delivery === 'unknown')).toBe(true)
    expect(report.issues.some((i) => i.code === 'ambiguous-installation')).toBe(true)
  })

  it('rejects contradictions between a local descriptor and the resolved parent', async () => {
    const p = await project()
    const parent = await p.owner('demo', '.', { lib: 'file:./copied' })
    const child = p.dependency(parent, 'lib', 'file:./copied', '1.0.0')
    for (const record of Object.values(p.records))
      if (record.resolution === child) record.resolution = child.replace('demo%40', 'other%40')
    await expect(p.resolve()).rejects.toThrow('Conflicting Yarn locators')
  })

  it('rejects multiple workspace names at one location', async () => {
    const p = await project()
    await p.owner('one', '.', {})
    await p.owner('two', '.', {})
    await expect(p.resolve()).rejects.toThrow('Conflicting Yarn workspaces')
  })

  it('keeps a versionless portal without assigning a synthetic release', async () => {
    const p = await project()
    const parent = await p.owner('demo', '.', { lib: 'portal:./src' })
    p.dependency(parent, 'lib', 'portal:./src', placeholder)
    await p.write('src', { name: 'lib' })
    const graph = await p.resolve()
    expect(releases(graph)).toEqual(['pkg:npm/lib'])
    expect(graph.notes.map((n) => n.kind)).toContain('unidentified-component')
  })
  it.each([false, true])(
    'binds identical file ranges to their own issuer, reversed=%s',
    async (reverse) => {
      const p = await project()
      for (const [i, [name, dir]] of members.entries()) {
        const owner = await p.owner(name, dir, { lib: 'file:./copied' })
        const lib = p.dependency(owner, 'lib', 'file:./copied', `${i + 1}.0.0`, {
          leaf: 'file:./nested',
        })
        p.dependency(lib, 'leaf', 'file:./nested', `${i + 1}.1.0`)
      }
      const graph = await p.resolve(reverse)
      expect(releases(graph)).toHaveLength(6)
      for (const [member, version] of [
        ['@dept/alpha', '2'],
        ['@dept/beta', '3'],
      ] as const) {
        expect(releases(sliceWorkspace(graph, member))).toEqual([
          `pkg:npm/leaf@${version}.1.0`,
          `pkg:npm/lib@${version}.0.0`,
        ])
      }
      expect(graph.notes.filter((n) => n.kind === 'unresolved-dependency')).toEqual([])
    },
  )

  it('keeps distinct local instances at the same version and a registry package separate', async () => {
    const p = await project()
    await p.owner('demo', '.', { lib: '^1' })
    p.records['lib@npm:^1'] = { version: '1.0.0', resolution: 'lib@npm:1.0.0' }
    for (const [i, [name, dir]] of members.slice(1).entries()) {
      const parent = await p.owner(name, dir, { lib: 'file:./copied' })
      const lib = p.dependency(parent, 'lib', 'file:./copied', '1.0.0', { leaf: 'file:./nested' })
      p.dependency(lib, 'leaf', 'file:./nested', `${i + 1}.1.0`)
    }
    const graph = await p.resolve()
    const copies = graph.components.filter((c) => c.name === 'lib')
    expect(new Set(copies.map((c) => c.bomRef)).size).toBe(3)
    for (const [i, [name]] of members.slice(1).entries()) {
      expect(releases(sliceWorkspace(graph, name))).toEqual([
        `pkg:npm/leaf@${i + 1}.1.0`,
        'pkg:npm/lib@1.0.0',
      ])
    }
  })

  it('never borrows another workspace’s locator for an unresolved local dependency', async () => {
    const p = await project()
    await p.owner('demo', '.', {})
    const parent = await p.owner('a', 'apps/a', { lib: 'file:./copied' })
    await p.owner('b', 'apps/b', { lib: 'file:./copied' })
    p.dependency(parent, 'lib', 'file:./copied', '1.0.0')
    const graph = await p.resolve()
    expect(releases(sliceWorkspace(graph, 'a'))).toEqual(['pkg:npm/lib@1.0.0'])
    expect(releases(sliceWorkspace(graph, 'b'))).toEqual([])
    expect(sliceWorkspace(graph, 'b').notes).toContainEqual(
      expect.objectContaining({ kind: 'unresolved-dependency', subject: 'lib' }),
    )
  })

  it('uses the linked package manifest for portal identity, aliases, licences and nested portals', async () => {
    const p = await project()
    for (const [i, [name, dir]] of members.entries()) {
      const issuer = await p.owner(name, dir, { alias: 'portal:./vendor' })
      const lib = p.dependency(issuer, 'alias', 'portal:./vendor', placeholder, {
        child: 'portal:./nested',
      })
      p.dependency(lib, 'child', 'portal:./nested', placeholder)
      await p.write(`${dir}/vendor`, {
        name: '@local/lib',
        version: `${i + 1}.0.0`,
        license: 'MIT',
        dependencies: { child: 'portal:./nested' },
      })
      await p.write(`${dir}/vendor/nested`, { name: 'child', version: `${i + 1}.1.0` })
    }
    const graph = await p.resolve()
    expect(releases(graph)).toHaveLength(6)
    expect(graph.workspaces).toHaveLength(2)
    for (const [i, [name, dir]] of members.slice(1).entries()) {
      const slice = sliceWorkspace(graph, name)
      expect(releases(slice)).toEqual([
        `pkg:npm/%40local/lib@${i + 2}.0.0`,
        `pkg:npm/child@${i + 2}.1.0`,
      ])
      expect(slice.components.find((c) => c.name === '@local/lib')).toMatchObject({
        location: `${dir}/vendor`,
        localDirectory: `${dir}/vendor`,
        workspace: false,
        licenseUnknown: false,
      })
    }
  })

  it('does not turn unresolved portals or arbitrary links into a placeholder release', async () => {
    const p = await project()
    const outside = await scratch()
    await writeFile(
      join(outside, 'package.json'),
      JSON.stringify({ name: 'foreign', version: '8.0.0' }),
    )
    await symlink(outside, join(p.projectDir, 'outside'), 'junction')
    const deps = {
      absent: 'portal:./absent',
      bad: 'portal:./outside',
      link: 'link:./folder',
      escape: 'portal:../escape',
    }
    const issuer = await p.owner('demo', '.', deps)
    for (const [name, range] of Object.entries(deps)) p.dependency(issuer, name, range, placeholder)
    const graph = await p.resolve()
    expect(releases(graph)).toEqual([])
    expect(graph.notes.map((n) => n.subject).sort()).toEqual(Object.keys(deps).sort())
  })
})

describe('Berry node-modules file copies', () => {
  const pkg = { name: '@vendor/source', version: '2.0.0', license: 'MIT' }
  const install = 'node_modules/ui'
  const state = 'node_modules/.yarn-state.yml'
  async function fixture() {
    const p = await project()
    const owner = await p.owner('demo', '.', { ui: 'file:./source' })
    const locator = p.dependency(owner, 'ui', 'file:./source', pkg.version)
    await p.write('source', pkg)
    await p.write(install, pkg)
    const writeState = async (data: Record<string, unknown>, version = 1) =>
      writeFile(
        join(p.projectDir, state),
        stringify({ __metadata: { version }, ...data }, { lineWidth: 0 }),
      )
    const records = { [locator]: { locations: [install] } }
    await writeState(records)
    const dist = join(p.projectDir, 'dist')
    await mkdir(dist)
    await writeFile(join(dist, 'app.js'), code)
    await writeFile(
      join(dist, 'app.js.map'),
      JSON.stringify(sourceMap({ sources: ['../node_modules/ui/main.js'] })),
    )
    async function analyze(extra: string[] = []) {
      const result = await cli(['analyze-build', p.projectDir, '--format', 'json', ...extra])
      expect(result.code, result.err).toBe(0)
      return JSON.parse(result.out) as BuildAnalysis
    }
    return { ...p, recordsInState: records, locator, writeState, analyze }
  }

  it.each([
    ['stage', 'single', 1],
    ['stage/node_modules', 'single', 1],
    ['stage/node_modules/ui', 'single', 1],
    ['stage', 'other release present', 1],
    ['stage', 'same release twice', 0],
    ['stage', 'different version', 0],
    ['stage', 'different name', 0],
    ['stage', 'empty', 0],
  ] as const)(
    'uses the shipped manifest and payload in %s with %s',
    async (directory, variation, confirmed) => {
      const p = await fixture()
      const local = { ...pkg, name: 'ui' }
      await p.write('source', local)
      if (variation === 'other release present' || variation === 'same release twice') {
        const owner = await p.owner('client', 'apps/client', { ui: 'file:./source' })
        p.dependency(
          owner,
          'ui',
          'file:./source',
          variation === 'other release present' ? '3.0.0' : pkg.version,
        )
      }
      await p.write(install, {
        ...local,
        ...(variation === 'different version' && { version: '9.0.0' }),
        ...(variation === 'different name' && { name: 'other' }),
      })
      if (variation !== 'empty')
        await writeFile(join(p.projectDir, install, 'index.js'), 'module.exports = 123')
      await mkdir(join(p.projectDir, 'stage'))
      await rename(join(p.projectDir, 'node_modules'), join(p.projectDir, 'stage/node_modules'))
      await p.resolve()
      const report = await p.analyze(['--artifact', directory])
      const delivered = report.components.filter((c) => c.delivery === 'confirmed')
      expect(delivered).toHaveLength(confirmed)
      if (confirmed) expect(delivered[0]).toMatchObject({ name: 'ui', version: pkg.version })
      const verify = await cli([
        'verify-artifact',
        p.projectDir,
        '--artifact',
        directory,
        '--sbom',
        '.cradle/build/sbom.cdx.json',
        '--require-binding',
      ])
      expect(verify.code, verify.err || verify.out).toBe(0)
    },
  )

  it('can resolve a captured lockfile when the installation has since disappeared', async () => {
    const p = await fixture()
    await p.resolve()
    const graph = await resolveYarnTree(
      'yarn-berry',
      { projectDir: join(p.projectDir, 'missing'), includeDev: true },
      {
        raw: await readFile(join(p.projectDir, 'yarn.lock'), 'utf8'),
        lockfile: 'yarn.lock',
        manifest: { name: 'demo', version: '4.0.0', dependencies: { ui: 'file:./source' } },
        member: async () => undefined,
      },
    )
    expect(releases(graph)).toEqual(['pkg:npm/ui@2.0.0'])
    expect(graph.components[0]?.localLinks).toBeUndefined()
  })

  it.each([false, true])(
    'checks mapped bytes against all verified Yarn copies, conflicting=%s',
    async (conflicting) => {
      const p = await fixture()
      const second = 'apps/client/node_modules/ui'
      const other = { ...pkg, version: '3.0.0' }
      const owner = await p.owner('client', 'apps/client', { ui: 'file:./source' })
      const locator = p.dependency(owner, 'ui', 'file:./source', '3.0.0')
      await p.write('apps/client/source', other)
      await p.write(second, other)
      await p.writeState({ ...p.recordsInState, [locator]: { locations: [second] } })
      const one = 'export const a=1;'
      const two = 'export const a=2;'
      await writeFile(join(p.projectDir, install, 'main.js'), one)
      await writeFile(join(p.projectDir, second, 'main.js'), two)
      await writeFile(
        join(p.projectDir, 'dist', 'app.js.map'),
        JSON.stringify(
          sourceMap({
            sources: ['../node_modules/ui/main.js'],
            sourcesContent: [conflicting ? two : one],
          }),
        ),
      )
      await p.resolve()
      const report = await p.analyze(['--match-sources'])
      const row = report.components.find((c) => c.name === pkg.name && c.version === pkg.version)
      expect(row?.delivery).toBe(conflicting ? 'unknown' : 'confirmed')
      expect(report.issues.some((i) => i.code === 'source-version-conflict')).toBe(conflicting)
      expect(report.components.find((c) => c.version === other.version)?.delivery).toBe('unknown')
      const inputs = report.inputs.filter((i) => i.provider === 'installation').map((i) => i.path)
      expect(inputs).toContain(`${second}/main.js`)
      expect(inputs).toContain(`${install}/main.js`)
      expect(new Set(inputs).size).toBe(inputs.length)
      const verify = await cli([
        'verify-artifact',
        p.projectDir,
        '--sbom',
        '.cradle/build/sbom.cdx.json',
        '--require-binding',
      ])
      expect(verify.code, verify.err || verify.out).toBe(0)
    },
  )

  it('preserves independent installed evidence without attributing a conflicting declaration to it', async () => {
    const p = await fixture()
    const target = p.records[p.locator.replace('#./source::hash=ab4321&', '::')]
    if (!target) throw Error('Missing local dependency fixture.')
    target.resolution = p.locator.replace('file:./source#./source', 'file:./elsewhere#./elsewhere')
    await p.writeState({ [target.resolution]: { locations: [install] } })
    await p.write('elsewhere', pkg)
    await p.resolve()
    const report = await p.analyze()
    const copy = report.components.find((c) => c.name === pkg.name)
    expect(copy?.delivery).toBe('confirmed')
    expect(copy?.stages).not.toContain('DECLARED')
    expect(copy?.conflicts).toHaveLength(1)
    expect(report.issues.some((i) => i.code === 'declaration-mismatch')).toBe(true)
  })

  it('accepts multiple identical verified slots and drops the binding when their manifests diverge', async () => {
    const p = await fixture()
    const alternate = 'apps/client/node_modules/ui'
    await p.write(alternate, pkg)
    await p.writeState({ [p.locator]: { locations: [install, alternate] } })
    const graph = await p.resolve()
    expect(graph.components[0]?.localLinks).toEqual([alternate, install])
    await p.write(alternate, { ...pkg, license: 'Apache-2.0' })
    expect((await p.resolve()).components[0]?.localLinks).toBeUndefined()
  })

  it.each(['invalid state', 'invalid manifest', 'oversized manifest', 'too many slots'])(
    'ignores supplementary evidence with %s',
    async (variation) => {
      const p = await fixture()
      if (variation === 'invalid state') await writeFile(join(p.projectDir, state), '!!int 4')
      else if (variation === 'too many slots')
        await p.writeState({
          [p.locator]: {
            locations: Array.from({ length: 4096 }, (_, i) => `apps/${i}/node_modules/ui`),
          },
        })
      else
        await writeFile(
          join(p.projectDir, install, 'package.json'),
          variation === 'invalid manifest' ? '{"name":' : Buffer.alloc(4 * 1024 * 1024 + 1),
        )
      const graph = await p.resolve()
      expect(graph.components[0]?.localLinks).toBeUndefined()
    },
  )

  it('uses the installed name at the exact locator and records all supporting inputs', async () => {
    const p = await fixture()
    const graph = await p.resolve()
    expect(releases(graph)).toEqual(['pkg:npm/%40vendor/source@2.0.0'])
    expect(graph.components[0]).toMatchObject({
      localDirectory: 'source',
      localLinks: [install],
      licenseUnknown: false,
    })
    for (const flags of [[], ['--match-sources']]) {
      const report = await p.analyze(flags)
      expect(report.components).toHaveLength(1)
      expect(report.components[0]).toMatchObject({ name: pkg.name, state: 'ARTIFACT_CONFIRMED' })
      const paths = report.inputs
        .filter((i) => i.provider === 'installation' && i.sha256)
        .map((i) => i.path)
        .sort()
      expect(paths).toEqual([state, 'node_modules/ui/package.json', 'source/package.json'])
      const verify = await cli([
        'verify-artifact',
        p.projectDir,
        '--sbom',
        '.cradle/build/sbom.cdx.json',
        '--require-binding',
        '--require-confirmed',
        'pkg:npm/%40vendor/source@2.0.0',
      ])
      expect(verify.code, verify.err || verify.out).toBe(0)
    }
  })

  it.each([
    'missing',
    'other locator',
    'other release',
    'source renamed',
    'installed renamed',
    'duplicate slot',
    'outside',
    'different name',
    'unsupported',
    'malformed',
    'link',
  ] as const)('does not confirm a copy from %s', async (variation) => {
    const p = await fixture()
    const path = join(p.projectDir, state)
    switch (variation) {
      case 'missing':
        await rm(path)
        break
      case 'other locator':
        await p.writeState({ [p.locator.replace('ab4321', '123abc')]: { locations: [install] } })
        break
      case 'other release':
        await p.write(install, { ...pkg, version: '3.0.0' })
        break
      case 'source renamed':
        await p.write('source', { ...pkg, name: 'new-source' })
        break
      case 'installed renamed':
        await p.write(install, { ...pkg, name: 'new-installation' })
        break
      case 'duplicate slot':
        await p.writeState({ ...p.recordsInState, 'ui@npm:3.0.0': { locations: [install] } })
        break
      case 'outside':
        await p.writeState({ [p.locator]: { locations: ['../node_modules/ui'] } })
        break
      case 'different name':
        await p.writeState({ [p.locator]: { locations: ['node_modules/foreign'] } })
        break
      case 'unsupported':
        await p.writeState(p.recordsInState, 2)
        break
      case 'malformed':
        await writeFile(path, 'x: [')
        break
      case 'link':
        await rm(join(p.projectDir, install), { recursive: true })
        await symlink(join(p.projectDir, 'source'), join(p.projectDir, install), 'junction')
        break
    }
    const graph = await p.resolve()
    expect(graph.components[0]?.localLinks).toBeUndefined()
    const report = await p.analyze()
    expect(report.components.map((c) => c.delivery)).toEqual(['unknown'])
    expect(report.issues.some((i) => i.code === 'unmatched-installation')).toBe(true)
  })
})
