import { describe, expect, it } from 'vitest'
import {
  analyzeBuild,
  artifactCoverage,
  buildBom,
  buildSpdx,
  compareBuilds,
  parseBuildAnalysis,
  sbomQuality,
} from '../../src/index.js'
import { buildInput, code, lookup, moduleId, sourceMap } from './support.js'

const files = ['theme.css', 'app.js']
const outputs = [
  { path: 'app.js', content: code },
  { path: 'theme.css', content: 'body{}' },
]
const row = { name: moduleId, chunks: [3] }
function stats(paths = files, modules: object[] = [row]) {
  return { chunks: [{ id: 3, files: paths }], modules }
}
function withMap(id: string) {
  return [
    ...outputs,
    { path: 'app.js.map', content: JSON.stringify(sourceMap({ sources: [`../${id}`] })) },
  ]
}
async function inspect(data: unknown, artifacts = outputs) {
  const input = await buildInput({
    metadata: [{ path: 'stats.json', data }],
    artifacts,
    method: artifacts === outputs ? 'metadata' : 'combined',
    completeMetadata: true,
  })
  const analysis = analyzeBuild(input)
  expect(parseBuildAnalysis(JSON.stringify(analysis))).toEqual(analysis)
  return analysis
}

describe('webpack chunks with several output files', () => {
  it('distinguishes build membership from attribution to one of the emitted files', async () => {
    const a = await inspect(stats())
    const c = lookup(a)
    expect(c.state).toBe('BUILD_INCLUDED')
    const candidate = c.evidence.filter((e) => e.signal === 'rendered')
    expect(candidate).toHaveLength(1)
    expect(candidate[0]?.artifact).toBeUndefined()
    expect(candidate[0]?.candidateArtifacts).toEqual(['app.js', 'theme.css'])
    expect(c.uncertainties.join(' ')).toContain('multiple')
    const coverage = artifactCoverage(a)
    expect(coverage.unattributed).toBe(2)
    for (const output of coverage.outputs)
      expect(output).toMatchObject({ confirmed: [], buildOnly: [], unresolved: [c.ref] })
    expect(compareBuilds(a, await inspect(stats([...files].reverse()))).kinds).toEqual([])
    const b = await inspect({ assets: [{ name: 'theme.css' }], ...stats(['app.js']) })
    expect(compareBuilds(a, b).kinds).toContain('evidence')
    expect(artifactCoverage(b).buildOnly).toBe(1)
  })
  it('withdraws earlier multi-file assignments when a child contradicts a file size', async () => {
    const data = { ...stats(), children: [{ assets: [{ name: './app.js', size: 1 }] }] }
    const result = await inspect(data)
    expect(result.issues.map((issue) => issue.code)).toContain('size-mismatch')
    const release = lookup(result)
    expect(release.evidence.some((e) => e.signal === 'unbound')).toBe(true)
    expect(release.evidence.some((e) => e.candidateArtifacts || e.signal === 'rendered')).toBe(
      false,
    )
    expect(release.delivery).toBe('unknown')
    const other = await inspect({
      ...stats(),
      children: [{ assets: [{ name: 'missing.js', size: 1 }] }],
    })
    expect(lookup(other).state).toBe('BUILD_INCLUDED')
  })

  it('retains the independent map for the JS file alone', async () => {
    const a = await inspect(stats(), withMap(moduleId))
    const c = lookup(a)
    expect(c.state).toBe('ARTIFACT_CONFIRMED')
    const cover = artifactCoverage(a)
    expect(cover.outputs[0]).toMatchObject({ path: 'app.js', confirmed: [c.ref], unresolved: [] })
    expect(cover.outputs[1]).toMatchObject({
      path: 'theme.css',
      confirmed: [],
      buildOnly: [],
      unresolved: [c.ref],
    })
    const { graph } = await buildInput()
    const options = {
      specVersion: '1.6' as const,
      timestamp: '2026-02-01T00:00:00Z',
      serialNumber: 'urn:uuid:11111111-2222-4333-8444-555555555555',
      build: { analysis: a, confirmedOnly: true },
    }
    const bom = buildBom(graph, options)
    expect(bom.components[0]?.evidence?.occurrences).toEqual([{ location: 'app.js' }])
    for (const doc of [bom, buildSpdx(graph, options)]) {
      const raw = JSON.stringify(doc)
      expect(raw).toContain('candidateArtifacts')
      expect(sbomQuality(raw, a).comparison?.inventoryMatches).toBe(true)
    }
  })
  it('does not use a group of possible outputs to select one of several installed versions', async () => {
    const shortened = withMap('virtual/node_modules/ms/index.js')
    const a = await inspect(stats(), shortened)
    expect(a.summary.confirmed).toBe(0)
    expect(a.issues.map((i) => i.code)).toContain('ambiguous-installation')
    const separate = await inspect(stats(['app.js']), shortened)
    expect(lookup(separate).state).toBe('ARTIFACT_CONFIRMED')
  })
  it('does not use a single-file claim if a different installation could also contribute there', async () => {
    const data = {
      chunks: [...stats().chunks, { id: 5, files: ['app.js'] }],
      modules: [row, { name: 'node_modules/ms/index.js', chunks: [5] }],
    }
    const a = await inspect(data, withMap('virtual/node_modules/ms/index.js'))
    expect(a.summary.confirmed).toBe(0)
  })
  it('coalesces multiple spellings of the same verified file', async () => {
    const a = await inspect(stats(['app.js', './app.js', 'app.js.map']))
    const rendered = lookup(a).evidence.filter((e) => e.signal === 'rendered')
    expect(rendered).toHaveLength(1)
    expect(rendered[0]?.artifact).toBe('app.js')
  })
  it.each([
    {
      chunks: [
        { id: 3, files: ['app.js'] },
        { id: '3', files: ['theme.css'] },
      ],
      modules: [row],
    },
    stats(['missing.js', 'app.js']),
    { ...stats(), assets: [{ name: 'app.js', chunks: [3], size: 1234 }] },
  ])('does not attribute a module when the chunk file list is inconsistent (%j)', async (data) => {
    const a = await inspect(data)
    expect(a.completeMetadata).toBe(false)
    expect(lookup(a).state).toBe('UNKNOWN')
    expect(artifactCoverage(a).buildOnly).toBe(0)
  })
  it('keeps negative code-generation evidence weak even with multiple files', async () => {
    const a = await inspect(stats(files, [{ ...row, codeGenerated: false }]))
    expect(lookup(a).state).toBe('UNKNOWN')
    expect(artifactCoverage(a).buildOnly).toBe(0)
  })
  it('rejects invalid groups in a saved analysis', async () => {
    const a = await inspect(stats())
    const e = lookup(a).evidence.find((e) => e.signal === 'rendered')
    if (!e) throw new Error('test setup')
    for (const invalid of [['app.js'], ['app.js', 'app.js'], ['app.js', 'missing'], [], true]) {
      Object.assign(e, { candidateArtifacts: invalid })
      expect(() => parseBuildAnalysis(JSON.stringify(a))).toThrow()
    }
    Object.assign(e, { candidateArtifacts: files, artifact: 'app.js' })
    expect(() => parseBuildAnalysis(JSON.stringify(a))).toThrow()
  })
})
