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
describe('output attribution boundaries', () => {
  it.each([
    { declared: false, sizes: [2000, 0] },
    { declared: true, sizes: [2, 2] },
  ])('refuses impossible esbuild contributions for %j', async ({ declared, sizes }) => {
    const result = analyzeBuild(
      await buildInput({
        completeMetadata: true,
        artifacts: [{ path: 'app.js', content: 'abc' }],
        metadata: [
          {
            path: 'meta.json',
            data: {
              inputs: {},
              outputs: {
                'dist/app.js': {
                  ...(declared ? { bytes: 3 } : {}),
                  inputs: {
                    [moduleId]: { bytesInOutput: sizes[0] },
                    'src/main.js': { bytesInOutput: sizes[1] },
                    'node_modules/debug/index.js': { bytesInOutput: 0 },
                  },
                },
              },
            },
          },
        ],
      }),
    )
    expect(result.summary.states.BUILD_INCLUDED).toBe(0)
    expect(result.summary.excluded).toBe(0)
    expect(result.completeMetadata).toBe(false)
    expect(result.issues.map((i) => i.code)).toContain('invalid-contribution')
    expect(lookup(result).evidence.some((e) => e.signal === 'unbound')).toBe(true)
  })

  it('does not count the metadata export itself as payload', async () => {
    const result = analyzeBuild(
      await buildInput({
        artifacts: [{ path: 'meta.json', content: '{}' }],
        metadata: [
          {
            path: 'dist/meta.json',
            data: { fileName: 'meta.json', modules: { [moduleId]: { renderedLength: 2 } } },
          },
        ],
      }),
    )
    expect(result.summary.states.BUILD_INCLUDED).toBe(0)
    expect(result.issues.map((i) => i.code)).toContain('no-payload')
  })

  it('never selects a hoisted version from a bare external with multiple candidates', async () => {
    const result = await read({ ...chunk, modules: {}, imports: ['ms'] }, true)
    expect(result.summary.excluded).toBe(0)
    expect(result.issues.map((i) => i.code)).toContain('ambiguous-installation')
    expect(
      result.components.filter((c) => c.name === 'ms').every((c) => c.delivery === 'unknown'),
    ).toBe(true)
  })

  it('keeps competing workspace aliases ambiguous regardless of manifest order', async () => {
    const manifests = [
      { path: 'a/package.json', manifest: { dependencies: { compat: 'npm:ms@2.0.0' } } },
      { path: 'b/package.json', manifest: { dependencies: { compat: 'npm:debug@4.3.7' } } },
    ]
    for (const ordered of [manifests, [...manifests].reverse()]) {
      const result = analyzeBuild(
        await buildInput({
          method: 'metadata',
          completeMetadata: true,
          metadata: [
            { path: 'out.json', data: { ...chunk, modules: {}, imports: ['compat/helpers'] } },
          ],
          manifests: ordered,
        }),
      )
      expect(result.summary.excluded).toBe(0)
      expect(result.issues.map((i) => i.code)).toContain('ambiguous-alias')
      for (const component of result.components.filter((c) => c.location)) {
        expect(component.evidence.some((e) => e.signal === 'unbound')).toBe(true)
        expect(component.delivery).toBe('unknown')
      }
    }
  })

  it('reports an alias conflict even when neither target appears in the lockfile', async () => {
    const manifests = ['left', 'right'].map((name) => ({
      path: `${name}/package.json`,
      manifest: { dependencies: { compat: `npm:${name}@1` } },
    }))
    const report = analyzeBuild(
      await buildInput({
        method: 'metadata',
        completeMetadata: true,
        manifests,
        metadata: [
          { path: 'chunk.json', data: { ...chunk, modules: {}, imports: ['compat/helpers'] } },
        ],
      }),
    )
    expect(report.issues).toContainEqual(
      expect.objectContaining({ code: 'ambiguous-alias', origin: 'chunk.json' }),
    )
    expect(report.components.find((c) => c.name === 'compat')).toMatchObject({
      delivery: 'unknown',
    })
    expect(report.summary.excluded).toEqual(0)
  })

  it('keeps repeated declarations of the same unique alias usable', async () => {
    const result = analyzeBuild(
      await buildInput({
        method: 'metadata',
        completeMetadata: true,
        metadata: [
          { path: 'out.json', data: { ...chunk, modules: {}, imports: ['compat/helpers'] } },
        ],
        manifests: ['a', 'b'].map((dir) => ({
          path: `${dir}/package.json`,
          manifest: { dependencies: { compat: 'npm:debug@4.3.7' } },
        })),
      }),
    )
    expect(lookup(result, 'node_modules/debug').state).toBe('EXCLUDED')
  })

  it('does not treat a relative external file as an npm package', async () => {
    const result = await read(
      {
        inputs: {},
        outputs: { 'app.js': { inputs: {}, imports: [{ path: './debug', external: true }] } },
      },
      true,
    )
    expect(lookup(result, 'node_modules/debug').state).toBe('RESOLVED')
    expect(result.summary.excluded).toBe(0)
  })
})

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
  it('keeps codeGenerated false when a module is repeated directly in chunk stats', async () => {
    const module = { name: moduleId, chunks: [7], codeGenerated: false }
    const result = await read({
      chunks: [{ id: 7, files: ['app.js'], modules: [module] }],
      modules: [module],
    })
    expect(lookup(result).state).toBe('UNKNOWN')
    expect(lookup(result).evidence.map((e) => e.signal)).toContain('input')
  })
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
