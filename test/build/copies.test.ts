import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { analyzeBuild, parseBuildAnalysis } from '../../src/index.js'
import { buildInput, lookup, sourceMap } from './support.js'

const base = 'node_modules/ms'
const manifest = {
  path: `${base}/package.json`,
  content: JSON.stringify({ name: 'ms', version: '2.0.0' }),
}
const hash = (raw: string) => createHash('sha256').update(raw).digest('hex')
const file = (content: string, path = 'index.js') => ({
  path: `${base}/${path}`,
  content: Buffer.from(content),
})

describe('copied package payloads', () => {
  it.each([
    ['', 'index.js'],
    [' \t \r\n\ufeff', 'index.cjs'],
    ['#!/usr/bin/env node\n// placeholder\n', 'bin/tool.js'],
    ['//# sourceMappingURL=unused.map', 'index.mjs'],
    [' /* license */ // ignored\n/*\n */\t', 'lib/index.js'],
    ['/*# sourceMappingURL=theme.css.map */', 'theme.css'],
    ['/* truncated', 'index.js'],
  ])('does not confirm a package from %j in %s alone', async (content, path) => {
    const a = analyzeBuild(
      await buildInput({ metadata: [], artifacts: [manifest, file(content, path)] }),
    )
    expect(lookup(a, base).state).not.toBe('ARTIFACT_CONFIRMED')
    expect(a.issues.map((i) => i.code)).toContain('empty-copy')
    expect(parseBuildAnalysis(JSON.stringify(a))).toEqual(a)
  })

  it.each([
    ['/* license */\nexport {}', 'index.js'],
    ['// header\u2028export const one = 1', 'index.mjs'],
    ['#!/usr/bin/env node\r\nrequire("ms")', 'bin/start.cjs'],
    ['/* license */.item{color:lime}', 'style.css'],
  ])('retains the evidence for %j and skips empty siblings', async (content, path) => {
    const a = analyzeBuild(
      await buildInput({
        metadata: [],
        artifacts: [manifest, file(content, path), file(' // empty', 'unused.js')],
      }),
    )
    expect(a.issues).toEqual([])
    const item = lookup(a, base)
    expect(item.state).toBe('ARTIFACT_CONFIRMED')
    expect(item.evidence.filter((e) => e.signal === 'copied').map((e) => e.artifact)).toEqual([
      `${base}/${path}`,
    ])
    expect(parseBuildAnalysis(JSON.stringify(a))).toEqual(a)
  })

  it.each([
    ['{', 'invalid-copy'],
    ['{}', 'invalid-copy'],
    ['{"name":"unrelated","version":"2.0.0"}', 'copy-name-mismatch'],
  ])('does not guess an identity from %s', async (content, issue) => {
    const a = analyzeBuild(
      await buildInput({ metadata: [], artifacts: [{ ...manifest, content }, file('export {}')] }),
    )
    expect(a.issues.map((i) => i.code)).toContain(issue)
    expect(a.summary.confirmed).toBe(0)
    expect(parseBuildAnalysis(JSON.stringify(a))).toEqual(a)
  })
})

describe('consistent identities for build inputs', () => {
  it.each([
    ['dist/', 'dist'],
    ['./dist///', 'dist'],
    ['dist\\', 'dist'],
    ['./', '.'],
    ['a/b/', 'a/b'],
  ] as const)(
    'keeps digests bound for output directory %s, including earlier snapshots',
    async (directory, base) => {
      const data = { inputs: {}, outputs: { 'app.js': { inputs: {} } } }
      const content = JSON.stringify(data)
      const path = base === '.' ? 'meta.json' : `${base}/meta.json`
      const input = await buildInput({
        directory,
        completeMetadata: true,
        artifacts: [
          { path: 'app.js', content: 'x()' },
          { path: 'meta.json', content },
        ],
        metadata: [{ path, data, sha256: hash(content) }],
      })
      const a = analyzeBuild(input)
      expect(a.directory).toBe(base)
      expect(a.completeMetadata).toBe(true)
      expect(() =>
        analyzeBuild({ ...input, metadata: [{ path, data, sha256: hash('contradiction') }] }),
      ).toThrow(/conflicting digests/i)
      const previous = { ...a, directory: `${base}/` }
      expect(parseBuildAnalysis(JSON.stringify(previous))).toEqual(previous)
      const reference = previous.inputs.find((i) => i.path === path)
      if (!reference) throw new Error('Missing input')
      reference.sha256 = hash('contradiction')
      expect(() => parseBuildAnalysis(JSON.stringify(previous))).toThrow()
    },
  )

  it.each(['app.js/', 'maps/', './', 'app.js\\', 'data/unused/../'])(
    'rejects a directory supplied in place of a regular file %s',
    async (path) => {
      const input = await buildInput({ metadata: [], artifacts: [{ path, content: 'x()' }] })
      expect(() => analyzeBuild(input)).toThrow(/invalid local artifact path/i)
      const a = analyzeBuild(
        await buildInput({ metadata: [], artifacts: [{ path: 'data', content: 'x()' }] }),
      )
      const file = a.artifacts[0]
      if (!file) throw new Error('Missing file')
      file.path = path
      expect(() => parseBuildAnalysis(JSON.stringify(a))).toThrow()
    },
  )

  it.each(['lockfile', 'manifest'])(
    'rejects a stale %s digest when the file is also shipped',
    async (kind) => {
      const path = kind === 'lockfile' ? 'package-lock.json' : 'package.json'
      const content = '{"name":"app"}'
      const make = async (sha256: string) =>
        buildInput({
          artifacts: [{ path, content }],
          metadata: [],
          ...(kind === 'lockfile'
            ? { lockfile: `dist/${path}`, lockfileSha256: sha256 }
            : { manifests: [{ path: `dist/${path}`, manifest: { name: 'app' }, sha256 }] }),
        })
      const fresh = analyzeBuild(await make(hash(content)))
      expect(parseBuildAnalysis(JSON.stringify(fresh))).toEqual(fresh)
      const stale = await make(hash('{}'))
      expect(() => analyzeBuild(stale)).toThrow(/conflicting digests/i)
    },
  )
  it('rejects two physical digests even if each was supplied by a different provider', async () => {
    const input = await buildInput({
      lockfile: 'package.json',
      lockfileSha256: hash('{"x":0}'),
      manifests: [{ path: './package.json', manifest: {}, sha256: hash('{}') }],
    })
    expect(() => analyzeBuild(input)).toThrow(/conflicting digests/i)
    const scan = analyzeBuild({ ...input, lockfileSha256: hash('{}') })
    expect(parseBuildAnalysis(JSON.stringify(scan))).toEqual(scan)
    const row = scan.inputs.find((i) => i.provider === 'manifest')
    if (!row) throw new Error('test setup')
    row.sha256 = hash('[]')
    expect(() => parseBuildAnalysis(JSON.stringify(scan))).toThrow()
  })

  it.each(['%2Fapp.js.map', '%5Capp.js.map', '%2F%2Fapp.js.map'])(
    'does not rebind the encoded absolute link %s as a sibling',
    async (url) => {
      const input = await buildInput({
        metadata: [],
        artifacts: [
          { path: 'app.js', content: `f();\n//# sourceMappingURL=${url}` },
          { path: 'app.js.map', content: JSON.stringify(sourceMap()) },
        ],
      })
      const a = analyzeBuild(input)
      expect(a.summary.confirmed).toBe(0)
      expect(a.issues.map((i) => i.code)).toContain('missing-map')
    },
  )
  it('keeps URL-encoded whitespace in relative sidecars', async () => {
    const a = analyzeBuild(
      await buildInput({
        metadata: [],
        artifacts: [
          { path: 'app.js', content: 'f();\n//# sourceMappingURL=app%20copy.map?build=24' },
          { path: 'app copy.map', content: JSON.stringify(sourceMap()) },
        ],
      }),
    )
    expect(a.summary.confirmed).toBe(1)
    expect(a.issues).toEqual([])
  })
})
