import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  analyzeBuild,
  artifactCoverage,
  type BuildAnalysis,
  type BuildInput,
  buildFailures,
  compareBuilds,
} from '../../src/index.js'
import { cli } from '../support/cli.js'
import { buildInput, code, fixture, lookup, metafile, sourceMap } from './support.js'

function chunk(name = 'lazy.js') {
  return [
    { path: name, content: code.replace('app.js.map', `${name}.map`) },
    { path: `${name}.map`, content: JSON.stringify(sourceMap({ file: name })) },
  ]
}

async function pair(change: Partial<BuildInput> = {}) {
  const input = await buildInput()
  const artifacts = [...input.artifacts, ...chunk()]
  return [
    analyzeBuild({ ...input, artifacts }),
    analyzeBuild({
      ...input,
      artifacts: artifacts.filter((a) => a.path !== 'app.js.map'),
      ...change,
    }),
  ] as const
}
function changes(before: BuildAnalysis, after: BuildAnalysis) {
  return compareBuilds(before, after).components.find((c) => c.before?.ref === lookup(before).ref)
    ?.outputChanges
}

describe('per-output attribution changes', () => {
  it('distinguishes a lost confirmation in one chunk from a lost package', async () => {
    const [before, after] = await pair()
    expect(lookup(before).state).toBe('ARTIFACT_CONFIRMED')
    expect(lookup(after).state).toBe('ARTIFACT_CONFIRMED')
    expect(buildFailures(compareBuilds(before, after), 'lost')).toEqual([])
    expect(compareBuilds(before, after).outputLosses).toBe(1)
    expect(changes(before, after)).toEqual([
      { path: 'app.js', before: 'confirmed', after: 'buildOnly' },
    ])
    expect(changes(after, before)).toEqual([
      { path: 'app.js', before: 'buildOnly', after: 'confirmed' },
    ])
    expect(compareBuilds(after, before).outputLosses ?? 0).toBe(0)
    expect(compareBuilds(before, before).components).toEqual([])
  })

  it('uses the same evidence ranking as artifactCoverage, including disputed and missing records', async () => {
    const [before, after] = await pair({ metadata: [] })
    expect(changes(before, after)).toEqual([{ path: 'app.js', before: 'confirmed', after: null }])
    const [from, contradiction] = await pair({
      artifacts: [...chunk('app.js'), ...chunk()],
      metadata: [{ path: 'meta.json', data: metafile(0) }],
    })
    expect(changes(from, contradiction)).toEqual([
      { path: 'app.js', before: 'confirmed', after: 'unresolved' },
    ])
    expect(artifactCoverage(contradiction).outputs[0]?.unresolved).toContain(
      lookup(contradiction).ref,
    )
    expect(compareBuilds(from, contradiction).outputLosses).toBe(1)
  })

  it('only compares retained payload paths and never guesses a rename from matching bytes', async () => {
    const [before, after] = await pair({
      artifacts: [...chunk('other.js'), ...chunk()],
      metadata: [],
    })
    const comparison = compareBuilds(before, after)
    expect(comparison.files).toContainEqual(
      expect.objectContaining({ path: 'app.js', change: 'removed' }),
    )
    expect(changes(before, after)).toBeUndefined()
    expect(comparison.outputLosses ?? 0).toBe(0)
  })

  it('pairs a unique relocation before counting changes, rejects duplicate locations and reports project changes', async () => {
    const [before, after] = await pair()
    const moved = lookup(after)
    moved.location = 'packages/other/node_modules/ms'
    after.project.version = '5'
    const comparison = compareBuilds(before, after)
    expect(comparison.kinds).toContain('project')
    expect(comparison.outputLosses).toBe(1)
    after.components.push({ ...moved, ref: 'another' })
    expect(() => compareBuilds(before, after)).toThrow('Duplicate build installation')
  })

  it('rejects duplicate file identities and a graph imported from an SBOM at the API boundary', async () => {
    const input = await buildInput()
    expect(() =>
      analyzeBuild({ ...input, artifacts: [...input.artifacts, ...chunk('app.js')] }),
    ).toThrow('Duplicate artifact path')
    input.graph.source = { kind: 'sbom', path: 'input.json' }
    expect(() => analyzeBuild(input)).toThrow('requires a project graph')
  })

  it('gates only the selected direction and renders changes in all review formats', async () => {
    const dir = await fixture()
    for (const entry of chunk()) await writeFile(join(dir, 'dist', entry.path), entry.content)
    expect((await cli(['analyze-build', dir])).code).toBe(0)
    await rm(join(dir, 'dist/app.js.map'))
    expect((await cli(['analyze-build', dir, '--output-dir', 'second'])).code).toBe(0)
    const first = join(dir, '.cradle/build/analysis.json')
    const second = join(dir, 'second/analysis.json')
    const args = ['compare-builds', first, second]
    expect((await cli([...args, '--fail-on', 'lost'])).code).toBe(0)
    const result = await cli([...args, '--fail-on-output-loss', '--format', 'json'])
    expect(result.code, result.err).toBe(1)
    expect(JSON.parse(result.out)).toMatchObject({ outputLosses: 1, failures: ['output-loss'] })
    const all = await cli([
      ...args,
      '--fail-on',
      'any',
      '--fail-on-output-loss',
      '--format',
      'json',
    ])
    const { kinds, failures } = JSON.parse(all.out)
    expect(kinds).not.toContain('output-loss')
    expect(failures).toEqual([...kinds, 'output-loss'])
    expect((await cli(['compare-builds', second, first, '--fail-on-output-loss'])).code).toBe(0)
    for (const [lang, heading, level] of [
      ['de', 'Dateinachweis', 'Nur Build'],
      ['en', 'Output evidence', 'Build only'],
    ] as const)
      for (const format of ['text', 'markdown', 'html']) {
        const rendered = await cli([
          ...args,
          '--fail-on',
          'artifact',
          '--fail-on-output-loss',
          '--lang',
          lang,
          '--format',
          format,
        ])
        expect(rendered.code).toBe(1)
        for (const text of [heading, 'app.js', level, 'output-loss'])
          expect(rendered.out).toContain(text)
      }
  })
})
