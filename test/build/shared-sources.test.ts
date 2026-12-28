import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseBuildAnalysis } from '../../src/core/build/document.js'
import {
  analyzeBuild,
  analyzeBuildWithSources,
  buildBom,
  buildSpdx,
  compareBuilds,
  resolveNpm,
  sbomQuality,
} from '../../src/index.js'
import { cli, scratch } from '../support/cli.js'
import { copyProject } from '../support/fixtures.js'
import { buildInput, code, fixture, lookup, metafile, moduleId, sourceMap } from './support.js'

const root = 'node_modules/ms/index.js'
const alias = 'node_modules/third-ms/index.js'
const partial = 'virtual/node_modules/ms/index.js'
const text = 'export const a=1;'

// Two different releases contain the same file. Only the root release differs.
async function inspect(mapped: string, rendered?: string, review = false) {
  const dir = await fixture()
  for (const file of ['package-lock.json', 'package.json']) {
    const path = join(dir, file)
    const doc = JSON.parse(await readFile(path, 'utf8'))
    const manifest = doc.packages?.[''] ?? doc
    manifest.dependencies['third-ms'] = 'npm:ms@3.0.0'
    if (doc.packages) doc.packages['node_modules/third-ms'] = { name: 'ms', version: '3.0.0' }
    await writeFile(path, JSON.stringify(doc))
  }
  for (const [id, version] of [
    [root, '2.0.0'],
    [moduleId, '2.1.3'],
    [alias, '3.0.0'],
  ] as const) {
    const location = join(dir, posix.dirname(id))
    await mkdir(location, { recursive: true })
    await writeFile(join(location, 'package.json'), JSON.stringify({ name: 'ms', version }))
    await writeFile(join(dir, id), id === root ? 'export const a=2;' : text)
  }
  await writeFile(
    join(dir, 'dist', 'app.js.map'),
    JSON.stringify(
      sourceMap({
        sources: [`../${mapped}`],
        sourcesContent: [text],
      }),
    ),
  )
  const meta = join(dir, 'metafile.json')
  if (rendered) await writeFile(meta, JSON.stringify(metafile()).replaceAll(moduleId, rendered))
  else await rm(meta)
  const args = [
    'analyze-build',
    dir,
    '--format',
    'json',
    ...(rendered ? ['--complete-metadata'] : []),
  ]
  const result = await cli([...args, review ? '--review-versions' : '--match-sources'])
  expect(result.code, result.err).toBe(0)
  expect(result.out).not.toContain(text)
  expect(result.out).not.toContain('matchingRefs')
  const analysis = parseBuildAnalysis(result.out)
  expect(analysis.reviewVersions).toBe(review || undefined)
  expect(analysis.inputs.filter((i) => i.provider === 'installation')).toHaveLength(6)
  return analysis
}

describe('mapped bytes shared by several competing releases', () => {
  it.each([
    [root, undefined, 'UNKNOWN'],
    [root, root, 'BUILD_INCLUDED'],
    [root, moduleId, 'UNKNOWN'],
    [partial, root, 'BUILD_INCLUDED'],
  ] as const)(
    'rejects an incompatible installation from map %s and metadata %s',
    async (path, rendered, state) => {
      const analysis = await inspect(path, rendered)
      expect(analysis.summary.confirmed).toBe(0)
      expect(analysis.summary.excluded).toBe(0)
      expect(analysis.completeMetadata).toBe(false)
      expect(analysis.summary.conflicts).toBe(1)
      expect(analysis.issues.map((i) => i.code)).toContain('source-version-conflict')
      const row = lookup(analysis, 'node_modules/ms')
      expect(row.state).toBe(state)
      expect(row.evidence).toContainEqual(
        expect.objectContaining({
          signal: 'unbound',
          reliability: 'weak',
          module: root,
          ...(path === partial ? { sourceModule: partial } : {}),
        }),
      )
    },
  )
  it.each([
    [moduleId, undefined, moduleId],
    [alias, undefined, alias],
    [partial, moduleId, moduleId],
    [partial, alias, alias],
  ] as const)(
    'preserves a compatible path from map %s and metadata %s',
    async (path, rendered, selected) => {
      const analysis = await inspect(path, rendered)
      expect(analysis.summary.confirmed).toBe(1)
      expect(analysis.summary.conflicts).toBe(0)
      const row = lookup(analysis, posix.dirname(selected))
      expect(row.delivery).toBe('confirmed')
      const evidence = row.evidence.find((e) => e.signal === 'mapped')
      expect(evidence?.matchedSource).toBeUndefined()
      expect(evidence?.detail).toContain('2 of 3')
    },
  )
  it('does not use a shared digest as an installation selector', async () => {
    const result = await inspect(partial)
    expect(result.summary.confirmed).toBe(0)
    expect(result.summary.conflicts).toBe(0)
    expect(result.issues.map((i) => i.code)).toContain('ambiguous-installation')
  })
})

describe('optional version review', () => {
  it('uses the entire local workspace path when a registry copy competes', async () => {
    const dir = await scratch()
    await copyProject('test/fixtures/npm-workspaces', dir)
    const manifestPath = join(dir, 'packages/ui/package.json')
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    manifest.dependencies['@acme/core'] = '2.0.0'
    await writeFile(manifestPath, JSON.stringify(manifest))
    const location = join(dir, 'package-lock.json')
    const lock = JSON.parse(await readFile(location, 'utf8'))
    lock.packages['packages/ui'].dependencies = manifest.dependencies
    lock.packages['packages/ui/node_modules/@acme/core'] = { version: '2.0.0' }
    await writeFile(location, JSON.stringify(lock))
    const graph = await resolveNpm({ projectDir: dir, includeDev: true })
    expect(graph.components.filter((c) => c.name === '@acme/core')).toHaveLength(2)
    const local = 'packages/core/src/index.js'
    const input = await buildInput({
      graph,
      reviewVersions: true,
      artifacts: [
        { path: 'app.js', content: code },
        { path: 'app.js.map', content: JSON.stringify(sourceMap({ sources: [`../${local}`] })) },
      ],
    })
    for (const rendered of [
      local,
      'packages/core/other/index.js',
      'packages/ui/node_modules/@acme/core/src/index.js',
    ]) {
      const data = JSON.parse(JSON.stringify(metafile()).replaceAll(moduleId, rendered))
      const analysis = await analyzeBuildWithSources({
        ...input,
        metadata: [{ path: 'metafile.json', data }],
      })
      expect(lookup(analysis, 'packages/core').delivery).toBe(
        rendered === local ? 'confirmed' : 'unknown',
      )
      expect(parseBuildAnalysis(JSON.stringify(analysis))).toEqual(analysis)
    }
  })

  it('does not borrow support from another output or choose between two rendered versions', async () => {
    const input = await buildInput({ reviewVersions: true })
    const meta = metafile(8, 'dist/chunk.js')
    const chunkCode = 'const a=1;'
    const chunk = await analyzeBuildWithSources({
      ...input,
      artifacts: [...input.artifacts, { path: 'chunk.js', content: chunkCode }],
      metadata: [
        {
          path: 'metafile.json',
          data: {
            ...meta,
            outputs: {
              'dist/chunk.js': {
                ...meta.outputs['dist/chunk.js'],
                bytes: Buffer.byteLength(chunkCode),
              },
            },
          },
        },
      ],
    })
    expect(lookup(chunk).state).toBe('BUILD_INCLUDED')
    expect(chunk.summary.confirmed).toBe(0)
    const both = await analyzeBuildWithSources({
      ...input,
      metadata: [
        {
          path: 'chunks.json',
          data: {
            fileName: 'app.js',
            modules: { [root]: { renderedLength: 4 }, [moduleId]: { renderedLength: 6 } },
          },
        },
      ],
    })
    expect(both.summary.confirmed).toBe(0)
    expect(lookup(both).state).toBe('BUILD_INCLUDED')
    expect(lookup(both, 'node_modules/ms').state).toBe('BUILD_INCLUDED')
  })

  it('propagates the decision to compared files, release gates, HTML and both artifact inventories', async () => {
    const dir = await fixture()
    await rm(join(dir, 'metafile.json'))
    const base = ['analyze-build', dir, '--sbom-format', 'both']
    const normal = await cli([...base, '--output-dir', 'unreviewed'])
    expect(normal.code, normal.err).toBe(0)
    const reviewed = await cli([
      ...base,
      '--review-versions',
      '--output-dir',
      'reviewed',
      '--format',
      'html',
    ])
    expect(reviewed.code, reviewed.err).toBe(0)
    expect(reviewed.out).toContain('competing installations')
    const diff = await cli([
      'compare-builds',
      join(dir, 'unreviewed/analysis.json'),
      join(dir, 'reviewed/analysis.json'),
      '--fail-on-output-loss',
      '--format',
      'json',
    ])
    expect(diff.code, diff.err).toBe(1)
    expect(JSON.parse(diff.out).outputLosses).toBe(1)
    for (const format of ['cdx', 'spdx']) {
      const args = [
        'verify-artifact',
        dir,
        '--analysis',
        'reviewed/analysis.json',
        '--sbom',
        `reviewed/artifact.${format}.json`,
        '--require-binding',
        '--format',
        'json',
      ]
      const ok = await cli(args)
      expect(ok.code, ok.err).toBe(0)
      const gate = await cli([...args, '--require-confirmed', 'pkg:npm/ms@2.1.3'])
      expect(gate.code, gate.err).toBe(1)
      expect(JSON.parse(gate.out).requirements[0].status).toBe('unresolved')
    }
  })
  it.each([
    [moduleId, undefined, 0],
    [moduleId, alias, 0],
    [alias, moduleId, 0],
    [moduleId, moduleId.replace('index', 'extra'), 0],
    [moduleId, moduleId, 1],
    [partial, alias, 1],
  ] as const)(
    'checks map %s against the exact rendered module %s',
    async (mapped, rendered, count) => {
      const analysis = await inspect(mapped, rendered, true)
      expect(analysis.summary.confirmed).toBe(count)
      expect(analysis.summary.conflicts).toBe(0)
      if (!count) {
        expect(analysis.issues.map((i) => i.code)).toContain('uncorroborated-version')
        expect(analysis.completeMetadata).toBe(false)
        expect(analysis.summary.excluded).toBe(0)
        expect(lookup(analysis, posix.dirname(mapped)).evidence).toContainEqual(
          expect.objectContaining({
            signal: 'unbound',
            reliability: 'weak',
            provider: 'sourcemap',
          }),
        )
      } else {
        expect(lookup(analysis, posix.dirname(rendered)).delivery).toBe('confirmed')
      }
    },
  )

  it('keeps contradictory matches distinct from missing support', async () => {
    const analysis = await inspect(partial, root, true)
    expect(analysis.issues.map((i) => i.code)).toContain('source-version-conflict')
    expect(analysis.summary.conflicts).toBe(1)
    expect(analysis.summary.confirmed).toBe(0)
  })

  it('records the review in comparisons, analysis documents and both SBOM bindings', async () => {
    const input = await buildInput()
    const options = { ...input, reviewVersions: true }
    expect(() => analyzeBuild(options)).toThrow(/analyzeBuildWithSources/)
    const normal = await analyzeBuildWithSources(input)
    const reviewed = await analyzeBuildWithSources(options)
    expect(reviewed.reviewVersions).toBe(true)
    expect(lookup(reviewed).delivery).toBe('confirmed')
    expect(compareBuilds(normal, reviewed).kinds).toContain('scope')
    expect(() => parseBuildAnalysis(JSON.stringify({ ...reviewed, reviewVersions: 1 }))).toThrow()
    expect(parseBuildAnalysis(JSON.stringify(reviewed))).toEqual(reviewed)
    const settings = {
      timestamp: '2026-11-01T00:00:00Z',
      serialNumber: 'urn:uuid:11111111-2222-4333-8444-555555555555',
      specVersion: '1.6' as const,
      build: { analysis: reviewed },
    }
    for (const doc of [buildBom(input.graph, settings), buildSpdx(input.graph, settings)]) {
      const raw = JSON.stringify(doc)
      expect(raw).toContain('reviewVersions')
      expect(sbomQuality(raw, reviewed).comparison?.binding).toBe('match')
      expect(
        sbomQuality(raw.replaceAll('reviewVersions', 'otherSetting'), reviewed).comparison?.binding,
      ).toBe('different')
    }
  })
})
