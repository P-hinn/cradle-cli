import { mkdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { analyzeBuild } from '../../src/core/build/analyze.js'
import { parseBuildAnalysis } from '../../src/core/build/document.js'
import { mappedSources } from '../../src/core/build/mappings.js'
import { readLicensesFromDisk } from '../../src/core/resolve/licenses.js'
import { buildBom } from '../../src/core/sbom/cyclonedx.js'
import { buildSpdx } from '../../src/core/sbom/spdx.js'
import { scratch } from '../support/cli.js'
import { validateBom, validateSpdx } from '../support/schema.js'
import { buildInput, code, lookup, metafile, moduleId, sourceMap } from './support.js'

const shortened = 'virtual/node_modules/ms/index.js'
const files = (source: string) => [
  { path: 'app.js', content: code },
  { path: 'app.js.map', content: JSON.stringify(sourceMap({ sources: [`../${source}`] })) },
]
describe('cross-channel corroboration', () => {
  it('uses the rendered file in the same output to interpret an ambiguous mapping', async () => {
    const input = await buildInput({ artifacts: files(shortened) })
    const single = analyzeBuild({ ...input, method: 'sourcemap' })
    expect(single.summary.confirmed).toBe(0)
    expect(single.issues[0]?.code).toBe('ambiguous-installation')
    const joined = analyzeBuild(input)
    expect(lookup(joined)).toMatchObject({ state: 'ARTIFACT_CONFIRMED', version: '2.1.3' })
    expect(lookup(joined).evidence).toContainEqual(
      expect.objectContaining({
        reliability: 'moderate',
        module: moduleId,
        sourceModule: shortened,
        signal: 'mapped',
      }),
    )
    expect(lookup(joined, 'node_modules/ms').state).toBe('RESOLVED')
    expect(parseBuildAnalysis(JSON.stringify(joined))).toEqual(joined)
  })
  it('keeps a rendered module but abstains from confirmation across chunks, paths or explicit third copies', async () => {
    for (const source of [
      'virtual/node_modules/ms/dist/index.js',
      'node_modules/third/node_modules/ms/index.js',
      shortened,
    ]) {
      const input = await buildInput({
        artifacts: [...files(source), { path: 'other.js', content: code.split('app').join('new') }],
      })
      if (source === shortened)
        input.metadata = [{ path: 'm.json', data: metafile(5, 'dist/other.js') }]
      const a = analyzeBuild(input)
      expect(a.summary.confirmed).toBe(0)
      expect(lookup(a).state).toBe('BUILD_INCLUDED')
      expect(lookup(a, 'node_modules/ms').state).toBe('UNKNOWN')
    }
  })
  it('does not break a tie between two rendered versions of the same relative module', async () => {
    const a = analyzeBuild(
      await buildInput({
        artifacts: files(shortened),
        metadata: [
          {
            path: 'chunks.json',
            data: {
              fileName: 'app.js',
              modules: {
                [moduleId]: { renderedLength: 10 },
                'node_modules/ms/index.js': { renderedLength: 3 },
              },
            },
          },
        ],
      }),
    )
    expect(a.summary.states.BUILD_INCLUDED).toBe(2)
    expect(a.summary.confirmed).toBe(0)
    expect(a.issues[0]?.code).toBe('ambiguous-installation')
  })
  it('keeps only clean output occurrences if one of two mapped chunks is contradicted', async () => {
    const input = await buildInput({ metadata: [{ path: 'm.json', data: metafile(0) }] })
    input.artifacts = [
      ...input.artifacts,
      { path: 'lazy.js', content: code.replace('app.js.map', 'lazy.js.map') },
      { path: 'lazy.js.map', content: JSON.stringify(sourceMap({ file: 'lazy.js' })) },
    ]
    const result = analyzeBuild(input)
    expect(result.summary).toMatchObject({ confirmed: 1, conflicts: 1 })
    expect(
      lookup(result)
        .evidence.filter((e) => e.disputed)
        .map((e) => e.artifact),
    ).toEqual(['app.js'])
    expect(parseBuildAnalysis(JSON.stringify(result))).toEqual(result)
    const bom = buildBom(input.graph, {
      specVersion: '1.6',
      timestamp: '2026-12-27T00:00:00Z',
      serialNumber: 'urn:uuid:11111111-2222-4333-8444-555555555555',
      build: { analysis: result, confirmedOnly: true },
    })
    expect(bom.components[0]?.evidence?.occurrences).toEqual([{ location: 'lazy.js' }])
  })
  it('invalidates closure for unrelated packages when the inventory is contradictory', async () => {
    const inputs = {
      [moduleId]: { bytesInOutput: 0 },
      'node_modules/debug/main.js': { bytesInOutput: 0 },
    }
    const a = analyzeBuild(
      await buildInput({
        completeMetadata: true,
        metadata: [{ path: 'm.json', data: { inputs, outputs: { 'dist/app.js': { inputs } } } }],
      }),
    )
    expect(a.summary.conflicts).toBe(1)
    expect(a.summary.excluded).toBe(0)
    expect(a.completeMetadata).toBe(false)
    expect(parseBuildAnalysis(JSON.stringify(a))).toEqual(a)
  })
  it('never counts empty, repeated or conflicting mapping positions twice', () => {
    for (const [mappings, expected] of [
      ['AAAA,AAAA', 1],
      ['AAAA,A', 0],
      ['AAAA,ACAA', 0],
      ['A,AAAA', 0],
    ] as const) {
      expect(
        mappedSources(sourceMap({ mappings }), 'abc', 'dist', '/tmp').map((s) => s.positions),
      ).toEqual([expected, 0])
    }
    expect(() =>
      mappedSources(sourceMap({ mappings: 'CAAA,DAAA' }), 'abc', 'dist', '/tmp'),
    ).toThrow()
  })
  it('refuses one map claimed by multiple outputs independent of file order', async () => {
    const { file: _, ...map } = sourceMap()
    const result = analyzeBuild(
      await buildInput({
        metadata: [],
        artifacts: [
          { path: 'app.js.map', content: JSON.stringify(map) },
          { path: 'app.js', content: code },
          { path: 'b.js', content: code },
        ],
      }),
    )
    expect(result.summary.confirmed).toBe(0)
    expect(result.issues[0]?.code).toBe('shared-map')
  })
  it('refuses ambiguous detached maps of a single unlinked output', async () => {
    const input = await buildInput({
      metadata: [],
      artifacts: [{ path: 'app.js', content: '123' }],
      maps: ['maps/x.map', 'maps/y.map'].map((path) => ({
        path,
        content: JSON.stringify(sourceMap()),
      })),
    })
    expect(analyzeBuild(input).summary.confirmed).toBe(0)
    expect(analyzeBuild({ ...input, maps: input.maps?.slice(0, 1) ?? [] }).summary.confirmed).toBe(
      1,
    )
  })

  it('accepts a project-relative target but refuses an ambiguous output path', async () => {
    const map = {
      path: 'maps/app.map',
      content: JSON.stringify(sourceMap({ file: 'dist/app.js' })),
    }
    const input = await buildInput({
      metadata: [],
      artifacts: [{ path: 'app.js', content: 'abc' }],
      maps: [map],
    })
    expect(analyzeBuild(input).summary.confirmed).toBe(1)
    const ambiguous = analyzeBuild({
      ...input,
      artifacts: [...input.artifacts, { path: 'dist/app.js', content: 'xyz' }],
    })
    expect(ambiguous.summary.confirmed).toBe(0)
    expect(ambiguous.issues.map((i) => i.code)).toContain('orphan-map')
  })

  it('normalizes local input paths once and rejects conflicting copies of a map', async () => {
    const map = { path: './maps/app.map', content: JSON.stringify(sourceMap()) }
    const input = await buildInput({
      artifacts: [{ path: './app.js', content: 'abc' }],
      maps: [map],
      metadata: [{ path: './meta.json', data: { fileName: 'app.js', modules: {} } }],
      lockfile: './package-lock.json',
      manifests: [{ path: './package.json', manifest: { dependencies: { ms: '2.0.0' } } }],
    })
    const result = analyzeBuild(input)
    expect(result.summary.confirmed).toBe(1)
    expect(parseBuildAnalysis(JSON.stringify(result))).toEqual(result)
    expect(() =>
      analyzeBuild({ ...input, maps: [map, { path: 'maps/app.map', content: '{}' }] }),
    ).toThrow(/map/i)
    expect(() => analyzeBuild({ ...input, maps: [{ ...map, path: '../out.map' }] })).toThrow()
    expect(() =>
      analyzeBuild({
        ...input,
        maps: [{ path: 'dist/app.js.map', content: '{}' }],
        artifacts: files(moduleId),
      }),
    ).toThrow(/map/i)
  })

  it('ignores positions within the source map directive, including after CSS code', () => {
    for (const [content, mappings] of [
      ['abc/*# sourceMappingURL=app.css.map */', 'GAAA'],
      ['abc//# sourceMappingURL=app.js.map', 'GAAA'],
      [`//#${' '.repeat(160)}sourceMappingURL=a.map`, 'AAAA'],
    ] as const) {
      expect(mappedSources(sourceMap({ mappings }), content, 'dist', '/tmp')[0]?.positions).toBe(0)
    }
    expect(
      mappedSources(
        sourceMap({ mappings: 'AAAA,GAAA' }),
        'abc/*# sourceMappingURL=a.map */',
        'dist',
        '/tmp',
      )[0]?.positions,
    ).toBe(1)
  })

  it('distinguishes a trailer on a minified line from a marker inside a string', async () => {
    const app = 'const text="//# sourceMappingURL=not-a-directive";a()'
    const result = analyzeBuild(
      await buildInput({
        method: 'sourcemap',
        artifacts: [
          { path: 'app.js', content: `${app};//# sourceMappingURL=hidden.map` },
          {
            path: 'hidden.map',
            content: JSON.stringify(sourceMap({ mappings: 'kDAAA' })),
          },
        ],
      }),
    )
    expect(result.issues).toEqual([])
    expect(lookup(result).state).toBe('ARTIFACT_CONFIRMED')
    const remote = analyzeBuild(
      await buildInput({
        method: 'sourcemap',
        artifacts: [
          { path: 'app.js', content: 'a();//# sourceMappingURL=https://example.invalid/x.map' },
          { path: 'app.js.map', content: JSON.stringify(sourceMap()) },
        ],
      }),
    )
    expect(remote.summary.confirmed).toBe(0)
    expect(remote.issues.map((i) => i.code)).toContain('missing-map')
  })

  it('deduplicates equivalent input paths but rejects competing records for one origin', async () => {
    const manifest = { path: 'package.json', manifest: { dependencies: { debug: '^4' } } }
    const metadata = { path: 'meta.json', data: metafile() }
    const input = await buildInput({
      manifests: [manifest],
      metadata: [metadata],
      completeMetadata: true,
    })
    const repeated = analyzeBuild({
      ...input,
      manifests: [manifest, { ...manifest, path: './package.json' }],
      metadata: [metadata, { path: 'sub/../meta.json', data: metafile() }],
    })
    expect(repeated).toEqual(analyzeBuild(input))
    expect(repeated.completeMetadata).toBe(true)
    expect(() =>
      analyzeBuild({ ...input, metadata: [metadata, { ...metadata, data: metafile(0) }] }),
    ).toThrow(/conflicting/i)
    expect(() =>
      analyzeBuild({ ...input, manifests: [manifest, { ...manifest, manifest: {} }] }),
    ).toThrow(/conflicting/i)
    expect(() => analyzeBuild({ ...input, lockfileSha256: 'short' })).toThrow(/sha256/i)
  })
})

describe('distributed packages', () => {
  it('keeps all copied locations when there is no lockfile entry and never invents dependency edges', async () => {
    const input = await buildInput({
      metadata: [],
      artifacts: [
        {
          path: 'node_modules/vendored/package.json',
          content: JSON.stringify({ name: 'vendored', version: '1.2.3' }),
        },
        { path: 'node_modules/vendored/index.js', content: 'export {}' },
        { path: 'node_modules/vendored/lib/data.js', content: 'export const answer=42' },
      ],
    })
    const analysis = analyzeBuild(input)
    expect(analysis.summary.confirmed).toBe(1)
    const row = lookup(analysis, 'dist/node_modules/vendored')
    expect(row.stages).toEqual(['ARTIFACT_CONFIRMED'])
    expect(row.evidence).toHaveLength(2)
    expect(parseBuildAnalysis(JSON.stringify(analysis))).toEqual(analysis)
    const options = {
      specVersion: '1.6' as const,
      timestamp: '2026-12-27T00:00:00Z',
      serialNumber: 'urn:uuid:11111111-2222-4333-8444-555555555555',
      build: { analysis, confirmedOnly: true },
    }
    const bom = buildBom(input.graph, options)
    expect(bom.components.map((c) => c.purl)).toEqual(['pkg:npm/vendored@1.2.3'])
    expect(bom.components[0]?.evidence?.occurrences).toHaveLength(2)
    expect(bom.dependencies?.every((e) => !e.dependsOn?.length)).toBe(true)
    expect(validateBom(bom, '1.6').errors).toEqual([])
    expect(validateSpdx(buildSpdx(input.graph, options)).errors).toEqual([])
    expect(buildBom(input.graph, { ...options, build: { analysis } }).components).toHaveLength(3)
  })
  it('does not read a license through a link outside the project', async () => {
    const root = await scratch()
    const dir = join(root, 'dir')
    await mkdir(dir)
    await writeFile(
      join(root, 'package.json'),
      JSON.stringify({ name: 'test', version: '1', license: 'MIT' }),
    )
    await symlink(root, join(dir, 'linked'), 'junction')
    const pkg = { name: 'test', key: 'test', version: '1', dependencies: new Map() }
    expect((await readLicensesFromDisk(dir, [pkg], () => ['linked'])).size).toBe(0)
  })
})
