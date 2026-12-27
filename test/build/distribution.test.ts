import { cp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  analyzeBuild,
  artifactCoverage,
  parseBuildAnalysis,
  verifyArtifact,
} from '../../src/index.js'
import { cli, scratch } from '../support/cli.js'
import { buildInput, code, lookup, metafile } from './support.js'

describe('artifact coverage in both directions', () => {
  it('ignores sidecars for coverage and never promotes the same installation in a different chunk', async () => {
    const base = await buildInput()
    const second = metafile(3, 'dist/other.js')
    const metadata = [
      {
        path: 'm.json',
        data: { inputs: second.inputs, outputs: { ...metafile().outputs, ...second.outputs } },
      },
    ]
    const artifacts = [
      ...base.artifacts,
      { path: 'other.js', content: code.replace('app.js.map', 'not.js.map') },
      { path: 'icon.png', content: new Uint8Array([0, 5]) },
    ]
    const input = { ...base, artifacts, metadata }
    const analysis = analyzeBuild(input)
    const other = lookup(analysis, 'node_modules/ms').ref
    const ref = lookup(analysis).ref
    expect(artifactCoverage(analysis)).toEqual({
      outputs: [
        { path: 'app.js', kind: 'code', confirmed: [ref], buildOnly: [], unresolved: [other] },
        { path: 'icon.png', kind: 'asset', confirmed: [], buildOnly: [], unresolved: [] },
        { path: 'other.js', kind: 'code', confirmed: [], buildOnly: [ref], unresolved: [] },
      ],
      withConfirmations: 1,
      buildOnly: 1,
      unattributed: 1,
    })
    const verification = verifyArtifact(analysis, [])
    expect(verification.referenceCoverage).toEqual(artifactCoverage(analysis))
    expect(verification.changes).toHaveLength(4)
  })
  it('keeps contradicted evidence out of confirmed occurrences', async () => {
    const analysis = analyzeBuild(
      await buildInput({ metadata: [{ path: 'm.json', data: metafile(0) }] }),
    )
    const coverage = artifactCoverage(analysis)
    expect(coverage.withConfirmations).toBe(0)
    expect(coverage.outputs[0]?.unresolved).toContain(lookup(analysis).ref)
  })
  it('runs the checked-in esbuild example through the CLI, including an alias and a dynamic chunk', async () => {
    const dir = await scratch()
    await cp('examples/artifact-analysis', dir, {
      recursive: true,
      filter: (path) => !path.endsWith('.cradle'),
    })
    const args = ['analyze-build', dir, '--artifact', 'output', '--sbom-format', 'both']
    const res = await cli([...args, '--format', 'json'])
    expect(res.code, res.err).toBe(0)
    const analysis = parseBuildAnalysis(res.out)
    expect(analysis.summary).toMatchObject({
      confirmed: 5,
      unresolved: 4,
      excluded: 0,
      conflicts: 0,
    })
    expect(analysis.inputs.every((e) => e.sha256)).toBe(true)
    const { outputs } = artifactCoverage(analysis)
    expect(outputs.map((row) => row.confirmed.length)).toEqual([2, 3])
    expect(lookup(analysis, 'node_modules/local-alias')).toMatchObject({
      name: 'real-dependency',
      delivery: 'confirmed',
    })
    const verified = await cli([
      'verify-artifact',
      dir,
      '--artifact',
      'output',
      '--sbom',
      '.cradle/build/artifact.spdx.json',
      '--format',
      'json',
    ])
    expect(verified.code, verified.err).toBe(0)
    expect(JSON.parse(verified.out).comparison.binding).toBe('match')
    expect(JSON.parse(verified.out).referenceCoverage.outputs).toEqual(outputs)
    const html = await readFile(join(dir, '.cradle', 'build', 'report.html'), 'utf8')
    expect(html).toContain('Package evidence by output file')
    expect(html).not.toContain('payload_')
    for (const format of ['text', 'markdown', 'html']) {
      const review = await cli([...args, '--format', format])
      expect(review.out).toContain('Package evidence by output file')
    }
  })
})

describe('other package managers and monorepos', () => {
  it.each([
    ['pnpm-basic', 'node_modules/.pnpm/debug@4.3.7/node_modules/debug/src/index.js'],
    ['yarn-classic-basic', 'node_modules/debug/src/index.js'],
    ['yarn-berry-basic', 'node_modules/debug/src/index.js'],
  ])('binds a supplied chunk to the version resolved by %s', async (name, source) => {
    const dir = await scratch()
    await cp(join('test/fixtures', name), dir, {
      recursive: true,
      filter: (path) => !path.endsWith('.cradle'),
    })
    await mkdir(join(dir, 'dist'))
    await writeFile(join(dir, 'dist', 'app.js'), code)
    await writeFile(
      join(dir, 'dist', 'app.js.map'),
      JSON.stringify({
        version: 3,
        file: 'app.js',
        sources: [`../${source}`],
        names: [],
        mappings: 'AAAA',
      }),
    )
    const result = await cli(['analyze-build', dir, '--format', 'json'])
    expect(result.code, result.err).toBe(0)
    const a = parseBuildAnalysis(result.out)
    expect(
      a.components.filter((c) => c.delivery === 'confirmed').map((c) => `${c.name}@${c.version}`),
    ).toEqual(['debug@4.3.7'])
    expect(a.summary.excluded).toBe(0)
  })
  it('limits the project graph to a selected member and resolves a sibling workspace', async () => {
    const dir = await scratch()
    await cp('test/fixtures/npm-workspaces', dir, {
      recursive: true,
      filter: (path) => !path.endsWith('.cradle'),
    })
    const dest = join(dir, 'packages', 'ui', 'output')
    await mkdir(dest, { recursive: true })
    await writeFile(join(dest, 'app.js'), code)
    await writeFile(
      join(dest, 'app.js.map'),
      JSON.stringify({
        version: 3,
        file: 'app.js',
        sources: ['../../core/src/lib.js'],
        names: [],
        mappings: 'AAAA',
      }),
    )
    const res = await cli([
      'analyze-build',
      dir,
      '--workspace',
      '@acme/ui',
      '--artifact',
      'packages/ui/output',
      '--format',
      'json',
    ])
    expect(res.code, res.err).toBe(0)
    const analysis = parseBuildAnalysis(res.out)
    expect(analysis.project.name).toBe('@acme/ui')
    expect(lookup(analysis, 'packages/core').state).toBe('ARTIFACT_CONFIRMED')
    expect(analysis.components.some((c) => c.name === '@sindresorhus/is')).toBe(false)
    expect(analysis.inputs.map((i) => i.path)).toContain('packages/ui/package.json')
    expect(analysis.components.map((c) => c.name)).not.toContain('@acme/ui')
    expect(lookup(analysis, 'packages/core').evidence).toContainEqual(
      expect.objectContaining({
        origin: 'packages/ui/package.json',
        signal: 'declared',
        module: '@acme/core',
      }),
    )
  })
})
