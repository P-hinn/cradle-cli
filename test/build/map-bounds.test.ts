import { describe, expect, it } from 'vitest'
import { analyzeBuild } from '../../src/core/build/analyze.js'
import { parseBuildAnalysis } from '../../src/core/build/document.js'
import { mappedSources } from '../../src/core/build/mappings.js'
import { buildInput, code, lookup, metafile, moduleId, sourceMap } from './support.js'

const nested = `../${moduleId}`
const root = '../node_modules/ms/index.js'

function files(map: unknown) {
  return [
    { path: 'app.js', content: code },
    { path: 'app.js.map', content: JSON.stringify(map) },
  ]
}

describe('source map coordinate checks', () => {
  it.each([
    ['AAEA', 'x'],
    ['AAAE', 'x'],
    ['AAAG', '😀'],
    ['AACA', 'x'],
    ['AAAC', ''],
    ['AAAA,CAAE', 'x'],
    ['AAAA,CAAC,CAEA', 'x'],
  ])(
    'withholds the affected source for impossible original coordinates %s in %j',
    async (mappings, source) => {
      const map = sourceMap({ sources: [nested], mappings, sourcesContent: [source] })
      const analysis = analyzeBuild(await buildInput({ artifacts: files(map), metadata: [] }))
      expect(lookup(analysis).state).toBe('UNKNOWN')
      expect(lookup(analysis).evidence).toContainEqual(
        expect.objectContaining({
          origin: 'dist/app.js.map',
          signal: 'listed',
          positions: 0,
          detail: expect.stringMatching(/original position/i),
        }),
      )
      expect(analysis.issues).toContainEqual(
        expect.objectContaining({
          code: 'source-position-mismatch',
          origin: 'dist/app.js.map',
          detail: expect.stringContaining(moduleId),
        }),
      )
      expect(parseBuildAnalysis(JSON.stringify(analysis))).toEqual(analysis)
    },
  )

  it('keeps independent sources and contributions while opening the inventory', async () => {
    const map = sourceMap({
      sources: [nested, root],
      mappings: 'AAEA,CCFA',
      sourcesContent: ['private', 'other'],
    })
    const analysis = analyzeBuild(
      await buildInput({ artifacts: files(map), completeMetadata: true }),
    )
    expect(lookup(analysis).state).toBe('BUILD_INCLUDED')
    expect(lookup(analysis, 'node_modules/ms').state).toBe('ARTIFACT_CONFIRMED')
    expect(analysis.completeMetadata).toBe(false)
    expect(analysis.issues.map((i) => i.code)).toEqual([
      'source-position-mismatch',
      'open-inventory',
    ])
    expect(JSON.stringify(analysis)).not.toContain('private')
    expect(parseBuildAnalysis(JSON.stringify(analysis))).toEqual(analysis)
  })

  it('never draws exclusions from disputed coordinates and a reported zero contribution', async () => {
    const map = sourceMap({ sources: [nested], mappings: 'AAEA', sourcesContent: ['x'] })
    const analysis = analyzeBuild(
      await buildInput({
        artifacts: files(map),
        completeMetadata: true,
        metadata: [{ path: 'meta.json', data: metafile(0) }],
      }),
    )
    expect(analysis.summary.states.EXCLUDED).toBe(0)
    expect(analysis.completeMetadata).toBe(false)
    expect(lookup(analysis).state).toBe('UNKNOWN')
  })

  it.each([undefined, null, [], [null], ['😀'], ['ab']])(
    'allows missing content or an original end sentinel in %j',
    async (content) => {
      const map = sourceMap({ sources: [nested], mappings: 'AAAE', sourcesContent: content })
      const a = analyzeBuild(await buildInput({ artifacts: files(map), metadata: [] }))
      expect(lookup(a).state).toBe('ARTIFACT_CONFIRMED')
      expect(a.issues).toEqual([])
    },
  )

  it.each(['\r\n', '\r', '\n', '\u2028', '\u2029'])(
    'honors line breaks %j, backwards original deltas and UTF-16',
    async (sep) => {
      const map = sourceMap({
        sources: [nested],
        mappings: 'AAEE,CAFD,CACA',
        sourcesContent: [['x', 'y', '😀'].join(sep)],
      })
      const a = analyzeBuild(await buildInput({ artifacts: files(map), metadata: [] }))
      expect(lookup(a).evidence.find((e) => e.signal === 'mapped')?.positions).toBe(3)
      expect(a.issues).toEqual([])
    },
  )

  it('checks long sources across sparse pages and backwards deltas', () => {
    const embedded = `x${'\n'.repeat(8193)}😀`
    const read = (mappings: string) =>
      mappedSources(
        sourceMap({ sources: [nested], sourcesContent: [embedded], mappings }),
        'abcd',
        'dist',
        '/tmp',
      )[0]
    // 8193:2, 0:1, 4095:0, 4096:0. Only the first and last lines contain text.
    expect(read('AAigQE,CAjgQD,CA+/HD,CACA')?.positions).toBe(4)
    expect(read('AAggIC,CAhgIA,CA+/HD,CACA')).toMatchObject({
      positions: 0,
      mismatch: { line: 4096, column: 1 },
    })
  })

  it('keeps a second independent record for the same module', async () => {
    const map = sourceMap({
      sources: [nested, nested],
      mappings: 'AAEA,CCFA',
      sourcesContent: ['short', 'valid'],
    })
    const a = analyzeBuild(await buildInput({ artifacts: files(map), metadata: [] }))
    const row = lookup(a)
    expect(row.delivery).toBe('confirmed')
    const signals = row.evidence
      .filter((e) => e.provider === 'sourcemap')
      .map((e) => [e.signal, e.positions])
    expect(signals).toEqual(
      expect.arrayContaining([
        ['listed', 0],
        ['mapped', 1],
      ]),
    )
    expect(parseBuildAnalysis(JSON.stringify(a))).toEqual(a)
  })

  it('treats a malformed source content field as inconsistent data', async () => {
    for (const sourcesContent of [42, {}, [true], ['x', {}]]) {
      const a = analyzeBuild(
        await buildInput({ artifacts: files(sourceMap({ sourcesContent })), metadata: [] }),
      )
      expect(a.issues.map((issue) => issue.code)).toContain('invalid-map')
      expect(lookup(a).delivery).toBe('unknown')
    }
  })

  it('resets the original source index and content for each indexed section', async () => {
    const first = sourceMap({ sources: [nested], mappings: 'AACA', sourcesContent: ['x'] })
    const second = sourceMap({ sources: [root], mappings: 'AACA', sourcesContent: ['x\ny'] })
    const map = {
      version: 3,
      sections: [
        { offset: { line: 0, column: 0 }, map: first },
        { offset: { line: 0, column: 1 }, map: second },
      ],
    }
    const a = analyzeBuild(await buildInput({ artifacts: files(map), metadata: [] }))
    expect(lookup(a).state).toBe('UNKNOWN')
    expect(lookup(a, 'node_modules/ms').state).toBe('ARTIFACT_CONFIRMED')
  })

  it('does not count generated whitespace, empty lines or the directive', () => {
    const lines = [' ', '', 'a', '//# sourceMappingURL=app.js.map']
    for (const separator of ['\r\n', '\r', '\n', '\u2028', '\u2029']) {
      const map = sourceMap({ sources: [nested], mappings: 'AAAA;AAAA;AAAA;AAAA' })
      expect(mappedSources(map, lines.join(separator), 'dist', '/tmp')[0]?.positions).toBe(1)
    }
  })
})
