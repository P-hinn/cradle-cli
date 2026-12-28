import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { hasWasmCode } from '../../src/core/build/payload.js'
import {
  analyzeBuild,
  analyzeBuildWithSources,
  artifactCoverage,
  parseBuildAnalysis,
  resolveNpm,
  verifyArtifact,
} from '../../src/index.js'
import { cli } from '../support/cli.js'
import { buildInput, fixture, lookup } from './support.js'

const pkg = 'node_modules/debug/node_modules/ms'
const header = '0061736d01000000'
const body = '0105016000017f030201000a06010400412a0b'
const moduleBytes = Buffer.from(header + body, 'hex')
const script = Buffer.from('globalThis.copied = "module";')

function viteResource(source: string, file: string) {
  return {
    'src/app.js': { src: 'src/app.js', file: 'app.js', isEntry: true, assets: [file] },
    [source]: { file, src: source },
  }
}

function esbuildResource(source: string, file: string, bytes: number) {
  return {
    inputs: { [source]: { bytes, imports: [] }, 'src/app.js': { bytes: 5 } },
    outputs: {
      'dist/app.js': {
        entryPoint: 'src/app.js',
        inputs: { 'src/app.js': { bytesInOutput: 2 }, [source]: { bytesInOutput: 3 } },
        imports: [{ path: `dist/${file}`, kind: 'file-loader' }],
        bytes: 5,
      },
      [`dist/${file}`]: {
        imports: [],
        exports: [],
        inputs: { [source]: { bytesInOutput: bytes } },
        bytes,
      },
    },
  }
}

async function sample(type: string, output: string, bytes: Buffer, bundler = 'rollup') {
  const dir = await fixture()
  const source = `${pkg}/resource.${type}`
  await mkdir(join(dir, pkg), { recursive: true })
  await writeFile(join(dir, pkg, 'package.json'), JSON.stringify({ name: 'ms', version: '2.1.3' }))
  await writeFile(join(dir, source), bytes)
  const graph = await resolveNpm({ projectDir: dir, includeDev: true })
  const data =
    bundler === 'vite'
      ? viteResource(source, output)
      : bundler === 'esbuild'
        ? esbuildResource(source, output, bytes.length)
        : bundler === 'webpack'
          ? {
              modules: [],
              chunks: [{ id: 1, files: ['app.js'] }],
              assets: [
                { name: output, chunks: [], size: bytes.length, info: { sourceFilename: source } },
              ],
            }
          : {
              output: [
                { type: 'chunk', fileName: 'app.js', modules: {} },
                { type: 'asset', fileName: output, originalFileNames: [source] },
              ],
            }
  const input = {
    graph,
    directory: 'dist',
    lockfile: 'package-lock.json',
    completeMetadata: true,
    metadata: [{ path: 'report.json', data }],
    artifacts: [
      { path: 'app.js', content: 'app()' },
      { path: output, content: bytes },
    ],
  }
  return { dir, source, input, data }
}

describe('copied WebAssembly modules', () => {
  it.each([
    ['empty', header],
    ['no functions', `${header}0a0100`],
    ['import only', `${header}010401600000020701016d01660000`],
    ['custom section with code-like bytes', `${header}0004000a0101`],
    ['truncated', header + body.slice(0, -2)],
    ['a fake code section', `${header}0a020101`],
    ['unrelated bytes', '0102030405060708090a010101'],
  ])('does not count %s as function payload', (_name, hex) => {
    expect(hasWasmCode(Buffer.from(hex, 'hex'))).toBe(false)
  })
  it('skips length-prefixed custom sections before the actual code section', () => {
    const prefix = `00810100${'ab'.repeat(128)}`
    expect(hasWasmCode(Buffer.from(header + prefix + body, 'hex'))).toBe(true)
  })
  it('abstains when the runtime has no validator', () => {
    vi.stubGlobal('WebAssembly', undefined)
    try {
      expect(hasWasmCode(moduleBytes)).toBe(false)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it.each(['rollup', 'webpack', 'vite', 'esbuild'])(
    'follows %s provenance through both SBOMs and a changed file',
    async (bundler) => {
      const { dir, data } = await sample('wasm', 'codec.bin', moduleBytes, bundler)
      await rm(join(dir, 'dist', 'app.js.map'))
      await writeFile(join(dir, 'dist', 'app.js'), 'app()')
      const file = join(dir, 'dist', 'codec.bin')
      await writeFile(file, moduleBytes)
      await writeFile(join(dir, 'report.json'), JSON.stringify(data))
      const args = [
        'analyze-build',
        dir,
        '--metadata',
        'report.json',
        '--sbom-format',
        'both',
        '--format',
        'json',
      ]
      const plain = await cli(args)
      expect(plain.code, plain.err).toBe(0)
      expect(JSON.parse(plain.out).summary.confirmed).toBe(0)
      const result = await cli([...args, '--match-sources'])
      expect(result.code, result.err).toBe(0)
      const analysis = parseBuildAnalysis(result.out)
      expect(analysis.completeMetadata).toBe(false)
      expect(analysis.summary.confirmed).toBe(1)
      expect(lookup(analysis).evidence).toContainEqual(
        expect.objectContaining({
          signal: 'copied',
          provider: bundler,
          artifact: 'codec.bin',
          matchedSource: `${pkg}/resource.wasm`,
          bytes: moduleBytes.length,
        }),
      )
      for (const format of ['cdx', 'spdx']) {
        const file = join(dir, '.cradle', 'build', `artifact.${format}.json`)
        const checked = await cli([
          'verify-artifact',
          dir,
          '--require-confirmed',
          'pkg:npm/ms@2.1.3',
          '--require-binding',
          '--sbom',
          file,
        ])
        expect(checked.code, checked.err).toBe(0)
      }
      const changed = await readFile(file)
      changed[changed.length - 2] = 43
      await writeFile(file, changed)
      expect((await cli(['verify-artifact', dir])).code).toBe(1)
      const again = await cli([...args, '--match-sources'])
      expect(again.code, again.err).toBe(0)
      expect(JSON.parse(again.out).summary.confirmed).toBe(0)
    },
  )
})

describe('Wasm file loaders', () => {
  it.each(['vite', 'esbuild'])('only confirms the resource itself for %s', async (bundler) => {
    const { input, source } = await sample('wasm', 'codec.bin', moduleBytes, bundler)
    const plain = analyzeBuild(input)
    expect(plain.summary.confirmed).toBe(0)
    expect(plain.inputs.some((i) => i.provider === 'installation')).toBe(false)
    for (const method of ['metadata', 'sourcemap', 'lockfile'] as const) {
      const read = await analyzeBuildWithSources({ ...input, method })
      expect(read.summary.confirmed).toBe(0)
      expect(read.inputs.some((i) => i.provider === 'installation')).toBe(false)
    }
    const a = await analyzeBuildWithSources(input)
    expect(parseBuildAnalysis(JSON.stringify(a))).toEqual(a)
    expect(a.completeMetadata).toBe(bundler === 'esbuild')
    const c = lookup(a)
    expect(c.state).toBe('ARTIFACT_CONFIRMED')
    expect(c.evidence.filter((e) => e.signal === 'copied')).toEqual([
      expect.objectContaining({
        provider: bundler,
        module: source,
        artifact: 'codec.bin',
        reliability: 'strong',
      }),
    ])
    const files = artifactCoverage(a).outputs
    expect(files.find((f) => f.path === 'codec.bin')?.confirmed).toEqual([c.ref])
    expect(files.find((f) => f.path === 'app.js')?.confirmed).toEqual([])
    expect(
      verifyArtifact(a, input.artifacts, { requireConfirmed: ['pkg:npm/ms@2.1.3'] }).status,
    ).toBe('match')
  })

  it.each(['vite', 'esbuild'])(
    'requires the %s output record behind a stored copy',
    async (bundler) => {
      const { input } = await sample('wasm', 'codec.bin', moduleBytes, bundler)
      const a = await analyzeBuildWithSources(input)
      const claim = lookup(a).evidence.find(
        (e) => e.provider === bundler && e.artifact === 'codec.bin' && e.signal !== 'copied',
      )
      if (!claim) throw Error('Missing metadata association')
      expect(parseBuildAnalysis(JSON.stringify(a))).toEqual(a)
      claim.module = 'node_modules/debug/node_modules/ms/a-different-file.wasm'
      expect(() => parseBuildAnalysis(JSON.stringify(a))).toThrow()
    },
  )

  it.each(['vite', 'esbuild'])(
    'does not generalize a %s loader to ordinary scripts',
    async (bundler) => {
      const { input } = await sample('js', 'worker.bin', script, bundler)
      const a = await analyzeBuildWithSources(input)
      expect(a.summary.confirmed).toBe(0)
      expect(a.inputs.some((i) => i.provider === 'installation')).toBe(false)
    },
  )

  it.each(['source', 'key', 'entry', 'dynamic', 'other', 'missing', 'malformed', 'imports', 'css'])(
    'ignores Vite hints with a conflicting or absent field (%s)',
    async (mode) => {
      const file = 'codec.bin'
      const { input, source } = await sample('wasm', file, moduleBytes)
      const row = { file, src: source }
      const data: Record<string, unknown> = viteResource(source, file)
      switch (mode) {
        case 'source':
          data[source] = { ...row, src: 'src/codec.wasm' }
          break
        case 'key':
          delete data[source]
          data['src/codec.wasm'] = row
          break
        case 'entry':
          data[source] = { ...row, isEntry: true }
          break
        case 'dynamic':
          data[source] = { ...row, isDynamicEntry: true }
          break
        case 'other':
          data.other = { file, src: 'other.wasm' }
          break
        case 'missing':
          data[source] = { file }
          break
        case 'malformed':
          data[source] = { ...row, isEntry: 0 }
          break
        case 'imports':
          data[source] = { ...row, imports: ['src/app.js'] }
          break
        case 'css':
          data[source] = { ...row, css: ['app.js'] }
          break
      }
      const a = await analyzeBuildWithSources({
        ...input,
        metadata: [{ path: 'manifest.json', data }],
      })
      expect(a.summary.confirmed).toBe(0)
      expect(a.inputs.some((i) => i.provider === 'installation')).toBe(false)
      expect(parseBuildAnalysis(JSON.stringify(a))).toEqual(a)
    },
  )

  it.each([
    'partial',
    'multiple',
    'input-bytes',
    'output-bytes',
    'import',
    'source-import',
    'source-format',
    'export',
    'entry',
    'size',
    'empty',
    'missing',
  ])(
    'ignores esbuild records with incomplete or contradictory contributions (%s)',
    async (mode) => {
      const file = 'codec.wasm'
      const { input, source } = await sample('wasm', file, moduleBytes)
      const bytes = moduleBytes.length
      const { inputs, outputs } = esbuildResource(source, file, bytes)
      const origin: Record<string, unknown> = { ...inputs }
      const row: Record<string, unknown> = { ...outputs[`dist/${file}`] }
      const contribution = (n: number) => ({ [source]: { bytesInOutput: n } })
      switch (mode) {
        case 'partial':
          row.inputs = contribution(bytes - 1)
          break
        case 'multiple':
          row.inputs = { ...contribution(bytes), 'src/app.js': { bytesInOutput: 0 } }
          break
        case 'input-bytes':
          origin[source] = { bytes: bytes + 1 }
          break
        case 'output-bytes':
          delete row.bytes
          break
        case 'import':
          row.imports = [{ path: 'dist/app.js' }]
          break
        case 'source-import':
          origin[source] = { bytes, imports: [{ path: 'src/app.js' }] }
          break
        case 'source-format':
          origin[source] = { bytes, format: 'esm' }
          break
        case 'export':
          row.exports = ['default']
          break
        case 'entry':
          row.entryPoint = source
          break
        case 'size':
          row.bytes = bytes - 1
          break
        case 'empty':
          row.inputs = {}
          break
        case 'missing':
          delete origin[source]
          break
      }
      const data = { inputs: origin, outputs: { ...outputs, [`dist/${file}`]: row } }
      const a = await analyzeBuildWithSources({
        ...input,
        metadata: [{ path: 'metafile.json', data }],
      })
      expect(a.summary.confirmed).toBe(0)
      expect(a.inputs.some((i) => i.provider === 'installation')).toBe(false)
      expect(parseBuildAnalysis(JSON.stringify(a))).toEqual(a)
    },
  )

  it('does not apply an esbuild zero to a renamed opaque output', async () => {
    const file = 'codec.resource'
    const { input, source } = await sample('wasm', file, moduleBytes)
    const data = {
      inputs: { [source]: { bytes: moduleBytes.length } },
      outputs: {
        'dist/app.js': { inputs: {} },
        [`dist/${file}`]: { bytes: moduleBytes.length, inputs: { [source]: { bytesInOutput: 0 } } },
      },
    }
    const a = analyzeBuild({ ...input, metadata: [{ path: 'metafile.json', data }] })
    expect(lookup(a).state).toBe('UNKNOWN')
    expect(a.issues.map((i) => i.code)).toContain('opaque-output')
    expect(a.completeMetadata).toBe(false)
  })
})

describe('distributed packages with Wasm payloads', () => {
  const manifest = {
    path: `${pkg}/package.json`,
    content: JSON.stringify({ name: 'ms', version: '2.1.3' }),
  }
  const wasm = { path: `${pkg}/lib/codec.wasm`, content: moduleBytes }
  const oversized = Buffer.concat([
    Buffer.from(`${header}0080808002`, 'hex'),
    Buffer.alloc(4 * 1024 * 1024),
    Buffer.from(body, 'hex'),
  ])

  it('uses the nearest shipped manifest without installation reads', async () => {
    const root = {
      path: 'node_modules/debug/package.json',
      content: JSON.stringify({ name: 'debug', version: '4.3.4' }),
    }
    const input = await buildInput({ metadata: [], artifacts: [root, manifest, wasm] })
    const a = analyzeBuild(input)
    const hit = lookup(a)
    expect(a.summary.confirmed).toBe(1)
    expect(hit.state).toBe('ARTIFACT_CONFIRMED')
    expect(hit.evidence).toContainEqual(
      expect.objectContaining({
        artifact: wasm.path,
        origin: manifest.path,
        signal: 'copied',
        provider: 'artifact',
        bytes: moduleBytes.length,
      }),
    )
    expect(a.artifacts.find((f) => f.path === wasm.path)?.kind).toBe('asset')
    expect(a.inputs.some((i) => i.provider === 'installation')).toBe(false)
    expect(parseBuildAnalysis(JSON.stringify(a))).toEqual(a)
    expect(artifactCoverage(a).outputs.find((o) => o.path === wasm.path)?.confirmed).toEqual([
      hit.ref,
    ])
    expect(analyzeBuild({ ...input, artifacts: [root, wasm] }).summary.confirmed).toBe(0)
    expect(analyzeBuild({ ...input, method: 'metadata' }).summary.confirmed).toBe(0)
    expect(analyzeBuild({ ...input, method: 'sourcemap' }).summary.confirmed).toBe(0)
    const fake = structuredClone(a)
    const evidence = lookup(fake).evidence.find((e) => e.signal === 'copied')
    if (!evidence) throw Error('Missing copy')
    evidence.origin = root.path
    expect(() => parseBuildAnalysis(JSON.stringify(fake))).toThrow()
  })

  it.each([
    ['truncated', moduleBytes.subarray(0, -1)],
    ['no functions', Buffer.from(header, 'hex')],
    ['unrelated', script],
    ['too large', oversized],
  ] as const)('leaves a %s Wasm payload unconfirmed', async (_name, content) => {
    const a = analyzeBuild(
      await buildInput({ metadata: [], artifacts: [manifest, { ...wasm, content }] }),
    )
    expect(a.summary.confirmed).toBe(0)
    expect(a.issues.map((i) => i.code)).toContain('empty-copy')
    expect(parseBuildAnalysis(JSON.stringify(a))).toEqual(a)
  })

  it('keeps native binaries, unnamed resources and files outside packages unconfirmed', async () => {
    for (const path of [`${pkg}/module.node`, `${pkg}/module.bin`, `${pkg}/module`, 'codec.wasm']) {
      const a = analyzeBuild(
        await buildInput({ metadata: [], artifacts: [manifest, { path, content: moduleBytes }] }),
      )
      expect(a.summary.confirmed).toBe(0)
    }
  })

  it('can confirm and re-verify an unbundled package with only a Wasm implementation', async () => {
    const dir = await fixture()
    await rm(join(dir, 'metafile.json'))
    await rm(join(dir, 'dist', 'app.js'))
    await rm(join(dir, 'dist', 'app.js.map'))
    await mkdir(join(dir, 'dist', pkg, 'lib'), { recursive: true })
    await writeFile(join(dir, 'dist', manifest.path), manifest.content)
    const binary = join(dir, 'dist', wasm.path)
    await writeFile(binary, wasm.content)
    const args = ['analyze-build', dir, '--format', 'json', '--sbom-format', 'both']
    const result = await cli(args)
    expect(result.code, result.err).toBe(0)
    const a = parseBuildAnalysis(result.out)
    expect(a.summary.confirmed).toBe(1)
    expect(a.issues).toEqual([])
    expect(a.artifacts).toHaveLength(2)
    expect(a.artifacts.some((i) => 'payload' in i)).toBe(false)
    for (const format of ['cdx', 'spdx']) {
      const verify = await cli([
        'verify-artifact',
        dir,
        '--sbom',
        `.cradle/build/artifact.${format}.json`,
        '--require-binding',
        '--require-confirmed',
        'pkg:npm/ms@2.1.3',
      ])
      expect(verify.code, verify.err).toBe(0)
    }
    await writeFile(binary, oversized)
    expect((await cli(['verify-artifact', dir])).code).toBe(1)
    const after = await cli(args)
    expect(after.code, after.err).toBe(0)
    expect(parseBuildAnalysis(after.out).summary.confirmed).toBe(0)
  })
})

describe('renamed resources', () => {
  it.each(['rollup', 'webpack'])('checks the named local resource for %s', async (bundler) => {
    for (const [type, path, bytes] of [
      ['js', 'worker', script],
      ['mjs', 'worker.bundle', script],
      ['css', 'style.bin', Buffer.from('.app{color:red}')],
      ['wasm', 'lib.wasm', moduleBytes],
    ] as const) {
      const { input, source } = await sample(type, path, bytes, bundler)
      const normal = analyzeBuild(input)
      expect(normal.completeMetadata).toBe(false)
      expect(normal.issues.map((i) => i.code)).toContain('opaque-output')
      expect(normal.inputs.some((i) => i.provider === 'installation')).toBe(false)
      const a = await analyzeBuildWithSources(input)
      expect(parseBuildAnalysis(JSON.stringify(a))).toEqual(a)
      expect(lookup(a).state).toBe('ARTIFACT_CONFIRMED')
      expect(artifactCoverage(a).outputs.find((o) => o.path === path)?.confirmed).toEqual([
        lookup(a).ref,
      ])
      expect(verifyArtifact(a, input.artifacts).status).toBe('match')
      expect(a.inputs.map((i) => i.path)).toContain(source)
    }
  })
  it.each([
    ['wasm', 'module.wasm', Buffer.from(header, 'hex')],
    ['wasm', 'module.wasm', Buffer.from('not a valid wasm module')],
    ['wasm', 'module.js', moduleBytes],
    ['js', 'module.wasm', script],
    ['js', 'native.node', script],
    ['js', 'package.json', script],
    ['js', 'worker.bin', Buffer.from('/* no payload */')],
    ['js', 'worker', Buffer.from([0xff])],
    ['css', 'style', Buffer.from(' /* theme */ ')],
    ['txt', 'module.wasm', moduleBytes],
  ] as const)('leaves %s reported as %s open without usable code', async (type, path, bytes) => {
    const { input } = await sample(type, path, bytes)
    const analysis = await analyzeBuildWithSources(input)
    expect(analysis.completeMetadata).toBe(false)
    expect(analysis.summary.confirmed).toBe(0)
    expect(parseBuildAnalysis(JSON.stringify(analysis))).toEqual(analysis)
  })
})
