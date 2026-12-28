import { describe, expect, it } from 'vitest'
import { analyzeBuild, parseBuildAnalysis } from '../../src/index.js'
import { buildInput, code, lookup, moduleId, sourceMap } from './support.js'

const offset = { line: 0, column: 0 }
const indexed = (map: unknown) => ({ version: 3, file: 'app.js', sections: [{ map, offset }] })

async function linked(map: unknown, output = code) {
  const result = analyzeBuild(
    await buildInput({
      completeMetadata: true,
      metadata: [],
      artifacts: [
        { path: 'app.js', content: output },
        { path: 'app.js.map', content: JSON.stringify(map) },
      ],
    }),
  )
  expect(parseBuildAnalysis(JSON.stringify(result))).toEqual(result)
  return result
}

describe('map structure and evidence', () => {
  it.each([
    { names: [null], mappings: 'AAAAA' },
    { names: [42], mappings: 'AAAAA' },
    { names: ['valid', {}] },
    { names: 'hello' },
    { mappings: null },
    { sources: null },
    { sourceRoot: false },
    { sourcesContent: 'abc' },
    { sourcesContent: ['live', null, 42] },
    { sourcesContent: [false] },
    { sources: [{}, 'b'] },
  ])('does not confirm malformed fields %#', async (fields) => {
    const analysis = await linked(sourceMap(fields))
    expect(analysis.issues.map((i) => i.code)).toContain('invalid-map')
    expect(analysis.summary.confirmed).toBe(0)
    expect(analysis.completeMetadata).toBe(false)
  })

  it.each([
    indexed(sourceMap({ file: 42 })),
    indexed(sourceMap({ names: [false] })),
    { ...indexed(sourceMap()), sources: [] },
    { ...indexed(sourceMap()), mappings: 'AAAA' },
    { version: 3, sections: {} },
    { version: 3, sections: [{ offset, url: 'https://example.invalid/map' }] },
    { version: 3, sections: [{ offset, url: 'ref.map', map: sourceMap() }] },
    { version: 3, sections: [{ offset: { line: 0, column: -1 }, map: sourceMap() }] },
    {
      version: 3,
      sections: [
        { offset, map: sourceMap() },
        { offset: { line: 0, column: 5 }, map: { version: 2 } },
      ],
    },
  ])('rejects invalid index maps without retaining earlier sections %#', async (map) => {
    const analysis = await linked(map)
    expect(analysis.issues.map((i) => i.code)).toContain('invalid-map')
    expect(analysis.summary.confirmed).toBe(0)
  })

  it.each([[], [null], ['a'], ['a', null], ['a', 'b', 'unused']])(
    'supports optional source content %#',
    async (...contents) => {
      const analysis = await linked(
        sourceMap({
          names: ['a'],
          mappings: 'AAAAA,CCAA',
          sourcesContent: contents,
          ignoreList: [0],
          x_google_ignoreList: [1],
          x_customExtension: { value: 42 },
        }),
      )
      expect(analysis.summary.confirmed).toBe(2)
    },
  )

  it('counts unique positions for duplicate source entries', async () => {
    const analysis = await linked(
      sourceMap({
        sources: [`../${moduleId}`, `../${moduleId}`],
        mappings: 'AAAA,CCAA,AAAA',
      }),
    )
    const matches = lookup(analysis).evidence.filter((e) => e.provider === 'sourcemap')
    expect(matches).toMatchObject([{ signal: 'mapped', positions: 2 }])
  })
  it('keeps a second listing of the same source with inconsistent coordinates separate', async () => {
    const analysis = await linked(
      sourceMap({
        sources: [`../${moduleId}`, `../${moduleId}`],
        sourcesContent: ['one', 'two'],
        mappings: 'AAAA,CCIA',
      }),
    )
    const matches = lookup(analysis).evidence.filter((e) => e.provider === 'sourcemap')
    expect(matches.map((e) => e.signal).sort()).toEqual(['listed', 'mapped'])
    expect(analysis.issues.some((e) => e.code === 'source-position-mismatch')).toBe(true)
  })

  it('keeps an adjacent map with no link or file field as listing evidence', async () => {
    const result = await linked(sourceMap({ file: undefined }), 'const a=1;')
    expect(result.summary.confirmed).toBe(0)
    expect(result.issues.some((i) => i.code === 'unbound-map')).toBe(true)
    expect(lookup(result).evidence).toContainEqual(
      expect.objectContaining({ signal: 'listed', positions: 2 }),
    )
  })

  it.each(['../node_modules/debug', 'webpack:///./node_modules/debug/'])(
    'applies sourceRoot %s as a prefix even for sources beginning with a slash',
    async (sourceRoot) => {
      const result = await linked(sourceMap({ sourceRoot, sources: ['/node_modules/ms/index.js'] }))
      expect(lookup(result).state).toBe('ARTIFACT_CONFIRMED')
      expect(lookup(result, 'node_modules/ms').state).not.toBe('ARTIFACT_CONFIRMED')
    },
  )

  it('does not let a scheme in sources override a declared prefix and select a different installation', async () => {
    const result = await linked(
      sourceMap({
        sourceRoot: '../node_modules/debug/',
        sources: ['webpack:///node_modules/ms/index.js'],
      }),
    )
    expect(result.summary.confirmed).toBe(0)
  })
})

describe('private map failures', () => {
  it.each([
    ['{', 'invalid-map'],
    [JSON.stringify(sourceMap({ mappings: '!' })), 'invalid-map'],
    [JSON.stringify(sourceMap({ file: 'unknown.js' })), 'orphan-map'],
  ])('diagnoses an unusable detached map %#', async (content, expected) => {
    const result = analyzeBuild(
      await buildInput({
        artifacts: [{ path: 'app.js', content: 'const a=1;' }],
        metadata: [],
        maps: [{ path: 'private/sidecar.map', content }],
      }),
    )
    expect(result.summary.confirmed).toBe(0)
    expect(result.issues).toContainEqual(
      expect.objectContaining({ code: expected, origin: 'private/sidecar.map' }),
    )
  })
})
