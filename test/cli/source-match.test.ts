import { mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseBuildAnalysis } from '../../src/core/build/document.js'
import { fixture, lookup, moduleId, sourceMap } from '../build/support.js'
import { cli, scratch } from '../support/cli.js'

const embedded = 'export const test = "source-never-leaves-the-project"'
const root = 'node_modules/ms'
const child = 'node_modules/debug/node_modules/ms'
const virtual = '../virtual/node_modules/ms/index.js'

async function create(source: string, original: string | null, other: string | null) {
  const dir = await fixture()
  await rm(join(dir, 'metafile.json'))
  for (const [path, version, text] of [
    [root, '2.0.0', other],
    [child, '2.1.3', original],
  ] as const) {
    await mkdir(join(dir, path), { recursive: true })
    await writeFile(join(dir, path, 'package.json'), JSON.stringify({ name: 'ms', version }))
    if (text !== null) await writeFile(join(dir, path, 'index.js'), text)
    else await rm(join(dir, path, 'index.js'), { force: true })
  }
  await writeFile(
    join(dir, 'dist', 'app.js.map'),
    JSON.stringify(sourceMap({ sources: [source], sourcesContent: [embedded] })),
  )
  return async (match: boolean | 'review' = true) => {
    const result = await cli([
      'analyze-build',
      dir,
      '--format',
      'json',
      ...(match === 'review' ? ['--review-versions'] : match ? ['--match-sources'] : []),
    ])
    expect(result.code, result.err).toBe(0)
    expect(result.out).not.toContain('source-never-leaves-the-project')
    return parseBuildAnalysis(result.out)
  }
}
describe('optional installation matching', () => {
  it.each([
    [embedded, embedded],
    [embedded, null],
    [null, null],
    ['transformed', 'unrelated'],
  ] as const)(
    'does not make the decision stronger after losing local evidence (%s, %s)',
    async (original, other) => {
      const analyze = await create(`../${moduleId}`, original, other)
      expect(lookup(await analyze()).delivery).toBe('confirmed')
      const reviewed = await analyze('review')
      expect(lookup(reviewed).delivery).toBe('unknown')
      expect(reviewed.issues.map((i) => i.code)).toContain('uncorroborated-version')
      expect(reviewed.summary.excluded).toBe(0)
    },
  )

  it('accepts a unique byte comparison without rendered metadata in review mode', async () => {
    const analyze = await create(virtual, embedded, 'other')
    expect(lookup(await analyze('review')).delivery).toBe('confirmed')
  })
  it('requires independent support when the map omits source text', async () => {
    const dir = await fixture()
    await rm(join(dir, 'metafile.json'))
    const result = await cli(['analyze-build', dir, '--review-versions', '--format', 'json'])
    expect(result.code, result.err).toBe(0)
    const analysis = parseBuildAnalysis(result.out)
    expect(lookup(analysis).delivery).toBe('unknown')
    expect(analysis.issues.map((i) => i.code)).toContain('uncorroborated-version')
  })
  it('resolves map paths between a linked checkout and its physical project directory', async () => {
    const dir = await fixture()
    await rm(join(dir, 'metafile.json'))
    const linked = join(await scratch(), 'project')
    const physical = await realpath(dir)
    await symlink(physical, linked, 'junction')
    const path = relative(join(linked, 'dist'), join(physical, moduleId)).replaceAll('\\', '/')
    await writeFile(join(dir, 'dist', 'app.js.map'), JSON.stringify(sourceMap({ sources: [path] })))
    const result = await cli(['analyze-build', linked, '--format', 'json'])
    expect(result.code, result.err).toBe(0)
    const snapshot = parseBuildAnalysis(result.out)
    expect(snapshot.issues).toEqual([])
    expect(lookup(snapshot).delivery).toBe('confirmed')
    expect(lookup(snapshot, root).delivery).toBe('unknown')
    expect(result.out).not.toContain(physical)
    expect(snapshot.inputs.some((i) => i.provider === 'installation')).toBe(false)
  })
  it('compares bytes across all copies and retains both paths without disclosing source', async () => {
    const analyze = await create(virtual, embedded, 'original')
    const plain = await analyze(false)
    expect(plain.summary.confirmed).toBe(0)
    expect(plain.inputs.filter((i) => i.provider === 'installation')).toHaveLength(0)
    const result = await analyze()
    expect(result.summary.confirmed).toBe(1)
    expect(lookup(result).evidence).toContainEqual(
      expect.objectContaining({
        signal: 'mapped',
        matchedSource: moduleId,
        sourceModule: virtual.slice(3),
        sourceSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
    )
    expect(result.inputs.filter((i) => i.provider === 'installation')).toHaveLength(4)
  })
  it('withdraws an incorrect version selected by a flattened path', async () => {
    const analyze = await create('../node_modules/ms/index.js', embedded, 'other')
    expect(lookup(await analyze(false), root).delivery).toBe('confirmed')
    const result = await analyze()
    expect(result.issues[0]?.code).toBe('source-version-conflict')
    expect(result.summary.confirmed).toBe(0)
    expect(lookup(result, root).state).toBe('UNKNOWN')
    expect(result.summary.conflicts).toBe(1)
  })
  it.each([null, embedded, 'transformed'])(
    'does not infer a version from a partial or non-unique match (%s)',
    async (other) => {
      const analyze = await create(virtual, other === 'transformed' ? 'new' : embedded, other)
      expect((await analyze()).summary.confirmed).toBe(0)
    },
  )
})
