import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { analyzeBuild } from '../../src/core/build/analyze.js'
import { parseBuildAnalysis } from '../../src/core/build/document.js'
import { sbomQuality } from '../../src/core/build/quality.js'
import { resolveNpm } from '../../src/core/resolve/npm.js'
import { resolvePnpm } from '../../src/core/resolve/pnpm.js'
import { sliceWorkspace } from '../../src/core/resolve/workspace.js'
import { resolveYarn } from '../../src/core/resolve/yarn.js'
import { buildBom } from '../../src/core/sbom/cyclonedx.js'
import { readSbom } from '../../src/core/sbom/read.js'
import { buildSpdx } from '../../src/core/sbom/spdx.js'
import { code, sourceMap } from '../build/support.js'
import { cli, scratch } from '../support/cli.js'
import { copyProject, fixture } from '../support/fixtures.js'
import { fakeOsv } from '../support/osv.js'
import { validateBom, validateSpdx } from '../support/schema.js'

// npm 11 omits both the workspace name (same as its directory) and version.
async function npmProject() {
  const projectDir = await scratch()
  const root = { name: 'monorepo', version: '1.0.0', workspaces: ['packages/*'] }
  const dependencies = { ms: '2.1.3' }
  await mkdir(join(projectDir, 'packages/api'), { recursive: true })
  const files = {
    'package.json': root,
    'packages/api/package.json': { name: 'api', private: true, dependencies },
    'package-lock.json': {
      lockfileVersion: 3,
      packages: {
        '': root,
        'node_modules/api': { link: true, resolved: 'packages/api' },
        'packages/api': { dependencies },
        'node_modules/ms': { version: '2.1.3', license: 'MIT' },
      },
    },
  }
  for (const [file, value] of Object.entries(files))
    await writeFile(join(projectDir, file), JSON.stringify(value))
  return projectDir
}

describe('products without a release version', () => {
  it.each(['missing', 'explicit', 'lockfile'] as const)(
    'distinguishes a %s project version across the API, CLI and both SBOM formats',
    async (source) => {
      const projectDir = await scratch()
      const absent = source === 'missing'
      const version = absent ? '' : '0.0.0'
      const manifest = {
        name: 'app',
        ...(source === 'explicit' ? { version } : {}),
        dependencies: { ms: '2.1.3' },
      }
      const root = source === 'lockfile' ? { ...manifest, version } : manifest
      await writeFile(join(projectDir, 'package.json'), JSON.stringify(manifest))
      await writeFile(
        join(projectDir, 'package-lock.json'),
        JSON.stringify({
          lockfileVersion: 3,
          packages: { '': root, 'node_modules/ms': { version: '2.1.3' } },
        }),
      )
      const graph = await resolveNpm({ projectDir, includeDev: false })
      expect(graph.root.version).toBe('0.0.0')
      expect(graph.root.versionMissing).toBe(absent ? true : undefined)
      expect(graph.root.purl).toBe(absent ? 'pkg:npm/app' : 'pkg:npm/app@0.0.0')
      const input = {
        graph,
        directory: 'dist',
        artifacts: [{ path: 'app.js', content: 'const x = 1' }],
        lockfile: 'package-lock.json',
      }
      const analysis = analyzeBuild(input)
      expect(analysis.project).toEqual({ name: 'app', version })
      const options = {
        timestamp: '2026-12-27T00:00:00Z',
        serialNumber: 'urn:uuid:11111111-2222-4333-8444-555555555555',
        build: { analysis },
      }
      const cdx = buildBom(graph, { ...options, specVersion: '1.6' })
      const spdx = buildSpdx(graph, options)
      expect(validateBom(cdx, '1.6').errors).toEqual([])
      expect(validateSpdx(spdx).errors).toEqual([])
      expect(cdx.metadata.component.version).toBe(version)
      expect(spdx.packages[0]?.versionInfo).toBe(version || undefined)
      for (const doc of [cdx, spdx]) {
        const raw = JSON.stringify(doc)
        const review = sbomQuality(raw, analysis)
        expect(review.project.version).toBe(version)
        expect(review.comparison).toMatchObject({ projectMatches: true, inventoryMatches: true })
      }
      const result = await cli(['scan', projectDir, '--offline', '--sbom-format', 'both'])
      expect(result.code, result.err).toBe(0)
      const load = async (name: string) =>
        JSON.parse(await readFile(join(projectDir, '.cradle', name), 'utf8'))
      expect((await load('findings.json')).project.version).toBe(version)
      expect((await load('sbom.cdx.json')).metadata.component.version).toBe(version)
      expect((await load('sbom.spdx.json')).packages[0].versionInfo).toBe(version || undefined)
    },
  )

  it.each(['cdx', 'spdx'])(
    'preserves a missing product version from an external %s source',
    async (format) => {
      const projectDir = await scratch()
      const doc =
        format === 'cdx'
          ? { bomFormat: 'CycloneDX', metadata: { component: { name: 'app' } } }
          : {
              spdxVersion: 'SPDX-2.3',
              documentDescribes: ['root'],
              packages: [{ SPDXID: 'root', name: 'app' }],
            }
      const file = join(projectDir, 'source.json')
      await writeFile(file, JSON.stringify(doc))
      const result = await cli([
        'scan',
        projectDir,
        '--offline',
        '--from-sbom',
        file,
        '--sbom-format',
        'both',
      ])
      expect(result.code, result.err).toBe(0)
      for (const name of ['sbom.cdx.json', 'sbom.spdx.json']) {
        const raw = await readFile(join(projectDir, '.cradle', name), 'utf8')
        expect(readSbom(raw, { projectDir, path: name }).root.version).toBe('')
      }
    },
  )
})

describe('workspaces without a release version', () => {
  it('retains the dependency path and only submits versioned packages to OSV', async () => {
    const projectDir = await npmProject()
    const graph = await resolveNpm({ projectDir, includeDev: false })
    expect(graph.edges.get('pkg:npm/api')).toEqual(['pkg:npm/ms@2.1.3'])
    expect(graph.notes).toMatchObject([{ kind: 'unidentified-component', subject: 'api' }])
    const server = fakeOsv()
    const result = await cli(['scan', projectDir, '--output-dir', join(projectDir, 'out')], server)
    expect(result.code, result.err).toBe(0)
    expect(server.batchBodies).toEqual([
      { queries: [{ package: { name: 'ms', ecosystem: 'npm' }, version: '2.1.3' }] },
    ])
  })

  it.each(['pnpm', 'yarn-classic', 'yarn-berry'] as const)(
    'uses no placeholder release for %s members',
    async (manager) => {
      const projectDir = await scratch()
      const pnpm = manager === 'pnpm'
      await copyProject(
        fixture(pnpm ? '../corpus/pnpm-workspace' : `${manager}-workspaces`),
        projectDir,
      )
      const path = join(
        projectDir,
        pnpm ? 'packages/api/package.json' : 'packages/app/package.json',
      )
      const manifest = JSON.parse(await readFile(path, 'utf8'))
      delete manifest.version
      await writeFile(path, JSON.stringify(manifest))
      const options = { projectDir, includeDev: false }
      const graph =
        manager === 'pnpm' ? await resolvePnpm(options) : await resolveYarn(manager, options)
      const member = sliceWorkspace(graph, manifest.name)
      expect(member.root.version).toBe('')
      expect(member.root.purl).not.toContain('@0.0.0')
      expect(member.components.length).toBeGreaterThan(1)
      expect(member.notes).toEqual([])
      expect(graph.notes).toMatchObject([
        { kind: 'unidentified-component', subject: manifest.name },
      ])
    },
  )

  it.each([false, true])(
    'preserves the graph, notes and inventory binding, sliced=%s',
    async (sliced) => {
      const projectDir = await npmProject()
      const whole = await resolveNpm({ projectDir, includeDev: false })
      const graph = sliced ? sliceWorkspace(whole, 'api') : whole
      const analysis = analyzeBuild({
        graph,
        directory: 'dist',
        artifacts: [
          { path: 'app.js', content: code },
          {
            path: 'app.js.map',
            content: JSON.stringify(
              sourceMap({
                sources: ['../packages/api/index.js', '../node_modules/ms/index.js'],
                mappings: 'AAAA,CCAA',
              }),
            ),
          },
        ],
      })
      expect(parseBuildAnalysis(JSON.stringify(analysis))).toEqual(analysis)
      if (!sliced) {
        const api = analysis.components.find((c) => c.name === 'api')
        expect(api).toMatchObject({ version: null, delivery: 'unknown', state: 'UNKNOWN' })
        expect(api?.evidence.some((e) => e.signal === 'mapped')).toBe(true)
        expect(analysis.issues).toContainEqual(
          expect.objectContaining({ code: 'unidentified-component' }),
        )
      }
      expect(analysis.components.find((c) => c.name === 'ms')?.delivery).toBe('confirmed')
      const options = {
        timestamp: '2026-12-27T00:00:00Z',
        serialNumber: 'urn:uuid:11111111-2222-4333-8444-555555555555',
        build: { analysis },
      }
      const cdx = (specVersion: '1.6' | '1.7') => {
        const bom = buildBom(graph, { ...options, specVersion })
        expect(validateBom(bom, specVersion).errors).toEqual([])
        return bom
      }
      const spdx = buildSpdx(graph, options)
      expect(validateSpdx(spdx).errors).toEqual([])
      for (const doc of [cdx('1.6'), cdx('1.7'), spdx]) {
        const raw = JSON.stringify(doc)
        const imported = readSbom(raw, { path: 'result', projectDir })
        expect(imported.root.version).toBe(graph.root.version)
        expect(imported.notes).toEqual(graph.notes)
        const member = sliced ? imported : sliceWorkspace(imported, 'api')
        expect(member.components).toMatchObject([{ name: 'ms', version: '2.1.3', direct: true }])
        const quality = sbomQuality(raw, analysis)
        expect(quality.counts).toMatchObject({ identified: 1, unidentified: sliced ? 0 : 1 })
        expect(quality.comparison).toMatchObject({
          binding: 'match',
          projectMatches: true,
          inventoryMatches: true,
        })
      }
    },
  )
})
