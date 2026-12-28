import { mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  analyzeBuild,
  analyzeBuildWithSources,
  artifactCoverage,
  parseBuildAnalysis,
  resolveNpm,
  verifyArtifact,
} from '../../src/index.js'
import { cli } from '../support/cli.js'
import { fixture, lookup, moduleId } from './support.js'

const code = 'globalThis.copied="payload";'
const filename = 'vendor.js'
const pkg = 'node_modules/debug/node_modules/ms'
const manifest = { name: 'ms', version: '2.1.3' }

function rollup(source: unknown, fields: Record<string, unknown> = {}) {
  return {
    path: 'rollup-output.json',
    data: [
      { type: 'chunk', fileName: 'app.js', modules: {} },
      { type: 'asset', fileName: filename, originalFileNames: [source], ...fields },
    ],
  }
}

function webpack(source: unknown, name = filename) {
  return {
    path: 'stats.json',
    data: {
      chunks: [{ id: 1, files: ['app.js'] }],
      assets: [{ name, chunks: [], info: { sourceFilename: source } }],
      modules: [],
    },
  }
}

async function setup(content = code) {
  const dir = await fixture()
  await mkdir(join(dir, pkg), { recursive: true })
  await writeFile(join(dir, pkg, 'package.json'), JSON.stringify(manifest))
  await writeFile(join(dir, moduleId), content)
  const graph = await resolveNpm({ projectDir: dir, includeDev: true })
  return {
    graph,
    directory: 'dist',
    completeMetadata: true,
    lockfile: 'package-lock.json',
    metadata: [rollup(moduleId)],
    artifacts: [
      { path: 'app.js', content: 'app()' },
      { path: filename, content },
    ],
  }
}

describe('named plugin copies', () => {
  it.each(['rollup', 'webpack'] as const)(
    'checks the exact installation for %s without loading project code',
    async (bundler) => {
      const input = await setup()
      const { graph, artifacts } = input
      const absolute = join(await realpath(graph.projectDir), moduleId)
      const metadata = [
        bundler === 'rollup' ? rollup(absolute) : webpack(moduleId.replaceAll('/', '\\')),
      ]
      const normal = analyzeBuild({ ...input, metadata })
      expect(normal.summary.confirmed).toBe(0)
      expect(normal.inputs.some((i) => i.provider === 'installation')).toBe(false)
      const result = await analyzeBuildWithSources({ ...input, metadata })
      expect(parseBuildAnalysis(JSON.stringify(result))).toEqual(result)
      expect(JSON.stringify(result)).not.toContain(graph.projectDir)
      expect(JSON.stringify(result)).not.toContain(code)
      expect(result.summary.confirmed).toBe(1)
      expect(result.completeMetadata).toBe(false)
      expect(lookup(result).state).toBe('ARTIFACT_CONFIRMED')
      expect(lookup(result).uncertainties.join(' ')).toContain('asset source named by the bundler')
      expect(lookup(result).uncertainties.join(' ')).not.toContain('embedded source')
      expect(lookup(result, 'node_modules/ms').state).not.toBe('ARTIFACT_CONFIRMED')
      expect(lookup(result).evidence).toContainEqual(
        expect.objectContaining({
          provider: bundler,
          signal: 'copied',
          module: moduleId,
          matchedSource: moduleId,
          artifact: filename,
          bytes: code.length,
        }),
      )
      expect(artifactCoverage(result).outputs.find((o) => o.path === filename)?.confirmed).toEqual([
        lookup(result).ref,
      ])
      expect(
        verifyArtifact(result, artifacts, { requireConfirmed: ['pkg:npm/ms@2.1.3'] })
          .requirements?.[0]?.status,
      ).toBe('met')
      const onlyMeta = await analyzeBuildWithSources({ ...input, metadata, method: 'metadata' })
      expect(onlyMeta.summary.confirmed).toBe(0)
      expect(onlyMeta.inputs.some((i) => i.provider === 'installation')).toBe(false)
    },
  )

  it('carries an exact copy through the CLI, both bound SBOMs and the confirmation gate', async () => {
    const {
      graph: { projectDir: dir },
    } = await setup()
    await writeFile(join(dir, filename), 'unrelated')
    await writeFile(join(dir, 'dist', filename), code)
    await writeFile(join(dir, 'rollup-output.json'), JSON.stringify(rollup(moduleId).data))
    const args = [
      'analyze-build',
      dir,
      '--metadata',
      'rollup-output.json',
      '--sbom-format',
      'both',
      '--format',
      'json',
    ]
    await rm(join(dir, 'dist', 'app.js.map'))
    await writeFile(join(dir, 'dist', 'app.js'), 'app()')
    const plain = await cli(args)
    expect(plain.code, plain.err).toBe(0)
    expect(JSON.parse(plain.out).summary.confirmed).toBe(0)
    const matched = await cli([...args, '--match-sources'])
    expect(matched.code, matched.err).toBe(0)
    expect(JSON.parse(matched.out).summary.confirmed).toBe(1)
    for (const ext of ['cdx', 'spdx']) {
      const file = join(dir, '.cradle', 'build', `artifact.${ext}.json`)
      expect(await readFile(file, 'utf8')).not.toContain(code)
      const checked = await cli([
        'verify-artifact',
        dir,
        '--sbom',
        file,
        '--require-binding',
        '--require-confirmed',
        'pkg:npm/ms@2.1.3',
      ])
      expect(checked.code, checked.err).toBe(0)
    }
  })

  it.each([false, true])(
    'discards an asset claim rejected by a second record (reverse %s)',
    async (reverse) => {
      const input = await setup()
      const stats = webpack(moduleId)
      const extra = { name: './vendor.js', chunks: [], size: code.length + 1 }
      const assets = [...stats.data.assets, extra]
      const report = await analyzeBuildWithSources({
        ...input,
        metadata: [
          { ...stats, data: { ...stats.data, assets: reverse ? assets.reverse() : assets } },
        ],
      })
      expect(report.issues.map((i) => i.code)).toContain('size-mismatch')
      expect(report.inputs.some((i) => i.provider === 'installation')).toBe(false)
      expect(report.summary.confirmed).toBe(0)
      expect(parseBuildAnalysis(JSON.stringify(report))).toEqual(report)
    },
  )

  it('accepts a legacy singular Rollup filename and harmless equivalent declarations', async () => {
    const input = await setup()
    const metadata = [
      rollup(moduleId, { originalFileNames: undefined, originalFileName: moduleId }),
      webpack(`./${moduleId}`),
    ]
    const a = await analyzeBuildWithSources({ ...input, metadata })
    expect(a.summary.confirmed).toBe(1)
    expect(parseBuildAnalysis(JSON.stringify(a))).toEqual(a)
  })

  it.each([
    [`/another/checkout/${moduleId}`],
    [`../${moduleId}`],
    [`file:///tmp/${moduleId}`],
    [`loader!${moduleId}`],
    ['node_modules/ms/index.js'],
    [`${moduleId}?raw`],
    ['node_modules/debug/../debug/node_modules/ms/index.js'],
    [moduleId.replace('index', '%69ndex')],
    [{}],
    [null],
    [''],
  ])('does not open a foreign or normalized alias %j', async (source) => {
    const input = await setup()
    const a = await analyzeBuildWithSources({ ...input, metadata: [rollup(source)] })
    expect(a.summary.confirmed).toBe(0)
    expect(a.inputs.some((i) => i.provider === 'installation')).toBe(false)
  })

  it.each(
    [
      [rollup(moduleId, { originalFileNames: [moduleId, 'src/other.js'] })],
      [rollup(moduleId, { originalFileName: 'src/other.js' })],
      [rollup(moduleId, { source: 'stale' })],
      [rollup(moduleId), webpack('src/other.js')],
      [webpack('src/other.js'), rollup(moduleId)],
      [webpack(moduleId), webpack('src/other.js', './vendor.js')],
    ].map((docs) => ({ docs })),
  )('does not confirm inconsistent or competing origins $docs', async ({ docs }) => {
    const input = await setup()
    const metadata = docs.map((doc, i) => ({ ...doc, path: `${i}.json` }))
    const a = await analyzeBuildWithSources({ ...input, metadata })
    expect(a.summary.confirmed).toBe(0)
    expect(a.inputs.some((i) => i.provider === 'installation')).toBe(false)
  })

  it.each([['/* comments only */'], ['   '], ['//# sourceMappingURL=file.js.map'], ['']])(
    'does not promote a matching placeholder %j',
    async (content) => {
      const input = await setup(content)
      const a = await analyzeBuildWithSources(input)
      expect(a.summary.confirmed).toBe(0)
    },
  )

  it.each([
    '{}',
    '{"name":"ms"}',
    '{"name":"ms","version":"2.0.0"}',
    '{"name":"other","version":"2.1.3"}',
    '{',
  ])('requires the exact manifest %s', async (raw) => {
    const input = await setup()
    await writeFile(join(input.graph.projectDir, pkg, 'package.json'), raw)
    const a = await analyzeBuildWithSources(input)
    expect(a.summary.confirmed).toBe(0)
    expect(a.issues.map((i) => i.code)).toContain('asset-source-unavailable')
  })

  it('rejects a stale same-size source, a symlink and an unavailable checkout', async () => {
    const input = await setup()
    const path = join(input.graph.projectDir, moduleId)
    await writeFile(path, code.replace('payload', 'changed'))
    const changed = await analyzeBuildWithSources(input)
    expect(changed.summary.confirmed).toBe(0)
    expect(changed.issues.map((i) => i.code)).toContain('asset-source-mismatch')
    await rm(path)
    await writeFile(join(input.graph.projectDir, 'private.js'), code)
    if (process.platform !== 'win32') {
      await symlink(join(input.graph.projectDir, 'private.js'), path)
      expect((await analyzeBuildWithSources(input)).summary.confirmed).toBe(0)
    }
    const graph = { ...input.graph, projectDir: join(input.graph.projectDir, 'absent') }
    const a = await analyzeBuildWithSources({ ...input, graph })
    expect(a.summary.confirmed).toBe(0)
    expect(a.issues.map((i) => i.code)).toContain('installation-unavailable')
  })

  it('validates evidence against the file, the export and the installed manifest', async () => {
    const input = await setup()
    const a = await analyzeBuildWithSources(input)
    expect(a.summary.confirmed).toBe(1)
    for (const field of ['digest', 'path', 'artifact', 'origin', 'manifest', 'method']) {
      const bad = structuredClone(a)
      const copy = lookup(bad).evidence.find((e) => e.signal === 'copied')
      if (!copy) throw new Error('Missing copy')
      const output = bad.artifacts.find((f) => f.path === filename)
      if (!output) throw new Error('Missing vendor file')
      if (field === 'digest') output.sha256 = '0'.repeat(64)
      if (field === 'path') copy.module = 'node_modules/ms/index.js'
      if (field === 'artifact') copy.artifact = 'app.js'
      if (field === 'origin') copy.origin = 'not-reported.json'
      if (field === 'manifest')
        bad.inputs = bad.inputs.filter((i) => i.path !== `${pkg}/package.json`)
      if (field === 'method') bad.method = 'metadata'
      expect(() => parseBuildAnalysis(JSON.stringify(bad)), field).toThrow()
    }
  })
})
