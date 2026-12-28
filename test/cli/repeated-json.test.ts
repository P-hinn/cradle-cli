import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseBaseline } from '../../src/core/baseline/diff.js'
import { parseConfig } from '../../src/core/readiness/config.js'
import { parseLicensePolicy } from '../../src/core/sbom/policy.js'
import { parseDocument } from '../../src/core/vex/document.js'
import { analyzeBuild, parseBuildAnalysis, readSbom } from '../../src/index.js'
import { buildInput, code, sourceMap } from '../build/support.js'
import { cli, scratch } from '../support/cli.js'
import { copyProject, fixture } from '../support/fixtures.js'
import { fakeOsv } from '../support/osv.js'

async function local() {
  const dir = await scratch()
  await copyProject(fixture('npm-basic'), dir)
  return dir
}

describe('contradictory JSON properties', () => {
  it.each([
    [6, 0],
    [0, 6],
    [0, 0],
  ])('does not trust competing esbuild fields %s and %s', async (a, b) => {
    const dir = await local()
    await mkdir(join(dir, 'dist'))
    await writeFile(join(dir, 'dist/app.js'), 'code()')
    const module = 'node_modules/ms/index.js'
    const raw = `{"inputs":{"${module}":{"bytes":6}},"outputs":{"dist/app.js":{"bytes":6,"inputs":{"${module}":{"bytesInOutput":${a},"bytesIn\\u004futput":${b}}},"imports":[]}}}`
    await writeFile(join(dir, 'metafile.json'), raw)
    const result = await cli(['analyze-build', dir, '--complete-metadata', '--format', 'json'])
    expect(result).toMatchObject({ code: 2, out: '', calls: [] })
    expect(result.err).toMatch(/duplicate JSON.*metafile\.json/i)
    await expect(readFile(join(dir, '.cradle/build/analysis.json'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })

  it.each(['package.json', 'package-lock.json'])(
    'rejects repeated keys in %s before an advisory lookup',
    async (name) => {
      const dir = await local()
      const file = join(dir, name)
      const text = await readFile(file, 'utf8')
      await writeFile(file, text.replace('{', '{"version":"9.9.9",'))
      const result = await cli(['check', dir])
      expect(result).toMatchObject({ code: 2, out: '', calls: [] })
      expect(result.err).toMatch(/duplicate JSON/i)
      expect(result.err).toContain(name)
    },
  )

  it.each(['sidecar', 'inline', 'private'])(
    'rejects repeated source lists in a source map (%s)',
    async (kind) => {
      const raw = JSON.stringify(sourceMap()).replace('{', '{"sources":["../other.js"],')
      const content =
        kind === 'inline'
          ? code.replace(
              'app.js.map',
              `data:application/json;base64,${Buffer.from(raw).toString('base64')}`,
            )
          : code
      const input = await buildInput({
        completeMetadata: true,
        artifacts: [
          { path: 'app.js', content },
          ...(kind === 'sidecar' ? [{ path: 'app.js.map', content: raw }] : []),
        ],
        maps:
          kind === 'private'
            ? [{ path: 'private/app.js.map', artifactPath: 'app.js.map', content: raw }]
            : [],
      })
      const analysis = analyzeBuild(input)
      expect(analysis.issues.some((i) => i.code === 'invalid-map')).toBe(true)
      expect(analysis.completeMetadata).toBe(false)
      expect(analysis.summary.confirmed).toBe(0)
      expect(analysis.summary.excluded).toBe(0)
    },
  )

  it('does not validate a saved analysis when a conflict has been shadowed', async () => {
    const valid = JSON.stringify(analyzeBuild(await buildInput()))
    const raw = valid.replace('{', '{"components":[],')
    expect(() => parseBuildAnalysis(raw)).toThrow(/duplicate JSON.*analysis\.json/i)
  })
  it('does not silently replace a supplier component list', () => {
    const raw =
      '{"bomFormat":"CycloneDX","specVersion":"1.6","version":1,"metadata":{"component":{"type":"application","name":"example","version":"1.0.0"}},"components":[{"type":"library","name":"ms","version":"2.1.3"}],"components":[]}'
    expect(() => readSbom(raw, { projectDir: '.', path: 'input.cdx.json' })).toThrow(
      /duplicate JSON.*input.cdx.json/i,
    )
  })

  it('checks operator decisions and project configuration too', () => {
    expect(() =>
      parseDocument('{"author":"A","statements":[{}],"statements":[]}', 'vex.json'),
    ).toThrow(/duplicate JSON/i)
    expect(() => parseConfig('{"productName":"a","productName":"b"}', 'config.json')).toThrow(
      /duplicate JSON/i,
    )
    expect(() => parseBaseline('{"entries":[{}],"entries":[]}', 'baseline.json')).toThrow(
      /duplicate JSON/i,
    )
    expect(() => parseLicensePolicy('{"deny":["MIT"],"deny":[]}')).toThrow(/duplicate JSON/i)
  })
  it('refuses ambiguous saved findings before drafting a notification', async () => {
    const project = fixture('npm-vulnerable'),
      out = await scratch()
    expect((await cli(['scan', project, '--output-dir', out])).code).toBe(0)
    const file = join(out, 'findings.json')
    const text = await readFile(file, 'utf8')
    const { id } = JSON.parse(text).findings[0]
    await writeFile(file, text.replace('{', '{"findings":[],'))
    const result = await cli(['notify', id, project, '--stage', 'final', '--output-dir', out])
    expect(result).toMatchObject({ code: 2, out: '', calls: [] })
    expect(result.err).toMatch(/duplicate JSON.*findings/i)
  })
  it('rejects ambiguous OSV batch responses without a clean result', async () => {
    const server = fakeOsv()
    const base = server.fetch
    server.fetch = async (input, init) =>
      String(input).endsWith('/querybatch')
        ? new Response('{"results":[{"vulns":[{"id":"GHSA-x"}]},{}],"results":[{},{}]}')
        : base(input, init)
    const result = await cli(['check', fixture('npm-vulnerable'), '--no-priority'], server)
    expect(result).toMatchObject({ code: 2, out: '' })
    expect(result.err).toMatch(/OSV.*JSON/i)
  })
})
