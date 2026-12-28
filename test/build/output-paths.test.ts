import { basename, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { analyzeBuild, parseBuildAnalysis } from '../../src/index.js'
import { buildInput, code, lookup, metafile, moduleId } from './support.js'

async function read(raw: string, local = 'app.js', project?: string) {
  const input = await buildInput({
    method: 'metadata',
    completeMetadata: true,
    metadata: [{ path: 'meta.json', data: metafile(0, raw) }],
    artifacts: [{ path: local, content: code }],
  })
  const a = analyzeBuild(
    project ? { ...input, graph: { ...input.graph, projectDir: project } } : input,
  )
  expect(parseBuildAnalysis(JSON.stringify(a))).toEqual(a)
  return a
}

describe('literal output paths', () => {
  it.each([
    'dist/%61pp.js',
    'dist/app.js#stale',
    'dist/app.js?old',
    'prefix!dist/app.js',
    'dist/virtual!app.js',
    'dist/%2E%2E/app.js',
    'https://example.test/!dist/app.js',
    'webpack://app/./dist/app.js',
    'file://elsewhere/dist/app.js',
    'file:///%XX/dist/app.js',
    'file:///%2Fdist/app.js',
    resolve('dist/app.js'),
    `../${basename(process.cwd())}/dist/app.js`,
  ])(
    'does not rebind unrelated %s through module normalization or the current process directory',
    async (raw) => {
      const a = await read(raw)
      expect(lookup(a).state).toBe('UNKNOWN')
      expect(a.completeMetadata).toBe(false)
      expect(a.issues.map((i) => i.code)).toContain('missing-output')
    },
  )

  it('does not treat an absolute project path as relative to the output directory', async () => {
    const { graph } = await buildInput()
    for (const raw of [
      join(graph.projectDir, 'app.js'),
      pathToFileURL(join(graph.projectDir, 'app.js')).href,
    ])
      expect(lookup(await read(raw)).state).toBe('UNKNOWN')
  })

  it.each(['a!b.js', 'a#b.js', 'a?b.js', '%61pp.js', 'a b.js', 'vendor/*.js', 'v@1/app.js'])(
    'accepts a literal file named %s when present',
    async (name) => {
      expect(lookup(await read(`dist/${name}`, name)).state).toBe('EXCLUDED')
    },
  )

  it('decodes an explicit local file URL only under the known project', async () => {
    const { graph } = await buildInput()
    const url = pathToFileURL(join(graph.projectDir, 'dist', 'a #b.js')).href
    expect(lookup(await read(url, 'a #b.js')).state).toBe('EXCLUDED')
    expect(lookup(await read(url, 'a #b.js', resolve('another'))).state).toBe('UNKNOWN')
  })

  it.each([
    'app.js',
    'dist/app.js',
    './app.js',
    'dist//app.js',
    'dist/a/../app.js',
    'dist\\app.js',
    'C:\\checkout\\widget\\dist\\app.js',
    'file:///C:/checkout/widget/dist/app.js',
  ])('keeps canonical project and output references %s', async (raw) => {
    const a = await read(raw, 'app.js', 'C:\\checkout\\widget')
    expect(a.completeMetadata).toBe(true)
    expect(lookup(a).state).toBe('EXCLUDED')
  })

  it.each(['?hash=123', '#build', '?tag.js#release'])(
    'removes %s only for Webpack output names, including map records',
    async (suffix) => {
      const file = `app.js${suffix}`
      const map = `app.js.map${suffix}`
      const data = {
        assets: [{ name: file, chunks: [1], size: Buffer.byteLength(code) }, { name: map }],
        chunks: [{ id: 1, files: [file, map] }],
        modules: [{ name: moduleId, chunks: [1] }],
      }
      const a = analyzeBuild(
        await buildInput({
          method: 'metadata',
          completeMetadata: true,
          metadata: [{ path: 'stats.json', data }],
        }),
      )
      expect(a.issues).toEqual([])
      expect(lookup(a).state).toBe('BUILD_INCLUDED')
      expect(a.completeMetadata).toBe(true)
    },
  )

  it('uses the project anchor to disambiguate nested dist directories', async () => {
    const input = await buildInput({
      method: 'metadata',
      completeMetadata: true,
      artifacts: [
        { path: 'app.js', content: code },
        { path: 'dist/app.js', content: code },
      ],
    })
    const run = (path: string) =>
      analyzeBuild({ ...input, metadata: [{ path: 'meta.json', data: metafile(5, path) }] })
    expect(lookup(run('dist/app.js')).state).toBe('UNKNOWN')
    const absolute = lookup(run(join(input.graph.projectDir, 'dist', 'app.js')))
    expect(absolute.state).toBe('BUILD_INCLUDED')
    expect(absolute.evidence.find((e) => e.signal === 'rendered')?.artifact).toBe('app.js')
  })

  it('does not infer code inclusion through a reused loader-style filename for any adapter', async () => {
    const bad = 'other!app.js'
    const input = await buildInput({
      method: 'metadata',
      artifacts: [{ path: 'app.js', content: code }],
    })
    for (const data of [
      metafile(5, bad),
      [{ fileName: bad, modules: { [moduleId]: { renderedLength: 10 } } }],
      { chunks: [{ id: 1, files: [bad] }], modules: [{ name: moduleId, chunks: [1] }] },
      { [moduleId]: { file: bad } },
    ]) {
      const a = analyzeBuild({ ...input, metadata: [{ path: 'report.json', data }] })
      expect(a.issues.map((i) => i.code)).toContain('missing-output')
      expect(lookup(a).state).not.toBe('BUILD_INCLUDED')
    }
  })
})
