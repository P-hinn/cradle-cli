import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { analyzeBuild } from '../../src/core/build/analyze.js'
import { packageIndex } from '../../src/core/build/identity.js'
import { resolveNpm } from '../../src/core/resolve/npm.js'
import { buildInput, code, graph, lookup, moduleId } from './support.js'

async function read(data: unknown, closed = false) {
  return analyzeBuild(
    await buildInput({
      method: 'metadata',
      completeMetadata: closed,
      metadata: [{ path: 'export.json', data }],
    }),
  )
}
const chunk = {
  type: 'chunk',
  fileName: 'app.js',
  modules: { [moduleId]: { renderedLength: 12, originalLength: 22 } },
  imports: ['debug'],
}
describe('Rollup', () => {
  it.each([{ output: [chunk] }, [chunk], { 'app.js': chunk }, chunk].map((data) => ({ data })))(
    'accepts build and plugin exports',
    async ({ data }) => {
      const result = await read(data)
      expect(lookup(result).state).toBe('BUILD_INCLUDED')
      expect(lookup(result).evidence).toContainEqual(
        expect.objectContaining({ signal: 'rendered', provider: 'rollup', artifact: 'app.js' }),
      )
      expect(lookup(result, 'node_modules/debug').evidence.map((e) => e.signal)).toContain(
        'external',
      )
    },
  )
  it('distinguishes content mismatch from a valid exported copy of equal length', async () => {
    const result = await read({ ...chunk, code: code.replace('1', '2') })
    expect(lookup(result).state).toBe('UNKNOWN')
    expect(result.issues[0]?.code).toBe('content-mismatch')
    expect(lookup(await read({ ...chunk, code })).state).toBe('BUILD_INCLUDED')
  })
  it('does not turn a re-export, absent child or discarded export into a contribution', async () => {
    const data = {
      ...chunk,
      imports: ['./missing.js'],
      facadeModuleId: 'node_modules/debug/main.js',
      modules: { [moduleId]: { renderedLength: 0, removedExports: ['a'] } },
    }
    const result = await read(data, true)
    expect(result.issues.map((i) => i.code)).toContain('missing-chunk')
    expect(result.summary.states.BUILD_INCLUDED).toBe(0)
    expect(result.summary.excluded).toBe(0)
  })
  it('lets a surviving child in another chunk outweigh one zero contribution', async () => {
    const data = {
      output: [chunk, { fileName: 'other.js', modules: { [moduleId]: { renderedLength: 0 } } }],
    }
    const result = analyzeBuild(
      await buildInput({
        method: 'metadata',
        completeMetadata: true,
        metadata: [{ data, path: 'export.json' }],
        artifacts: [
          { path: 'app.js', content: code },
          { path: 'other.js', content: 'export {}' },
        ],
      }),
    )
    expect(lookup(result).state).toBe('BUILD_INCLUDED')
    expect(result.summary.conflicts).toBe(0)
  })
})

describe('webpack stats', () => {
  it('inherits numeric and string IDs, groups concatenated children and keeps orphan evidence', async () => {
    const data = {
      children: [
        {
          chunks: [{ id: 0, files: ['app.js'] }],
          modules: [
            {
              name: './main.js + 3 modules',
              chunks: ['0'],
              modules: [
                {
                  identifier: `javascript/esm|loader!./${moduleId}?raw`,
                  chunks: [],
                  codeGenerated: false,
                },
                { name: 'external "debug"', chunks: [] },
              ],
            },
            { name: moduleId, chunks: [], orphan: true, codeGenerated: false, usedExports: ['x'] },
          ],
        },
      ],
    }
    const result = await read(data)
    expect(lookup(result).state).toBe('BUILD_INCLUDED')
    expect(lookup(result).evidence.map((e) => e.signal)).toEqual(
      expect.arrayContaining(['input', 'rendered']),
    )
    expect(lookup(result, 'node_modules/debug').state).toBe('UNKNOWN')
  })
  it('does not trust module size or usedExports without a chunk', async () => {
    const data = { modules: [{ name: moduleId, size: 9999, usedExports: true, chunks: [] }] }
    expect(lookup(await read(data)).state).toBe('UNKNOWN')
  })
  it('handles chunk modules, digest-free asset sizes and deduplication', async () => {
    const data = {
      assets: [{ name: 'app.js', chunks: [7], size: Buffer.byteLength(code) }],
      chunks: [{ id: 7, modules: [{ name: moduleId }, { name: moduleId }] }],
    }
    const result = await read(data)
    expect(lookup(result).evidence.filter((e) => e.signal === 'rendered')).toHaveLength(1)
  })
  it('requires an explicit orphan without used exports or generated code for exclusion', async () => {
    const data = {
      assets: [{ name: 'app.js', chunks: [5] }],
      modules: [
        { name: moduleId, codeGenerated: false, orphan: true, usedExports: false, chunks: [] },
      ],
    }
    expect(lookup(await read(data)).state).toBe('UNKNOWN')
    expect(lookup(await read(data, true)).state).toBe('EXCLUDED')
    expect(lookup(await read({ ...data, filteredModules: 7 }, true)).state).toBe('UNKNOWN')
  })
  it('does not turn a missing chunk into a package claim', async () => {
    const data = { modules: [{ nameForCondition: moduleId, chunks: [12] }] }
    const result = await read(data)
    expect(lookup(result).state).toBe('UNKNOWN')
    expect(result.issues[0]?.code).toBe('missing-chunk')
  })
})

describe('physical identity', () => {
  it('resolves scoped workspace paths without treating unscoped source paths as imports', async () => {
    const graph = await resolveNpm({
      projectDir: resolve('test/fixtures/npm-workspaces'),
      includeDev: true,
    })
    const index = packageIndex(graph)
    expect(index.match('packages/core/src/index.ts')?.name).toBe('@acme/core')
    expect(index.match('packages/core/node_modules/ms/index.js')?.name).toBe('ms')
    expect(index.match('packages/core-other/test.js')).toBeUndefined()
    expect(index.match('node:fs', true)).toBeUndefined()
  })
  it('matches Windows and pnpm paths without falling back to an arbitrary version', async () => {
    const index = packageIndex(await graph())
    expect(index.match(`C:\\build\\${moduleId}`)?.candidates[0]?.version).toBe('2.1.3')
    expect(
      index.match('node_modules/.pnpm/ms@2.0.0_peer/node_modules/ms/index.js')?.candidates[0]
        ?.version,
    ).toBe('2.0.0')
    expect(index.match('node_modules/.pnpm/ms@42.0.0/node_modules/ms/index.js')?.reason).toBe(
      'version-mismatch',
    )
    expect(index.match('some/wrapper/node_modules/ms/index.js')?.reason).toBe(
      'ambiguous-installation',
    )
  })
  it('refuses to assign a third, mismatched virtual version to either installed candidate', async () => {
    const result = await read({
      modules: [{ name: 'node_modules/.pnpm/ms@7.0.0/node_modules/ms/index.js', chunks: [1] }],
      chunks: [{ id: 1, files: ['app.js'] }],
    })
    expect(result.summary.conflicts).toBe(2)
    expect(result.summary.states.BUILD_INCLUDED).toBe(0)
  })
  it('retains the published identity of an npm alias', async () => {
    const graph = await resolveNpm({
      projectDir: resolve('test/fixtures/npm-edge-cases'),
      includeDev: true,
    })
    const alias = graph.components.find(
      (c) => c.location.startsWith('node_modules/') && !c.location.endsWith(`/${c.name}`),
    )
    if (!alias) throw new Error('Expected an npm alias')
    expect(packageIndex(graph).match(`${alias.location}/index.js`)?.candidates[0]?.name).toBe(
      alias.name,
    )
  })
})
