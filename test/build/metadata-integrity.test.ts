import { describe, expect, it } from 'vitest'
import { analyzeBuild, digest } from '../../src/core/build/analyze.js'
import { parseBuildAnalysis } from '../../src/core/build/document.js'
import { buildInput, code, lookup, metafile, moduleId, sourceMap } from './support.js'

async function read(data: unknown, mapped = false) {
  const result = analyzeBuild(
    await buildInput({
      method: mapped ? 'combined' : 'metadata',
      completeMetadata: true,
      metadata: [{ path: 'report.json', data }],
    }),
  )
  expect(parseBuildAnalysis(JSON.stringify(result))).toEqual(result)
  return result
}
const orphan = {
  name: moduleId,
  chunks: [],
  orphan: true,
  codeGenerated: false,
  usedExports: false,
}
const asset = { name: 'app.js', size: Buffer.byteLength(code), chunks: [0] }
const chunk = { id: 0, files: ['app.js'] }
const webpack = { assets: [asset], chunks: [chunk], modules: [orphan] }

describe('partial and mislabelled build exports', () => {
  it.each([
    ['esbuild', { files: {} }, 'expected inputs and outputs'],
    [
      'esbuild',
      { inputs: {}, outputs: { 'app.js': { bytes: 42 } } },
      'expected output inputs for app.js',
    ],
    [
      'rollup',
      { output: [{ type: 'chunk', fileName: 'app.js', modules: {} }, { type: 'asset' }] },
      'expected fileName',
    ],
    ['vite', { first: { file: 'app.js' }, broken: { src: 'lib.js' } }, 'missing file for broken'],
  ] as const)('rejects broken %s entries with a useful origin', async (bundler, data, detail) => {
    const input = await buildInput({
      method: 'metadata',
      completeMetadata: true,
      metadata: [{ path: 'report.json', data, bundler }],
    })
    expect(() => analyzeBuild(input)).toThrow(`Invalid build metadata in report.json: ${detail}`)
  })

  it('blocks an exclusion when a Webpack chunk cannot be identified', async () => {
    const analysis = await read({ ...webpack, chunks: [chunk, { files: ['app.js'] }] })
    expect(analysis.completeMetadata).toBe(false)
    expect(analysis.issues.map((i) => i.code)).toContain('missing-chunk')
    expect(lookup(analysis).state).not.toBe('EXCLUDED')
  })
})

describe('overlapping bundler exports', () => {
  const generated = { ...webpack, modules: [{ name: moduleId, chunks: [0], codeGenerated: true }] }
  const rendered = {
    output: [{ type: 'chunk', fileName: 'app.js', modules: { [moduleId]: { renderedLength: 4 } } }],
  }
  it.each([
    [{ ...metafile(0), ...generated }, ['esbuild', 'webpack']],
    [{ ...rendered, ...metafile(0) }, ['esbuild', 'rollup']],
    [{ ...webpack, ...rendered }, ['rollup', 'webpack']],
  ] as const)(
    'records conflicting observations from each matching provider',
    async (data, providers) => {
      const a = await read(data)
      expect(a.inputs.filter((i) => i.path === 'report.json').map((i) => i.provider)).toEqual(
        providers,
      )
      expect(a.issues.map((i) => i.code)).toContain('ambiguous-metadata')
      expect(a.completeMetadata).toBe(false)
      expect(lookup(a).state).toBe('UNKNOWN')
      expect(lookup(a).conflicts).toHaveLength(1)
    },
  )

  it.each(['esbuild', 'webpack'] as const)(
    'respects %s but does not close a mixed inventory',
    async (bundler) => {
      const data = { ...metafile(0), ...generated }
      const a = analyzeBuild(
        await buildInput({
          method: 'metadata',
          completeMetadata: true,
          metadata: [{ path: 'report.json', data, bundler }],
        }),
      )
      expect(parseBuildAnalysis(JSON.stringify(a))).toEqual(a)
      expect(a.inputs.filter((i) => i.path === 'report.json').map((i) => i.provider)).toEqual([
        bundler,
      ])
      expect(a.issues.map((i) => i.code)).toContain('ambiguous-metadata')
      expect(a.completeMetadata).toBe(false)
      expect(lookup(a).state).toBe(bundler === 'esbuild' ? 'UNKNOWN' : 'BUILD_INCLUDED')
    },
  )

  it('does not interpret an embedded Rollup source map as a Vite input', async () => {
    const a = await read({ ...rendered.output[0], map: sourceMap() })
    expect(a.completeMetadata).toBe(true)
    expect(a.issues).toEqual([])
    expect(lookup(a).state).toBe('BUILD_INCLUDED')
  })
})

describe('incomplete Webpack exports', () => {
  it.each(['extra.js', 'extra.css', 'plugin.mjs', 'module.cjs'])(
    'keeps unassociated plugin output %s open alongside a regular chunk',
    async (path) => {
      const data = { ...webpack, assets: [asset, { name: path, chunks: [] }] }
      const a = analyzeBuild(
        await buildInput({
          method: 'metadata',
          completeMetadata: true,
          metadata: [{ path: 'report.json', data }],
          artifacts: [
            { path: 'app.js', content: code },
            { path, content: 'payload' },
          ],
        }),
      )
      expect(a.issues.map((i) => i.code)).toContain('opaque-output')
      expect(a.completeMetadata).toBe(false)
      expect(lookup(a).state).toBe('UNKNOWN')
    },
  )

  it('accepts a file assigned to a chunk under another spelling in a child compilation', async () => {
    const a = await read({ assets: [{ name: './app.js', chunks: [] }], children: [webpack] })
    expect(a.issues).toEqual([])
    expect(a.completeMetadata).toBe(true)
    expect(lookup(a).state).toBe('EXCLUDED')
  })

  it.each([
    { chunks: [{ ...chunk, filteredModules: 1 }] },
    { assets: [{ children: [asset], filteredChildren: 1 }] },
    { children: [{ chunks: [{ ...chunk, filteredModules: 1 }] }] },
    { children: [{ modules: [], filteredAssets: 2 }] },
  ])('does not close when a nested record omits inputs %j', async (patch) => {
    const a = await read({ ...webpack, ...patch })
    expect(lookup(a).state).toBe('UNKNOWN')
    expect(a.completeMetadata).toBe(false)
    expect(a.issues.map((i) => i.code)).toContain('filtered-stats')
  })

  it.each([
    { modules: [orphan, { name: 'group', children: [], filteredChildren: 3 }] },
    { modules: [{ ...orphan, filteredModules: 1 }] },
  ])('explains partial module groups using the existing open-inventory code %j', async (patch) => {
    const a = await read({ ...webpack, ...patch })
    expect(a.completeMetadata).toBe(false)
    expect(lookup(a).state).toBe('UNKNOWN')
    expect(a.issues).toEqual([
      { code: 'open-inventory', origin: 'dist', detail: expect.stringMatching(/Webpack groups/) },
    ])
  })

  it.each([
    { chunks: [{ ...chunk, modules: {} }] },
    { chunks: [{ ...chunk, files: [null, 'app.js'] }] },
    { chunks: [{ ...chunk, filteredModules: -1 }] },
    { assets: [asset, null] },
    { assets: [asset, { name: '#only' }] },
    { assets: [{ ...asset, chunks: [{}] }] },
    { assets: [{ ...asset, children: 'bad' }] },
    { modules: [orphan, null] },
    { modules: [orphan, {}] },
    { modules: [{ ...orphan, chunks: [null] }] },
    { modules: [{ ...orphan, chunks: 1 }] },
    { children: [null] },
    { children: [{}] },
    { errors: [{}] },
  ])('keeps damaged stats open %j', async (patch) => {
    const a = await read({ ...webpack, ...patch })
    expect(a.summary.excluded).toBe(0)
    expect(a.completeMetadata).toBe(false)
    expect(a.issues.length).toBeGreaterThan(1)
  })

  it('still permits explicit exclusion with a complete child and empty filter counts', async () => {
    const a = await read({
      children: [
        {
          ...webpack,
          filteredAssets: 0,
          filteredModules: 0,
          assets: [
            { type: 'assets by path', name: '*.js', children: [asset], filteredChildren: 0 },
          ],
          chunks: [{ ...chunk, filteredModules: 0 }],
        },
      ],
    })
    expect(lookup(a).state).toBe('EXCLUDED')
    expect(a.issues).toEqual([])
  })

  it('does not treat a group name as a module in the chunk', async () => {
    const group = { type: 'modules by path', name: moduleId, children: [{ name: './src/app.ts' }] }
    const a = await read({ chunks: [{ ...chunk, modules: [group] }] })
    expect(lookup(a).state).toBe('RESOLVED')
  })

  it('reports an orphan that contradicts a real mapping', async () => {
    const a = await read(webpack, true)
    expect(lookup(a).state).toBe('UNKNOWN')
    expect(lookup(a).conflicts).toHaveLength(1)
    expect(a.completeMetadata).toBe(false)
  })
})

describe('conflicting output records', () => {
  it.each(['app.js', './app.js', 'dist/app.js'])(
    'withdraws incompatible Webpack claims regardless of path spelling %s',
    async (name) => {
      const bad = { ...asset, name, size: asset.size - 1 }
      for (const assets of [
        [asset, bad],
        [bad, asset],
      ]) {
        const a = await read({ ...webpack, assets, modules: [{ name: moduleId, chunks: [0] }] })
        expect(a.issues.map((i) => i.code)).toContain('size-mismatch')
        expect(lookup(a).state).toBe('UNKNOWN')
        expect(lookup(a).evidence.some((e) => e.signal === 'rendered')).toBe(false)
      }
    },
  )

  it('cannot disambiguate a source with a contradicted output claim', async () => {
    const data = {
      ...webpack,
      assets: [asset, { ...asset, size: 10 }],
      modules: [{ name: moduleId, chunks: [0] }],
    }
    const map = sourceMap({ sources: ['../virtual/node_modules/ms/index.js'] })
    const a = analyzeBuild(
      await buildInput({
        metadata: [{ path: 'stats.json', data }],
        artifacts: [
          { path: 'app.js', content: code },
          { path: 'app.js.map', content: JSON.stringify(map) },
        ],
      }),
    )
    expect(a.summary.confirmed).toBe(0)
    expect(lookup(a).state).toBe('UNKNOWN')
    expect(parseBuildAnalysis(JSON.stringify(a))).toEqual(a)
  })

  it('keeps a confirmed independent mapping even when asset sizes disagree', async () => {
    const a = await read(
      {
        ...webpack,
        assets: [asset, { ...asset, size: 10 }],
        modules: [{ name: moduleId, chunks: [0] }],
      },
      true,
    )
    expect(a.issues.map((i) => i.code)).toContain('size-mismatch')
    expect(lookup(a).state).toBe('ARTIFACT_CONFIRMED')
    expect(lookup(a).evidence.some((e) => e.signal === 'rendered')).toBe(false)
  })

  it('refuses different Rollup chunk descriptions for one local output', async () => {
    const a = await read([
      { fileName: 'app.js', type: 'chunk', modules: { [moduleId]: { renderedLength: 10 } } },
      { fileName: 'dist/app.js', type: 'chunk', modules: {} },
    ])
    expect(a.issues.map((i) => i.code)).toContain('duplicate-output')
    expect(lookup(a).state).toBe('UNKNOWN')
  })

  it('retains identical repeated chunk records', async () => {
    const record = {
      fileName: 'app.js',
      type: 'chunk',
      modules: { [moduleId]: { renderedLength: 10 } },
    }
    const a = await read([record, structuredClone(record)])
    expect(a.completeMetadata).toBe(true)
    expect(lookup(a).state).toBe('BUILD_INCLUDED')
  })

  it('refuses duplicate esbuild output paths with different contributions', async () => {
    const meta = metafile()
    const a = await read({ ...meta, outputs: { ...meta.outputs, 'app.js': { inputs: {} } } })
    expect(a.issues.map((i) => i.code)).toContain('duplicate-output')
    expect(lookup(a).state).toBe('UNKNOWN')
  })
})

describe('unreadable import edges', () => {
  it.each([null, 'script', '', 'Chunk', false])(
    'keeps an unknown Rollup type %j open',
    async (type) => {
      const a = await read({
        fileName: 'app.js',
        type,
        modules: { [moduleId]: { renderedLength: 0 } },
      })
      expect(a.issues.map((i) => i.code)).toContain('invalid-metadata')
      expect(lookup(a).state).toBe('UNKNOWN')
    },
  )

  it('does not trust the key of a Vite entry with a malformed explicit source', async () => {
    const a = await read({ [moduleId]: { file: 'app.js', src: ['other.js'] } })
    expect(a.issues.map((i) => i.code)).toContain('invalid-metadata')
    expect(lookup(a).evidence.some((e) => e.provider === 'vite')).toBe(false)
  })

  it.each([
    ['plugin.css', { source: 'a{}' }, 'opaque-output'],
    ['plugin.js', { source: 'a()' }, 'opaque-output'],
    ['plugin.txt', { source: 'b()' }, 'content-mismatch'],
    ['plugin.txt', { modules: { [moduleId]: { renderedLength: 8 } } }, 'invalid-metadata'],
    ['plugin.txt', { code: 'a()' }, 'invalid-metadata'],
  ] as const)(
    'does not close around an opaque or inconsistent asset %s %j',
    async (path, fields, issue) => {
      const content = path.endsWith('.css') ? 'a{}' : 'a()'
      const data = [
        { fileName: 'app.js', type: 'chunk', modules: { [moduleId]: { renderedLength: 0 } } },
        { fileName: path, type: 'asset', ...fields },
      ]
      const a = analyzeBuild(
        await buildInput({
          method: 'metadata',
          completeMetadata: true,
          metadata: [{ path: 'report.json', data }],
          artifacts: [
            { path: 'app.js', content: code },
            { path, content },
          ],
        }),
      )
      expect(parseBuildAnalysis(JSON.stringify(a))).toEqual(a)
      expect(a.issues.map((i) => i.code)).toContain(issue)
      expect(a.completeMetadata).toBe(false)
      expect(lookup(a).state).toBe('UNKNOWN')
    },
  )

  it.each([undefined, null, '1', -1, 0.1])(
    'invalid contribution %j is not a zero',
    async (bytesInOutput) => {
      const meta = metafile(0)
      const a = await read({
        ...meta,
        outputs: { 'app.js': { inputs: { [moduleId]: { bytesInOutput } } } },
      })
      expect(a.issues.map((i) => i.code)).toContain('missing-contribution')
      expect(lookup(a).state).toBe('UNKNOWN')
    },
  )

  it('cannot attribute a contribution to an empty local output', async () => {
    const a = analyzeBuild(
      await buildInput({
        method: 'metadata',
        completeMetadata: true,
        artifacts: [{ path: 'app.js', content: '' }],
      }),
    )
    expect(a.issues.map((i) => i.code)).toContain('empty-output')
    expect(lookup(a).state).toBe('UNKNOWN')
  })

  it.each([
    null,
    'missing.js',
    {},
    [false],
    [null],
    [{}],
    [{ path: 'x', external: 'yes' }],
    [{ path: 'x', kind: 'require-call' }],
  ])('keeps an esbuild inventory open for %j', async (imports) => {
    const meta = metafile(0)
    const a = await read({
      ...meta,
      outputs: { 'dist/app.js': { ...meta.outputs['dist/app.js'], imports } },
    })
    expect(a.completeMetadata).toBe(false)
    expect(lookup(a).state).toBe('UNKNOWN')
  })

  it.each([
    { imports: './later.js' },
    { dynamicImports: [null] },
    { moduleIds: false },
    { moduleIds: [1] },
    { referencedFiles: ['missing.wasm'] },
    { implicitlyLoadedBefore: ['missing.js'] },
    { code: 42 },
    { facadeModuleId: 5 },
  ])('keeps a Rollup inventory open for %j', async (fields) => {
    const a = await read({
      fileName: 'app.js',
      type: 'chunk',
      modules: { [moduleId]: { renderedLength: 0 } },
      ...fields,
    })
    expect(a.completeMetadata).toBe(false)
    expect(lookup(a).state).toBe('UNKNOWN')
  })

  it('accepts a null facade and complete local references', async () => {
    const a = await read({
      fileName: 'app.js',
      type: 'chunk',
      facadeModuleId: null,
      imports: [],
      referencedFiles: [],
      implicitlyLoadedBefore: [],
      modules: { [moduleId]: { renderedLength: 0 } },
    })
    expect(a.completeMetadata).toBe(true)
    expect(lookup(a).state).toBe('EXCLUDED')
  })
  it('reports invalid Vite edges without coercing arbitrary JSON objects to strings', async () => {
    const a = await read({
      'index.html': { file: 'app.js', imports: [{ toString: 'bogus' }], assets: 123, css: [null] },
    })
    expect(a.issues.map((i) => i.code)).toContain('invalid-metadata')
  })
})

describe('open inventory diagnostics', () => {
  it('distinguishes no export, multiple exports and a partial Vite manifest', async () => {
    for (const n of [0, 2]) {
      const metadata = Array.from({ length: n }, (_, i) => ({
        path: `meta-${i}.json`,
        data: metafile(),
      }))
      const a = analyzeBuild(await buildInput({ metadata, completeMetadata: true }))
      expect(a.issues.find((i) => i.code === 'open-inventory')?.detail).toContain(`received ${n}`)
    }
    const a = await read({ 'index.html': { file: 'app.js' } })
    expect(a.issues.find((i) => i.code === 'open-inventory')?.detail).toContain('Vite manifest')
  })
})

describe('a metadata export inside the measured artifact', () => {
  it('refuses a second digest for the same file at analysis and reload time', async () => {
    const data = metafile()
    const content = JSON.stringify(data, null, 2)
    const input = await buildInput({
      method: 'metadata',
      artifacts: [
        { path: 'app.js', content: code },
        { path: 'meta.json', content },
      ],
    })
    const doc = { path: 'dist/meta.json', data, sha256: digest(content) }
    const report = analyzeBuild({ ...input, metadata: [doc] })
    expect(lookup(report).state).toBe('BUILD_INCLUDED')
    expect(parseBuildAnalysis(JSON.stringify(report))).toEqual(report)
    const sha256 = digest('other')
    expect(() => analyzeBuild({ ...input, metadata: [{ ...doc, sha256 }] })).toThrow(/conflicting/i)
    const edited = report.inputs.find((i) => i.path === doc.path)
    if (!edited) throw new Error('No recorded metadata')
    edited.sha256 = sha256
    expect(() => parseBuildAnalysis(JSON.stringify(report))).toThrow()
  })

  it.each(['{}', '{not json', JSON.stringify(metafile(0))])(
    'ignores a disjoint metadata object for local content %s',
    async (content) => {
      const report = analyzeBuild(
        await buildInput({
          method: 'metadata',
          completeMetadata: true,
          artifacts: [
            { path: 'app.js', content: code },
            { path: 'meta.json', content },
          ],
          metadata: [{ path: 'dist/meta.json', data: metafile(), sha256: digest(content) }],
        }),
      )
      expect(report.completeMetadata).toBe(false)
      expect(report.issues.map((i) => i.code)).toContain('metadata-content-mismatch')
      expect(lookup(report).stages).not.toContain('BUILD_INCLUDED')
      expect(parseBuildAnalysis(JSON.stringify(report))).toEqual(report)
    },
  )
})
