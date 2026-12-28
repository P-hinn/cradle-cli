import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { workspaceSelector } from '../../src/core/resolve/workspace.js'
import {
  buildBom,
  buildGraph,
  buildSpdx,
  type DependencyGraph,
  type RawPackage,
  readSbom,
  resolveNpm,
  resolvePnpm,
  resolveYarn,
  sliceWorkspace,
} from '../../src/index.js'
import { cli, scratch } from '../support/cli.js'
import { validateBom, validateSpdx } from '../support/schema.js'

const options = {
  timestamp: '2026-12-28T00:00:00Z',
  serialNumber: 'urn:uuid:11111111-2222-4333-8444-555555555555',
  specVersion: '1.6' as const,
}
const managers = ['npm', 'pnpm', 'yarn-classic', 'yarn-berry'] as const
const groups = {
  extra: 'optionalDependencies',
  normal: 'dependencies',
  tools: 'devDependencies',
} as const

async function shared(manager: (typeof managers)[number]) {
  const projectDir = await scratch()
  const write = (file: string, value: unknown) =>
    writeFile(join(projectDir, file), typeof value === 'string' ? value : JSON.stringify(value))
  const root = { name: 'repo', private: true, workspaces: ['packages/*'] }
  await write('package.json', root)
  const packages: Record<string, unknown> = {
    '': root,
    'node_modules/lib': { version: '2.0.0' },
  }
  const importers: Record<string, unknown> = { '.': {} }
  let berry =
    '__metadata:\n  version: 8\n\n"lib@npm:2.0.0":\n  version: 2.0.0\n  resolution: "lib@npm:2.0.0"\n'
  for (const [name, field] of Object.entries(groups)) {
    const path = `packages/${name}`
    const manifest = { name, version: '1.0.0', [field]: { lib: '2.0.0' } }
    await mkdir(join(projectDir, path), { recursive: true })
    await write(`${path}/package.json`, manifest)
    packages[path] = manifest
    packages[`node_modules/${name}`] = { link: true, resolved: path }
    importers[path] = { [field]: { lib: { specifier: '2.0.0', version: '2.0.0' } } }
    berry += `\n"${name}@workspace:${path}":\n  version: 0.0.0-use.local\n  resolution: "${name}@workspace:${path}"\n`
  }
  const select = { projectDir, includeDev: true }
  if (manager === 'npm') {
    await write('package-lock.json', { lockfileVersion: 3, packages })
    return resolveNpm(select)
  }
  if (manager === 'pnpm') {
    const lib = { 'lib@2.0.0': {} }
    await write('pnpm-lock.yaml', {
      lockfileVersion: '9.0',
      importers,
      packages: lib,
      snapshots: lib,
    })
    return resolvePnpm(select)
  }
  await write(
    'yarn.lock',
    manager === 'yarn-berry' ? berry : '# yarn lockfile v1\n\nlib@2.0.0:\n  version "2.0.0"\n',
  )
  return resolveYarn(manager, select)
}

const library = (graph: DependencyGraph) => graph.components.find((c) => c.name === 'lib')
const scope = (graph: DependencyGraph) =>
  buildBom(graph, options).components.find((c) => c.name === 'lib')?.scope
const imported = (doc: unknown) =>
  readSbom(JSON.stringify(doc), { projectDir: '/checkout', path: 'report.json' })

describe('a shared library can play different roles in the same repository', () => {
  it('keeps declaration order and omits siblings’ dev edges in large batches', () => {
    const packages = new Map<string, RawPackage>()
    const rootProd = new Map<string, string>()
    packages.set('lib', { name: 'lib', key: 'lib', version: '2.0.0', dependencies: new Map() })
    for (let i = 0; i < 40; i++) {
      const key = `member-${i}`
      const member: RawPackage = {
        name: key,
        key,
        version: '1.0.0',
        dependencies: new Map(),
        workspace: true,
      }
      if (i % 3 === 2) member.devDependencies = new Map([['lib', 'lib']])
      else {
        member.dependencies.set('lib', 'lib')
        if (i % 3 === 0) member.optional = new Set(['lib'])
      }
      if (i === 1) {
        member.dependencies.set('member-0', 'member-0')
        member.dependencies.set('member-2', 'member-2')
      }
      packages.set(key, member)
      rootProd.set(key, key)
    }
    const graph = buildGraph({
      projectDir: '/checkout',
      packageManager: 'npm',
      manifest: { name: 'repo' },
      rootProd,
      rootDev: new Map(),
      packages,
      includeDev: true,
    })
    const batch = workspaceSelector(graph, true)
    for (const name of graph.workspaces) {
      const view = batch(name).graph
      expect(view).toEqual(sliceWorkspace(graph, name))
      if (name === 'member-1') {
        expect(library(view)?.kinds).toEqual(['optional', 'workspace'])
        expect(library(view)?.incomingKinds).toEqual([
          { from: 'pkg:npm/member-0@1.0.0', kind: 'optional' },
          { from: 'pkg:npm/member-1@1.0.0', kind: 'workspace' },
        ])
      }
    }
  })
  it.each(managers)('retains the declaring workspace for %s', async (manager) => {
    const graph = await shared(manager)
    expect(library(graph)?.kinds).toEqual(['dev', 'optional', 'workspace'])
    for (const [name, kind] of [
      ['extra', 'optional'],
      ['normal', 'workspace'],
      ['tools', 'dev'],
    ] as const) {
      const member = sliceWorkspace(graph, name)
      expect(library(member)).toMatchObject({ dev: kind === 'dev', direct: true, kinds: [kind] })
      expect(scope(member)).toBe(kind === 'optional' ? 'optional' : 'required')
    }
    expect(scope(graph)).toBe('required')
    expect(library(graph)?.kinds).toEqual(['dev', 'optional', 'workspace'])
  })

  it.each(managers)('keeps the optional edge in %s CLI output', async (manager) => {
    const { projectDir } = await shared(manager)
    const result = await cli([
      'scan',
      projectDir,
      '--offline',
      '--workspace',
      'extra',
      '--include-dev',
      '--sbom-format',
      'both',
    ])
    expect(result.code, result.err).toBe(0)
    for (const format of ['cdx', 'spdx']) {
      const path = join(projectDir, 'packages/extra/.cradle', `sbom.${format}.json`)
      const graph = readSbom(await readFile(path, 'utf8'), { projectDir, path })
      expect(library(graph)).toMatchObject({ kinds: ['optional'], direct: true })
      expect(scope(graph)).toBe('optional')
    }
  })

  it.each(['1.6', '1.7', 'SPDX'] as const)(
    'round-trips optional workspace edges through a repository-wide %s inventory',
    async (format) => {
      const graph = await shared('npm')
      const doc =
        format === 'SPDX'
          ? buildSpdx(graph, options)
          : buildBom(graph, { ...options, specVersion: format })
      if ('spdxVersion' in doc) {
        expect(validateSpdx(doc).errors).toEqual([])
        const marked = doc.relationships.filter((edge) => edge.comment === 'cradle:optional=true')
        expect(marked).toMatchObject([{ relationshipType: 'DEPENDS_ON' }])
        const native = {
          ...doc,
          relationships: doc.relationships.map((edge) =>
            edge === marked[0]
              ? {
                  spdxElementId: edge.relatedSpdxElement,
                  relationshipType: 'OPTIONAL_DEPENDENCY_OF',
                  relatedSpdxElement: edge.spdxElementId,
                }
              : edge,
          ),
        }
        expect(validateSpdx(native).errors).toEqual([])
        expect(scope(sliceWorkspace(imported(native), 'extra'))).toBe('optional')
      } else {
        expect(validateBom(doc, format === '1.7' ? '1.7' : '1.6').errors).toEqual([])
      }
      const restored = imported(doc)
      expect(scope(restored)).toBe('required')
      expect(scope(sliceWorkspace(restored, 'extra'))).toBe('optional')
      expect(scope(sliceWorkspace(restored, 'normal'))).toBe('required')
      expect(library(sliceWorkspace(restored, 'tools'))?.dev).toBe(true)
    },
  )
})
