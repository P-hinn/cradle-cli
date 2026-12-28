import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  analyzeBuild,
  buildBom,
  buildSpdx,
  type DependencyGraph,
  readSbom,
  resolvePnpm,
  sbomQuality,
  sliceWorkspace,
} from '../../src/index.js'
import { cli, scratch } from '../support/cli.js'
import { validateBom, validateSpdx } from '../support/schema.js'

const write = (dir: string, file: string, value: unknown) =>
  writeFile(join(dir, file), JSON.stringify(value))
const version = '8.8.8'
const directory = 'packages/local'
const slot = 'node_modules/.pnpm/ms@file+packages+local/node_modules/ms'
const patch = `2.1.3(patch_hash=${'a'.repeat(64)})`
const debug = 'pkg:npm/debug@4.3.7'

// Minimal shapes from pnpm 10.18.0. The override of debug > ms belongs to a
// snapshot and is relative to the lockfile. Importer links are owner-relative.
async function setup(
  target: string,
  { optional = false, dev = false, direct = false, patchPeer = false, local = true } = {},
) {
  const projectDir = await scratch()
  const file = target.startsWith('file:')
  const link = target.startsWith('link:')
  const group = dev ? 'devDependencies' : 'dependencies'
  const source = { name: 'ms', version, license: 'MIT', dependencies: { child: '1.0.0' } }
  const api = {
    name: 'api',
    version: '1.0.0',
    [group]: { debug: '4.3.7', ...(direct ? { ms: 'file:../../packages/local' } : {}) },
  }
  await write(projectDir, 'package.json', { name: 'project', version: '1.0.0' })
  for (const dir of ['apps/api', 'apps/web', directory, slot])
    await mkdir(join(projectDir, dir), { recursive: true })
  await write(projectDir, 'apps/api/package.json', api)
  await write(projectDir, 'apps/web/package.json', { name: 'web', version: '1.0.0' })
  await write(projectDir, `${directory}/package.json`, source)
  await write(projectDir, `${slot}/package.json`, { ...source, license: 'ISC' })
  const pkg = file ? { resolution: { directory, type: 'directory' } } : {}
  const suffix = patchPeer ? `(ms@${target})` : ''
  await write(projectDir, 'pnpm-lock.yaml', {
    lockfileVersion: '9.0',
    importers: {
      '.': {},
      'apps/api': {
        [group]: {
          debug: { specifier: '4.3.7', version: `4.3.7${suffix}` },
          ...(direct ? { ms: { specifier: 'file:../../packages/local', version: target } } : {}),
        },
      },
      'apps/web': {},
      ...(local
        ? { [directory]: { dependencies: { child: { specifier: '1.0.0', version: '1.0.0' } } } }
        : {}),
    },
    packages: {
      'debug@4.3.7': {},
      'child@1.0.0': {},
      ...(link ? {} : { [`ms@${target.split('(')[0]}`]: pkg }),
    },
    snapshots: {
      [`debug@4.3.7${suffix}`]: {
        [optional ? 'optionalDependencies' : 'dependencies']: { ms: target },
      },
      'child@1.0.0': {},
      ...(link ? {} : { [`ms@${target}`]: file ? { dependencies: { child: '1.0.0' } } : {} }),
    },
  })
  const graph = await resolvePnpm({ projectDir, includeDev: true })
  return { projectDir, graph, api }
}

function analyze(graph: DependencyGraph, sources: string[], manifest?: { name: string }) {
  return analyzeBuild({
    graph,
    lockfile: 'pnpm-lock.yaml',
    directory: 'dist',
    manifests: manifest ? [{ path: 'apps/api/package.json', manifest }] : [],
    artifacts: [
      { path: 'app.js', content: 'abcd\n//# sourceMappingURL=app.js.map' },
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
}

describe('pnpm overrides', () => {
  it.each([false, true])(
    'follows a snapshot link to a workspace with optional=%s',
    async (optional) => {
      const { graph } = await setup('link:packages/local', { optional })
      const slice = sliceWorkspace(graph, 'api')
      expect(slice.edges.get(debug)).toEqual(['pkg:npm/ms@8.8.8'])
      expect(slice.edges.get('pkg:npm/ms@8.8.8')).toEqual(['pkg:npm/child@1.0.0'])
      expect(slice.components.find((c) => c.name === 'ms')?.workspace).toBe(true)
      expect(slice.notes).toEqual([])
      expect(sliceWorkspace(graph, 'web').components).toHaveLength(0)
    },
  )

  it('scopes an unresolved snapshot link to its requester and keeps delivery open', async () => {
    const { graph, projectDir } = await setup('link:packages/missing')
    const api = sliceWorkspace(graph, 'api')
    expect(api.notes).toMatchObject([{ kind: 'local-dependency', subject: 'ms' }])
    expect(sliceWorkspace(graph, 'web').notes).toEqual([])
    expect(api.components.map((c) => c.name)).toEqual(['debug'])
    expect(analyze(api, []).issues.some((i) => i.code === 'local-dependency')).toBe(true)
    const result = await cli([
      'check',
      projectDir,
      '--offline',
      '--workspace',
      'api',
      '--require-complete',
    ])
    expect(result.code).toBe(2)
    expect(result.err).toContain('debug@4.3.7 links to ms outside this workspace')
  })

  it('does not silently invent a workspace from a local directory outside the importer set', async () => {
    const { projectDir, graph } = await setup('link:packages/local', { local: false, dev: true })
    expect(sliceWorkspace(graph, 'api').notes).toMatchObject([
      { kind: 'local-dependency', subject: 'ms' },
    ])
    expect(sliceWorkspace(graph, 'web').notes).toEqual([])
    const production = await resolvePnpm({ projectDir, includeDev: false })
    expect(production.notes).toEqual([])
  })

  it.each([false, true])(
    'keeps the file copy and the workspace separate with direct=%s',
    async (direct) => {
      const { graph, projectDir, api } = await setup('file:packages/local', { direct })
      const copies = graph.components.filter((c) => c.name === 'ms')
      expect(copies).toHaveLength(2)
      expect(new Set(copies.map((c) => c.bomRef)).size).toBe(2)
      const stored = copies.find((c) => !c.workspace)
      const member = copies.find((c) => c.workspace)
      expect(graph.edges.get(debug)).toEqual([stored?.bomRef])
      expect(stored?.licenses).toEqual([{ kind: 'id', id: 'ISC' }])
      expect(member?.licenses).toEqual([{ kind: 'id', id: 'MIT' }])
      const selected = sliceWorkspace(graph, 'api')
      expect(selected.components.filter((c) => c.name === 'ms')).toEqual([
        expect.objectContaining({ workspace: false }),
      ])
      expect(sliceWorkspace(graph, 'ms').notes).toEqual([])
      const analysis = analyze(graph, [`../${slot}/index.js`, '../packages/local/index.js'], api)
      expect(analysis.issues).toEqual([])
      expect(analysis.summary.confirmed).toBe(2)
      const options = {
        timestamp: '2026-12-28T00:00:00Z',
        serialNumber: 'urn:uuid:11111111-2222-4333-8444-555555555555',
        build: { analysis, confirmedOnly: false },
      }
      const cdx = buildBom(graph, { ...options, specVersion: '1.6' }),
        spdx = buildSpdx(graph, options)
      expect(validateBom(cdx, '1.6').errors).toEqual([])
      expect(validateSpdx(spdx).errors).toEqual([])
      for (const doc of [cdx, spdx]) {
        const raw = JSON.stringify(doc)
        const imported = readSbom(raw, { projectDir, path: 'result' })
        expect(imported.components.filter((c) => c.name === 'ms')).toHaveLength(2)
        expect(sbomQuality(raw, analysis).comparison?.inventoryMatches).toBe(true)
      }
    },
  )

  it.each([false, true])(
    'reports the patched release only, including nested peer contexts=%s',
    async (patchPeer) => {
      const { graph } = await setup(patch, { patchPeer })
      expect(graph.notes).toMatchObject([{ kind: 'patched-dependency', subject: 'ms@2.1.3' }])
      expect(sliceWorkspace(graph, 'api').notes).toEqual(graph.notes)
      expect(sliceWorkspace(graph, 'web').notes).toEqual([])
      const path = `../node_modules/.pnpm/ms@2.1.3_patch_hash=${'a'.repeat(64)}/node_modules/ms/index.js`
      const good = analyze(graph, [path])
      expect(good.summary.confirmed).toBe(1)
      const copy = good.components.find((c) => c.delivery === 'confirmed')
      expect(copy?.uncertainties).toContain(graph.notes[0]?.message)
      expect(
        good.components.find((c) => c.location === directory)?.uncertainties ?? [],
      ).not.toContain(graph.notes[0]?.message)
      const stale = analyze(graph, [path.replace('=a', '=b')])
      expect(stale.summary.confirmed).toBe(0)
      expect(stale.issues.map((i) => i.code)).toContain('unmatched-installation')
    },
  )

  it('does not silently substitute the only recorded patch for a different requested patch', async () => {
    const { projectDir } = await setup(patch)
    const lock = JSON.parse(await readFile(join(projectDir, 'pnpm-lock.yaml'), 'utf8'))
    lock.snapshots['debug@4.3.7'].dependencies.ms = patch.replace('=a', '=b')
    await write(projectDir, 'pnpm-lock.yaml', lock)
    const graph = await resolvePnpm({ projectDir, includeDev: false })
    const member = sliceWorkspace(graph, 'api')
    expect(member.notes).toMatchObject([{ kind: 'unresolved-dependency', subject: 'ms' }])
    expect(member.edges.get(debug)).toEqual([])
    expect(sliceWorkspace(graph, 'web').notes).toEqual([])
  })
})
