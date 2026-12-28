import { describe, expect, it } from 'vitest'
import { analyzeBuild, parseBuildAnalysis, verifyArtifact } from '../../src/index.js'
import { buildInput, lookup, moduleId, sourceMap } from './support.js'

const files = [
  { path: 'app.js', content: 'x()' },
  { path: 'other.js', content: 'y()' },
]
const zero = { [moduleId]: { bytesInOutput: 0 } }
const gate = { requireExcluded: ['pkg:npm/ms@2.1.3'] }
async function run(data: unknown, listed?: string) {
  const artifacts = [...files]
  if (listed)
    artifacts.push({
      path: `${listed}.map`,
      content: JSON.stringify(
        sourceMap({ file: listed, sources: [`../${moduleId}`], mappings: '' }),
      ),
    })
  const a = analyzeBuild(
    await buildInput({
      artifacts,
      metadata: [{ path: 'stats.json', data }],
      completeMetadata: true,
    }),
  )
  expect(a.completeMetadata).toBe(true)
  expect(a.issues).toEqual([])
  expect(parseBuildAnalysis(JSON.stringify(a))).toEqual(a)
  return { c: lookup(a), requirement: verifyArtifact(a, artifacts, gate).requirements?.[0] }
}

describe('negative evidence is scoped to an output', () => {
  it.each([
    { output: 'app.js', both: false, excluded: true },
    { output: 'other.js', both: false, excluded: false },
    { output: 'other.js', both: true, excluded: true },
  ])(
    'checks every output listing in esbuild against its own record ($output, both=$both)',
    async ({ output, both, excluded }) => {
      const { c, requirement } = await run(
        {
          inputs: { [moduleId]: {} },
          outputs: {
            'dist/app.js': { inputs: zero },
            'dist/other.js': { inputs: both ? zero : {} },
          },
        },
        output,
      )
      expect(c.state).toBe(excluded ? 'EXCLUDED' : 'UNKNOWN')
      expect(requirement?.status).toBe(excluded ? 'met' : 'unresolved')
      if (!excluded) expect(c.uncertainties.join(' ')).toContain('every output')
    },
  )
  it.each([{ moduleIds: [moduleId] }, { facadeModuleId: moduleId }])(
    'does not cover a Rollup listing in a second file with zero bytes in the first (%j)',
    async (extra) => {
      const { c, requirement } = await run([
        { type: 'chunk', fileName: 'app.js', modules: { [moduleId]: { renderedLength: 0 } } },
        { type: 'chunk', fileName: 'other.js', modules: {}, ...extra },
      ])
      expect(c.evidence.some((e) => e.artifact === 'other.js')).toBe(true)
      expect(c.state).toBe('UNKNOWN')
      expect(requirement?.status).toBe('unresolved')
    },
  )
  it.each([['app.js'], ['app.js', 'other.js']].map((paths) => ({ paths })))(
    'does not let a separate orphan record override an unresolved chunk entry %j',
    async ({ paths }) => {
      const { c, requirement } = await run({
        // Keep the other file accounted for even in the single-file case.
        chunks: [
          { id: 7, files: paths },
          ...(paths.length === 1 ? [{ id: 8, files: ['other.js'], modules: [] }] : []),
        ],
        assets: files.map((f) => ({ name: f.path })),
        modules: [
          { name: moduleId, orphan: true, chunks: [], codeGenerated: false, usedExports: false },
          { name: moduleId, chunks: [7], codeGenerated: false },
        ],
      })
      expect(c.state).toBe('UNKNOWN')
      expect(requirement?.status).toBe('unresolved')
    },
  )
  it('identifies the competing chunk files when a discarded module also has positive evidence', async () => {
    const a = analyzeBuild(
      await buildInput({
        artifacts: files,
        metadata: [
          {
            path: 'stats.json',
            data: {
              chunks: [{ id: 7, files: files.map((f) => f.path) }],
              modules: [
                {
                  name: moduleId,
                  orphan: true,
                  chunks: [],
                  codeGenerated: false,
                  usedExports: false,
                },
                { name: moduleId, chunks: [7], codeGenerated: true },
              ],
            },
          },
        ],
      }),
    )
    const { conflicts, state } = lookup(a)
    expect(state).toBe('UNKNOWN')
    expect(conflicts.join(' ')).toContain('other.js')
    expect(conflicts.join(' ')).not.toContain('undefined')
    expect(parseBuildAnalysis(JSON.stringify(a))).toEqual(a)
  })
})
