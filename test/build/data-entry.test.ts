import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  analyzeBuild,
  analyzeBuildWithSources,
  artifactCoverage,
  parseBuildAnalysis,
  verifyArtifact,
} from '../../src/index.js'
import { cli } from '../support/cli.js'
import { buildInput, fixture, lookup } from './support.js'

const pkg = 'node_modules/ms'
const manifest = (fields: Record<string, unknown>) => ({
  path: `${pkg}/package.json`,
  content: JSON.stringify({ name: 'ms', version: '2.0.0', ...fields }),
})
const data = (name: string, content: string | Buffer = '["id-1","id-2"]') => ({
  path: `${pkg}/${name}`,
  content,
})
const allowed = [
  { fields: {}, path: 'index.json' },
  { fields: { files: ['index.json', 'deprecated.json'] }, path: 'index.json' },
  { fields: { main: 'catalog.json' }, path: 'catalog.json' },
  { fields: { main: './lib/rules.json' }, path: 'lib/rules.json' },
  { fields: { exports: './ids.json' }, path: 'ids.json' },
  { fields: { exports: { '.': './data/ids.json' } }, path: 'data/ids.json' },
  { fields: { exports: './ids.json', main: 'ids.json' }, path: 'ids.json' },
]

describe('evidence for a distributed data package', () => {
  it.each(allowed)('confirms the selected entry for $fields', async ({ fields, path }) => {
    const entry = data(path)
    const input = await buildInput({
      metadata: [],
      artifacts: [manifest(fields), entry, data('deprecated.json')],
    })
    const a = analyzeBuild(input)
    expect(await analyzeBuildWithSources(input)).toEqual(a)
    expect(parseBuildAnalysis(JSON.stringify(a))).toEqual(a)
    const c = lookup(a, pkg)
    expect(c.state).toBe('ARTIFACT_CONFIRMED')
    expect(c.evidence.filter((e) => e.signal === 'copied')).toEqual([
      expect.objectContaining({
        provider: 'artifact',
        origin: manifest(fields).path,
        artifact: entry.path,
        dataEntry: 'exports' in fields ? 'exports' : 'main' in fields ? 'main' : 'index',
        detail: expect.stringContaining('JSON data entry'),
      }),
    ])
    expect(artifactCoverage(a).outputs.find((o) => o.path === entry.path)?.confirmed).toEqual([
      c.ref,
    ])
    expect(
      verifyArtifact(a, input.artifacts, { requireConfirmed: ['pkg:npm/ms@2.0.0'] }).status,
    ).toBe('match')
    expect(analyzeBuild({ ...input, method: 'metadata' }).summary.confirmed).toBe(0)
    expect(analyzeBuild({ ...input, method: 'sourcemap' }).summary.confirmed).toBe(0)
  })
  it.each([
    { fields: {}, path: 'settings.json' },
    { fields: {}, path: 'data/index.json' },
    { fields: { main: 'index.js' }, path: 'index.json' },
    { fields: { main: '' }, path: 'index.json' },
    { fields: { main: false }, path: 'index.json' },
    { fields: { main: 'entry/'.repeat(1500) }, path: 'index.json' },
    { fields: { exports: './entry/'.repeat(1500) }, path: 'index.json' },
    { fields: { main: '../ids.json' }, path: 'ids.json' },
    { fields: { main: '/ids.json' }, path: 'ids.json' },
    { fields: { main: 'ids%2Ejson' }, path: 'ids.json' },
    { fields: { main: './node_modules/x/data.json' }, path: 'node_modules/x/data.json' },
    { fields: { main: './lib/../index.json' }, path: 'index.json' },
    { fields: { main: './package-lock.json' }, path: 'package-lock.json' },
    { fields: { main: './tsconfig.json' }, path: 'tsconfig.json' },
    { fields: { main: 'lib/package.json' }, path: 'lib/package.json' },
    { fields: { exports: './other.json', main: 'index.json' }, path: 'index.json' },
    { fields: { exports: { '.': { default: './index.json' } } }, path: 'index.json' },
    { fields: { exports: { '.': './index.json', default: './other.js' } }, path: 'index.json' },
    { fields: { exports: { './x': './index.json' } }, path: 'index.json' },
    { fields: { exports: 'index.json' }, path: 'index.json' },
    { fields: { exports: null }, path: 'index.json' },
    { fields: { module: 'index.mjs' }, path: 'index.json' },
    { fields: { browser: 'main.js' }, path: 'index.json' },
  ] as const)('does not infer an entry from $fields and $path', async ({ fields, path }) => {
    const a = analyzeBuild(
      await buildInput({ metadata: [], artifacts: [manifest(fields), data(path)] }),
    )
    expect(a.summary.confirmed).toBe(0)
    expect(parseBuildAnalysis(JSON.stringify(a))).toEqual(a)
  })

  it('rejects missing entry information and conflicting fallback locations in stored snapshots', async () => {
    const a = analyzeBuild(
      await buildInput({
        metadata: [],
        artifacts: [manifest({ main: 'ids.json' }), data('ids.json')],
      }),
    )
    for (const patch of [{ dataEntry: undefined }, { dataEntry: 'index' }, { dataEntry: 'typo' }]) {
      const copy = structuredClone(a)
      const entry = lookup(copy, pkg).evidence.find((e) => e.signal === 'copied')
      if (!entry) throw Error('Missing fixture')
      Object.assign(entry, patch)
      expect(() => parseBuildAnalysis(JSON.stringify(copy))).toThrow()
    }
  })

  it('retains the selection method without upgrading a disputed version to a confirmation', async () => {
    const a = analyzeBuild(
      await buildInput({
        metadata: [],
        artifacts: [manifest({ version: '7.0.0' }), data('index.json')],
      }),
    )
    expect(a.summary.confirmed).toBe(0)
    expect(lookup(a, pkg).evidence).toContainEqual(
      expect.objectContaining({ signal: 'unbound', dataEntry: 'index' }),
    )
    expect(parseBuildAnalysis(JSON.stringify(a))).toEqual(a)
  })
  it.each([
    '',
    'BAD',
    '[',
    '[]',
    '{}',
    'true',
    '0',
    'null',
    '"constant"',
    '{"a":1,"\\u0061":2}',
    Buffer.from([91, 34, 255, 34, 93]),
  ])('withholds invalid or empty data sample %#', async (content) => {
    const a = analyzeBuild(
      await buildInput({ metadata: [], artifacts: [manifest({}), data('index.json', content)] }),
    )
    expect(a.summary.confirmed).toBe(0)
    expect(a.issues.map((i) => i.code)).toContain('empty-copy')
    expect(parseBuildAnalysis(JSON.stringify(a))).toEqual(a)
  })
  it('accepts a UTF-8 BOM and objects but enforces the byte limit', async () => {
    const candidate = (content: string) =>
      buildInput({ metadata: [], artifacts: [manifest({}), data('index.json', content)] })
    expect(analyzeBuild(await candidate('\ufeff{"α":1}')).summary.confirmed).toBe(1)
    const big = `["${'α'.repeat(2 * 1024 * 1024)}"]`
    expect(analyzeBuild(await candidate(big)).summary.confirmed).toBe(0)
  })
  it('never counts a package manifest as its own entry or an index hidden by index.js', async () => {
    for (const extra of [[], [data('index.js', '/* placeholder */'), data('index.json')]]) {
      const a = analyzeBuild(
        await buildInput({
          metadata: [],
          artifacts: [manifest(extra.length ? {} : { main: 'package.json' }), ...extra],
        }),
      )
      expect(a.summary.confirmed).toBe(0)
    }
  })
  it('does not use a loose index.json as data next to a JavaScript entry', async () => {
    const a = analyzeBuild(
      await buildInput({
        metadata: [],
        artifacts: [manifest({}), data('index.js', 'export{}'), data('index.json')],
      }),
    )
    expect(
      lookup(a, pkg)
        .evidence.filter((e) => e.signal === 'copied')
        .map((e) => e.artifact),
    ).toEqual([`${pkg}/index.js`])
    const c = structuredClone(a)
    const row = lookup(c, pkg)
    const proof = row.evidence.find((e) => e.signal === 'copied')
    if (!proof) throw Error('Missing fixture')
    proof.artifact = manifest({}).path
    proof.module = proof.artifact
    proof.bytes = c.artifacts.find((f) => f.path === proof.artifact)?.bytes ?? 0
    expect(() => parseBuildAnalysis(JSON.stringify(c))).toThrow()
  })
  it('keeps unresolved packages visible when a copied entry names no known installation', async () => {
    const artifacts = [
      {
        path: 'package.json',
        content: JSON.stringify({ name: '@unlisted/codes', version: '1.0.0' }),
      },
      { path: 'index.json', content: '[17]' },
    ]
    const a = analyzeBuild(
      await buildInput({
        directory: 'deploy/node_modules/@unlisted/codes',
        metadata: [],
        artifacts,
      }),
    )
    const row = lookup(a, 'deploy/node_modules/@unlisted/codes')
    expect(row.state).toBe('ARTIFACT_CONFIRMED')
    expect(row.stages).not.toContain('RESOLVED')
    expect(parseBuildAnalysis(JSON.stringify(a))).toEqual(a)
  })
  it.each(['index.json', 'catalog/items.json'])(
    'binds only the delivered entry on the CLI for %s',
    async (path) => {
      const dir = await fixture()
      const tree = 'stage/node_modules/ms'
      await mkdir(join(dir, tree, 'catalog'), { recursive: true })
      const fields = path === 'index.json' ? {} : { exports: `./${path}` }
      await writeFile(join(dir, tree, 'package.json'), manifest(fields).content)
      const source = join(dir, tree, path)
      await writeFile(source, '["a"]')
      await writeFile(join(dir, tree, 'unused.json'), '["b"]')
      const args = [
        'analyze-build',
        dir,
        '--artifact',
        tree,
        '--format',
        'json',
        '--sbom-format',
        'both',
      ]
      const run = await cli(args)
      expect(run.code, run.err).toBe(0)
      const a = parseBuildAnalysis(run.out)
      expect(a.summary.confirmed).toBe(1)
      expect(
        lookup(a, pkg)
          .evidence.filter((e) => e.signal === 'copied')
          .map((e) => e.artifact),
      ).toEqual([path])
      expect(a.artifacts.some((i) => 'payload' in i)).toBe(false)
      for (const ext of ['cdx', 'spdx']) {
        const verified = await cli([
          'verify-artifact',
          dir,
          '--artifact',
          tree,
          '--sbom',
          `.cradle/build/artifact.${ext}.json`,
          '--require-binding',
          '--require-confirmed',
          'pkg:npm/ms@2.0.0',
        ])
        expect(verified.code, verified.err).toBe(0)
      }
      await writeFile(source, '[   ]')
      expect((await cli(['verify-artifact', dir, '--artifact', tree])).code).toBe(1)
      const replaced = await cli(args)
      expect(replaced.code, replaced.err).toBe(0)
      expect(parseBuildAnalysis(replaced.out).summary.confirmed).toBe(0)
    },
  )
})
