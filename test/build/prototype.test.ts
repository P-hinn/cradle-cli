import { describe, expect, it } from 'vitest'
import { analyzeBuild } from '../../src/core/build/analyze.js'
import { mappedSources } from '../../src/core/build/mappings.js'
import { buildBom } from '../../src/core/sbom/cyclonedx.js'
import { readSbom } from '../../src/core/sbom/read.js'
import { buildSpdx } from '../../src/core/sbom/spdx.js'
import { validateBom, validateSpdx } from '../support/schema.js'
import { buildInput, code, lookup, metafile, moduleId, sourceMap } from './support.js'

describe('artifact observations', () => {
  it('keeps canonical evidence order across permutations of a large module list', async () => {
    const base = await buildInput({ metadata: [] })
    const sources = Array.from(
      { length: 257 },
      (_, i) => `../node_modules/debug/node_modules/ms/lib/${(i * 67) % 257}.js`,
    )
    const read = (files: string[]) =>
      lookup(
        analyzeBuild({
          ...base,
          artifacts: [
            { path: 'app.js', content: 'a'.repeat(files.length) },
            {
              path: 'app.js.map',
              content: JSON.stringify(
                sourceMap({
                  sources: files,
                  mappings: `AAAA${',CCAA'.repeat(files.length - 1)}`,
                }),
              ),
            },
          ],
        }),
      ).evidence
    const observations = read(sources)
    expect(observations.filter((e) => e.signal === 'mapped')).toHaveLength(sources.length)
    const keys = observations.map((e) => JSON.stringify(e))
    expect(keys).toEqual(keys.toSorted())
    expect(read(sources.toReversed())).toEqual(observations)
  })

  it('traces a split output to an exact nested version, without treating listed names as hits', async () => {
    const result = analyzeBuild(await buildInput())
    expect(lookup(result)).toMatchObject({
      version: '2.1.3',
      state: 'ARTIFACT_CONFIRMED',
      delivery: 'confirmed',
      stages: ['RESOLVED', 'BUILD_INCLUDED', 'ARTIFACT_CONFIRMED'],
    })
    expect(lookup(result).evidence).toContainEqual(
      expect.objectContaining({
        origin: 'dist/app.js.map',
        module: moduleId,
        positions: 2,
        reliability: 'strong',
      }),
    )
    expect(lookup(result, 'node_modules/ms')).toMatchObject({
      version: '2.0.0',
      state: 'UNKNOWN',
      delivery: 'unknown',
    })
    expect(lookup(result, 'node_modules/debug').state).toBe('RESOLVED')
    expect(result.summary).toMatchObject({ confirmed: 1, excluded: 0, unresolved: 2 })
  })
  it('keeps the original declaration, including an unresolved name', async () => {
    const result = analyzeBuild(
      await buildInput({
        manifests: [
          { path: 'package.json', manifest: { dependencies: { missing: '^1', ms: '2.0.0' } } },
        ],
      }),
    )
    expect(result.components.find((c) => c.name === 'missing')).toMatchObject({
      state: 'DECLARED',
      version: null,
      delivery: 'unknown',
    })
    expect(lookup(result, 'node_modules/ms').stages).toContain('DECLARED')
  })
  it('keeps stale declarations visible without changing a resolved version', async () => {
    const result = analyzeBuild(
      await buildInput({
        manifests: [{ path: 'package.json', manifest: { dependencies: { ms: '^3.0.0' } } }],
      }),
    )
    expect(lookup(result, 'node_modules/ms')).toMatchObject({ version: '2.0.0', state: 'UNKNOWN' })
    expect(result.summary.conflicts).toBe(1)
    expect(result.issues.map((i) => i.code)).toContain('declaration-mismatch')
  })
  it('downgrades a unique-name attribution without an exact matching install path', async () => {
    const input = await buildInput({ metadata: [] })
    const map = sourceMap({ sources: ['../wrapper/node_modules/debug/main.js'] })
    const a = analyzeBuild({
      ...input,
      artifacts: [
        { path: 'app.js', content: code },
        { path: 'app.js.map', content: JSON.stringify(map) },
      ],
    })
    expect(lookup(a, 'node_modules/debug').evidence).toContainEqual(
      expect.objectContaining({ reliability: 'moderate', signal: 'mapped' }),
    )
  })
  it('makes no exclusion from missing evidence or mere inputs', async () => {
    for (const method of ['metadata', 'combined'] as const) {
      const result = analyzeBuild(
        await buildInput({ method, artifacts: [{ path: 'app.js', content: code }] }),
      )
      expect(lookup(result)).toMatchObject({ state: 'BUILD_INCLUDED', delivery: 'unknown' })
      expect(result.summary.excluded).toBe(0)
    }
  })
  it('keeps a zero-byte contribution and a map of the same module as a conflict', async () => {
    const result = analyzeBuild(
      await buildInput({ metadata: [{ path: 'meta.json', data: metafile(0) }] }),
    )
    expect(result.summary.conflicts).toBe(1)
    expect(lookup(result).state).toBe('UNKNOWN')
    expect(lookup(result).evidence.map((e) => e.signal)).toEqual(
      expect.arrayContaining(['zero', 'mapped']),
    )
  })
  it('requires explicit negative observations and operator-confirmed complete output coverage', async () => {
    const input = await buildInput({
      method: 'metadata',
      completeMetadata: true,
      metadata: [{ path: 'metadata.json', data: metafile(0) }],
    })
    expect(lookup(analyzeBuild(input)).state).toBe('EXCLUDED')
    expect(lookup(analyzeBuild({ ...input, completeMetadata: false })).state).toBe('UNKNOWN')
    const partial = analyzeBuild({
      ...input,
      artifacts: [...input.artifacts, { path: 'other.js', content: 'x' }],
    })
    expect(partial.summary.excluded).toBe(0)
    expect(partial.issues.map((i) => i.code)).toContain('open-inventory')
  })
  it('does not turn a Vite facade, including a dynamic entry, into emitted bytes', async () => {
    const input = await buildInput({
      method: 'metadata',
      metadata: [
        {
          path: 'dist/.vite/manifest.json',
          data: {
            main: { file: 'app.js', isEntry: true, dynamicImports: ['lazy', 'missing'] },
            lazy: { file: 'app.js', isDynamicEntry: true, src: moduleId },
          },
        },
      ],
    })
    const result = analyzeBuild(input)
    expect(lookup(result).state).toBe('UNKNOWN')
    expect(lookup(result).evidence.some((e) => e.signal === 'facade')).toBe(true)
    expect(result.issues.some((i) => i.code === 'missing-chunk')).toBe(true)
  })
  it('refuses unmatched and stale output data instead of guessing by filename', async () => {
    const input = await buildInput({
      method: 'metadata',
      metadata: [{ path: 'm.json', data: metafile(8, 'other/app.js') }],
    })
    expect(analyzeBuild(input).issues[0]?.code).toBe('missing-output')
    const stale = analyzeBuild({
      ...input,
      metadata: [{ path: 'm.json', data: metafile() }],
      artifacts: [{ path: 'app.js', content: 'short' }],
    })
    expect(stale.issues[0]?.code).toBe('size-mismatch')
    expect(lookup(stale).state).toBe('UNKNOWN')
  })
  it('checks more than just a manifest on a copied package', async () => {
    const manifest = {
      path: 'node_modules/ms/package.json',
      content: JSON.stringify({ name: 'ms', version: '2.0.0' }),
    }
    const input = await buildInput({ metadata: [], artifacts: [manifest] })
    expect(analyzeBuild(input).summary.confirmed).toBe(0)
    const copy = { path: 'node_modules/ms/index.js', content: 'export {}' }
    expect(
      lookup(analyzeBuild({ ...input, artifacts: [manifest, copy] }), 'node_modules/ms').state,
    ).toBe('ARTIFACT_CONFIRMED')
    expect(
      analyzeBuild({
        ...input,
        artifacts: [
          { ...manifest, content: JSON.stringify({ name: 'ms', version: '7.0.0' }) },
          copy,
        ],
      }).summary.conflicts,
    ).toBe(1)
  })
})

describe('source map decoding', () => {
  it('counts generated UTF-16 positions, source deltas and unmapped segments', () => {
    const segments = mappedSources(sourceMap({ mappings: 'A,ECAA;ADAA' }), '😀x\ny', 'dist', '/tmp')
    expect(segments.map((s) => s.positions)).toEqual([1, 1])
  })
  it('supports embedded indexed sections and sourceRoot', () => {
    const map = sourceMap({
      sources: ['index.js'],
      sourceRoot: 'webpack:///./node_modules/debug',
      mappings: 'AAAA',
    })
    expect(
      mappedSources(
        { version: 3, sections: [{ offset: { line: 1, column: 2 }, map }] },
        'x\n  a',
        'dist',
        '/tmp',
      ),
    ).toEqual([{ positions: 1, module: 'node_modules/debug/index.js' }])
  })
  it('applies section offsets only on the first line and enforces section boundaries', () => {
    const first = { offset: { line: 0, column: 1 }, map: sourceMap({ mappings: 'AAAA;AAAA' }) }
    const second = { offset: { line: 1, column: 1 }, map: sourceMap({ mappings: 'ACAA' }) }
    const sections = [first, second]
    const decode = (parts: typeof sections) =>
      mappedSources({ version: 3, sections: parts }, 'ab\ncd', 'dist', '/tmp')
    expect(decode(sections).map((s) => s.positions)).toEqual([2, 0, 0, 1])
    expect(() => decode([...sections].reverse())).toThrow(/offset/i)
    expect(() => decode([first, { ...second, offset: { line: 1, column: 0 } }])).toThrow(/section/i)
  })
  it.each([
    'AA',
    'ACA',
    'AFAA',
    'AAAA,',
    'AAAA,AAAAAA',
    '!',
    'g',
    'BAAA',
    'mBAAA',
    'AAAA;AAAA',
    'AAAAA',
    'ADAA',
  ])('rejects malformed or out-of-range mapping %s', (mappings) => {
    expect(() => mappedSources(sourceMap({ mappings }), 'xy', 'dist', '/tmp')).toThrow()
  })
  it('does not attribute source-list-only maps, end sentinels or whitespace', () => {
    for (const mappings of ['', 'EAAA', 'CAAA', 'A']) {
      expect(
        mappedSources(sourceMap({ mappings }), 'x ', 'dist', '/tmp').every((s) => !s.positions),
      ).toBe(true)
    }
  })
  it('supports inline data without publishing source contents', async () => {
    const raw = JSON.stringify(sourceMap({ sourcesContent: ['sensitive-test-string', null] }))
    const result = analyzeBuild(
      await buildInput({
        metadata: [],
        artifacts: [
          {
            path: 'app.js',
            content: `12\n//# sourceMappingURL=data:application/json;base64,${Buffer.from(raw).toString('base64')}`,
          },
        ],
      }),
    )
    expect(result.summary.confirmed).toBe(1)
    expect(JSON.stringify(result)).not.toContain('sensitive-test-string')
  })
  it('does not fetch remote maps or substitute an unlinked file', async () => {
    const result = analyzeBuild(
      await buildInput({
        metadata: [],
        artifacts: [
          { path: 'app.js', content: 'abc\n//# sourceMappingURL=https://example.invalid/a.map' },
          { path: 'app.js.map', content: JSON.stringify(sourceMap()) },
        ],
      }),
    )
    expect(result.issues.map((i) => i.code)).toEqual(['missing-map', 'orphan-map'])
    expect(result.summary.confirmed).toBe(0)
  })
  it.each([{ file: 'elsewhere.js' }, { version: 2 }, { mappings: 'AAAA,AA' }])(
    'drops the entire stale or malformed map %j',
    async (changes) => {
      const result = analyzeBuild(
        await buildInput({
          metadata: [],
          artifacts: [
            { path: 'app.js', content: code },
            { path: 'app.js.map', content: JSON.stringify(sourceMap(changes)) },
          ],
        }),
      )
      expect(result.summary.confirmed).toBe(0)
      expect(result.issues).toHaveLength(1)
    },
  )
})

describe('SBOM provenance', () => {
  for (const specVersion of ['1.6', '1.7'] as const)
    for (const confirmedOnly of [false, true]) {
      it(`validates CycloneDX ${specVersion} and SPDX and keeps tarball hashes distinct, confirmed=${confirmedOnly}`, async () => {
        const input = await buildInput()
        const analysis = analyzeBuild(input)
        const { graph } = input
        const options = {
          specVersion,
          timestamp: '2026-12-27T00:00:00Z',
          serialNumber: 'urn:uuid:11111111-2222-4333-8444-555555555555',
          build: { analysis, confirmedOnly },
        }
        const bom = buildBom(graph, options),
          spdx = buildSpdx(graph, options)
        expect(validateBom(bom, specVersion).errors).toEqual([])
        expect(validateSpdx(spdx).errors).toEqual([])
        expect(bom.components).toHaveLength(confirmedOnly ? 1 : 3)
        expect(bom.components.flatMap((c) => c.evidence?.occurrences ?? [])).toEqual([
          { location: 'app.js' },
        ])
        expect(
          spdx.packages.slice(1).every((p) => p.comment?.includes('cradle:build:provenance=')),
        ).toBe(true)
        for (const doc of [bom, spdx]) {
          const parsed = readSbom(JSON.stringify(doc), { path: 'result', projectDir: '.' })
          expect(parsed.components).toHaveLength(confirmedOnly ? 1 : 3)
          expect(parsed.components.find((c) => c.version === '2.1.3')?.hashes[0]?.alg).toBe(
            'SHA-512',
          )
          expect(parsed.notes).toEqual([])
        }
        expect(graph.components).toHaveLength(3)
      })
    }
})
