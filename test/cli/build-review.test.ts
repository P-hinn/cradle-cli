import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { code, fixture, metafile, sourceMap } from '../build/support.js'
import { cli } from '../support/cli.js'
import { validateBom, validateSpdx } from '../support/schema.js'

async function run() {
  const dir = await fixture()
  const output = join(dir, '.cradle', 'build')
  const analysis = join(output, 'analysis.json')
  const result = await cli(['analyze-build', dir, '--sbom-format', 'both', '--format', 'json'])
  expect(result.code, result.err).toBe(0)
  return { dir, output, analysis, snapshot: JSON.parse(result.out) }
}
const load = async (file: string) => JSON.parse(await readFile(file, 'utf8'))

describe('verify-artifact', () => {
  it('checks exact bytes in both directions, including changes with zero size delta', async () => {
    const { dir } = await run()
    const args = ['verify-artifact', dir, '--format', 'json']
    const first = await cli(args)
    expect(first.code, first.err).toBe(0)
    expect(JSON.parse(first.out)).toMatchObject({ status: 'match', expectedFiles: 2, changes: [] })
    const strict = await cli([...args, '--strict'])
    expect(strict.code).toBe(1)
    expect(JSON.parse(strict.out).failures).toContain('unresolved')
    await writeFile(join(dir, 'dist', 'app.js'), code.replace('1', '2'))
    await rm(join(dir, 'dist', 'app.js.map'))
    await writeFile(join(dir, 'dist', 'extra.bin'), Buffer.from([0, 5]))
    const changed = await cli(args)
    expect(changed.code).toBe(1)
    expect(JSON.parse(changed.out)).toMatchObject({
      status: 'different',
      changes: [
        { path: 'app.js', change: 'changed' },
        { path: 'app.js.map', change: 'removed' },
        { path: 'extra.bin', change: 'added' },
      ],
    })
  })
  it('does not pass on an empty reference directory', async () => {
    const dir = await fixture()
    await mkdir(join(dir, 'empty'))
    expect((await cli(['analyze-build', dir, '--artifact', 'empty'])).code).toBe(0)
    const verify = await cli(['verify-artifact', dir, '--artifact', 'empty', '--format', 'json'])
    expect(verify.code).toBe(1)
    expect(JSON.parse(verify.out).status).toBe('unverifiable')
  })
  it('rejects a supplied SBOM missing a confirmed version, even if the files match', async () => {
    const { dir, output } = await run()
    const file = join(output, 'artifact.cdx.json')
    const args = ['verify-artifact', dir, '--sbom', file, '--format', 'json']
    expect((await cli(args)).code).toBe(0)
    const doc = await load(file)
    doc.components = []
    doc.dependencies = []
    await writeFile(file, JSON.stringify(doc))
    const check = await cli(args)
    expect(check.code).toBe(1)
    expect(JSON.parse(check.out)).toMatchObject({
      status: 'match',
      failures: ['missing-confirmed'],
      comparison: { missing: ['ms@2.1.3'] },
    })
  })
  it.each(['cdx', 'spdx'])(
    'rejects %s evidence from another file set with identical package versions',
    async (format) => {
      const { dir, output } = await run()
      const file = join(output, `artifact.${format}.json`)
      const args = ['verify-artifact', dir, '--sbom', file, '--format', 'json']
      expect(JSON.parse((await cli(args)).out).comparison.binding).toBe('match')
      await writeFile(join(dir, 'dist', 'app.js'), code.replace('1', '2'))
      expect((await cli(['analyze-build', dir, '--output-dir', 'other'])).code).toBe(0)
      const result = await cli([...args, '--analysis', 'other/analysis.json'])
      expect(result.code, result.err).toBe(1)
      expect(JSON.parse(result.out)).toMatchObject({
        status: 'match',
        comparison: { confirmed: 1, covered: 1, binding: 'different' },
        failures: ['build-binding'],
      })
      const strict = await cli([
        'sbom-quality',
        file,
        '--analysis',
        join(dir, 'other', 'analysis.json'),
        '--strict',
        '--format',
        'json',
      ])
      expect(JSON.parse(strict.out).failures).toContain('build-binding')
    },
  )
  it.each(['cdx', 'spdx'])(
    'detects changed provenance in %s even with the same files and versions',
    async (format) => {
      const { dir, output, analysis, snapshot } = await run()
      const file = join(output, `artifact.${format}.json`)
      const args = ['verify-artifact', dir, '--sbom', file, '--format', 'json']
      // Reformatting and object key order are not evidence changes.
      await writeFile(
        analysis,
        JSON.stringify(snapshot, (_, value) =>
          value && typeof value === 'object' && !Array.isArray(value)
            ? Object.fromEntries(Object.entries(value).reverse())
            : value,
        ),
      )
      expect(JSON.parse((await cli(args)).out).comparison.binding).toBe('match')
      // The esbuild document is outside dist. The graph and payload remain identical.
      await writeFile(join(dir, 'metafile.json'), JSON.stringify(metafile(5)))
      expect((await cli(['analyze-build', dir, '--output-dir', 'other'])).code).toBe(0)
      const result = await cli([...args, '--analysis', 'other/analysis.json'])
      expect(result.code, result.err).toBe(1)
      expect(JSON.parse(result.out)).toMatchObject({
        status: 'match',
        changes: [],
        comparison: { binding: 'different', covered: 1, confirmed: 1 },
        failures: ['build-binding'],
      })
    },
  )
  it('distinguishes malformed build claims from a supplier who makes no file claim', async () => {
    const { dir, output } = await run()
    const file = join(output, 'artifact.cdx.json')
    const doc = await load(file)
    const args = ['verify-artifact', dir, '--sbom', file, '--format', 'json']
    doc.metadata.properties = [{ name: 'cradle:build:inventory', value: '{}' }]
    await writeFile(file, JSON.stringify(doc))
    const invalid = await cli(args)
    expect(invalid.code).toBe(1)
    expect(JSON.parse(invalid.out).comparison.binding).toBe('invalid')
    doc.metadata.properties = []
    await writeFile(file, JSON.stringify(doc))
    const absent = await cli(args)
    expect(absent.code).toBe(0)
    expect(JSON.parse(absent.out).comparison.binding).toBe('unreported')
  })
  it('rejects malformed, inconsistent and unsafe snapshots with exit 2', async () => {
    const { dir, analysis, snapshot } = await run()
    for (const record of [
      null,
      { ...snapshot, schemaVersion: 9 },
      { ...snapshot, summary: { ...snapshot.summary, confirmed: 10 } },
      { ...snapshot, artifacts: [...snapshot.artifacts, ...snapshot.artifacts] },
      { ...snapshot, artifacts: [{ ...snapshot.artifacts[0], path: '../private' }] },
      { ...snapshot, components: [{ ...snapshot.components[0], evidence: [null] }] },
      { ...snapshot, components: [...snapshot.components, ...snapshot.components] },
    ]) {
      await writeFile(analysis, JSON.stringify(record))
      const result = await cli(['verify-artifact', dir])
      expect(result.code).toBe(2)
      expect(result.err).toContain('Invalid or inconsistent')
    }
  })
})

describe('compare-builds', () => {
  it('distinguishes lost evidence from exclusion and fails only on a selected rule', async () => {
    const { dir, analysis } = await run()
    await rm(join(dir, 'dist', 'app.js.map'))
    await cli(['analyze-build', dir, '--output-dir', 'second'])
    const args = [
      'compare-builds',
      analysis,
      join(dir, 'second', 'analysis.json'),
      '--format',
      'json',
    ]
    expect((await cli([...args, '--fail-on', 'version'])).code).toBe(0)
    const gated = await cli([...args, '--fail-on', 'lost'])
    expect(gated.code).toBe(1)
    const diff = JSON.parse(gated.out)
    expect(diff.failures).toEqual(['lost'])
    expect(diff.components).toContainEqual(
      expect.objectContaining({
        before: expect.objectContaining({ state: 'ARTIFACT_CONFIRMED' }),
        after: expect.objectContaining({ delivery: 'unknown' }),
      }),
    )
    expect((await cli([...args, '--fail-on', 'invalid'])).code).toBe(2)
  })
  it('detects an actual version transition in one of two installations', async () => {
    const { dir, analysis } = await run()
    const path = join(dir, 'package-lock.json')
    const lock = await load(path)
    lock.packages['node_modules/debug/node_modules/ms'].version = '2.1.4'
    await writeFile(path, JSON.stringify(lock))
    await cli(['analyze-build', dir, '--output-dir', 'second'])
    const diff = await cli([
      'compare-builds',
      analysis,
      join(dir, 'second', 'analysis.json'),
      '--format',
      'json',
      '--fail-on',
      'version',
    ])
    expect(diff.code).toBe(1)
    expect(JSON.parse(diff.out).components).toMatchObject([
      { before: { version: '2.1.3' }, after: { version: '2.1.4' } },
    ])
  })
  it('distinguishes a changed external input from a changed artifact', async () => {
    const { dir, analysis, snapshot } = await run()
    const old = snapshot.inputs.find((i: { provider: string }) => i.provider === 'esbuild')
    await writeFile(join(dir, 'metafile.json'), JSON.stringify(metafile(6)))
    expect((await cli(['analyze-build', dir, '--output-dir', 'other'])).code).toBe(0)
    const args = ['compare-builds', analysis, join(dir, 'other', 'analysis.json')]
    const result = await cli([...args, '--fail-on', 'evidence', '--format', 'json'])
    expect(result.code, result.err).toBe(1)
    expect(JSON.parse(result.out)).toMatchObject({
      inputs: [
        {
          path: 'metafile.json',
          provider: 'esbuild',
          change: 'changed',
          before: old.sha256,
          after: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
      ],
      graphChanged: false,
      files: [],
      kinds: ['evidence'],
      failures: ['evidence'],
    })
    for (const format of ['html', 'text', 'markdown']) {
      const review = await cli([...args, '--format', format])
      expect(review.out).toContain('esbuild · metafile.json')
    }
  })
  it('identifies inputs added and removed and exposes a change in scope', async () => {
    const { dir, analysis, snapshot } = await run()
    const other = join(dir, 'change.json')
    await writeFile(
      other,
      JSON.stringify({
        ...snapshot,
        directory: 'release',
        inputs: snapshot.inputs.map((i: { path: string }) =>
          i.path === 'metafile.json' ? { ...i, path: 'new.json' } : i,
        ),
      }),
    )
    const result = await cli([
      'compare-builds',
      analysis,
      other,
      '--format',
      'json',
      '--fail-on',
      'scope',
    ])
    expect(result.code, result.err).toBe(1)
    expect(JSON.parse(result.out)).toMatchObject({
      settings: { before: { directory: 'dist' }, after: { directory: 'release' } },
      inputs: [
        { change: 'removed', path: 'metafile.json', after: null },
        { change: 'added', path: 'new.json', before: null },
      ],
      failures: ['scope'],
    })
  })
  it('reports identical snapshots without artificial changes', async () => {
    const { analysis } = await run()
    const result = await cli([
      'compare-builds',
      analysis,
      analysis,
      '--fail-on',
      'any',
      '--format',
      'json',
    ])
    expect(result.code, result.err).toBe(0)
    expect(JSON.parse(result.out)).toMatchObject({
      kinds: [],
      unchanged: 3,
      components: [],
      files: [],
    })
  })
})

describe('sbom-quality', () => {
  it.each(['cdx', 'spdx'])('counts claims and checks evidence in %s', async (format) => {
    const { analysis, output } = await run()
    const args = [
      'sbom-quality',
      join(output, `sbom.${format}.json`),
      '--analysis',
      analysis,
      '--format',
      'json',
    ]
    const result = await cli(args)
    expect(result.code, result.err).toBe(0)
    expect(JSON.parse(result.out)).toMatchObject({
      counts: { identified: 3, licenses: 3, checksums: 3, linked: 3, documented: 3 },
      comparison: {
        confirmed: 1,
        covered: 1,
        missing: [],
        unverified: ['debug@4.3.7', 'ms@2.0.0'],
      },
    })
    const gated = await cli([...args, '--strict'])
    expect(gated.code).toBe(1)
    expect(JSON.parse(gated.out).failures).toEqual(['unverified'])
  })
  it('reports a different version and unidentifiable records separately', async () => {
    const { dir, analysis, output } = await run()
    const file = join(dir, 'supplier.json')
    const doc = await load(join(output, 'artifact.cdx.json'))
    const pkg = doc.components[0]
    pkg.version = '2.0.0'
    pkg.purl = 'pkg:npm/ms@2.0.0'
    doc.components.push({ name: 'unknown', 'bom-ref': 'unknown', type: 'library' })
    await writeFile(file, JSON.stringify(doc))
    const result = await cli([
      'sbom-quality',
      file,
      '--analysis',
      analysis,
      '--format',
      'json',
      '--strict',
    ])
    expect(result.code).toBe(1)
    expect(JSON.parse(result.out)).toMatchObject({
      counts: { unidentified: 1 },
      comparison: { differentVersions: ['ms@2.1.3'] },
    })
  })
})

describe('existing scan and new commands', () => {
  it('reuses evidence only for the matching graph and scope, and keeps normal scans unchanged', async () => {
    const { dir, analysis } = await run()
    const args = ['scan', dir, '--offline', '--sbom-format', 'both', '--build-analysis', analysis]
    const mismatch = await cli(args)
    expect(mismatch.code).toBe(2)
    const ok = await cli([...args, '--include-dev'])
    expect(ok.code, ok.err).toBe(0)
    const cdx = await load(join(dir, '.cradle', 'sbom.cdx.json'))
    expect(validateBom(cdx, '1.6').errors).toEqual([])
    expect(validateSpdx(await load(join(dir, '.cradle', 'sbom.spdx.json'))).errors).toEqual([])
    expect(JSON.stringify(cdx)).toContain('ARTIFACT_CONFIRMED')
    const html = join(dir, '.cradle', 'report.html')
    expect(await readFile(html, 'utf8')).toContain('id="build"')
    expect((await cli(['scan', dir, '--offline'])).code).toBe(0)
    expect(await readFile(html, 'utf8')).not.toContain('id="build"')
    const path = join(dir, 'package-lock.json')
    const lock = await load(path)
    lock.packages['node_modules/debug'].integrity = `sha512-${Buffer.alloc(64).toString('base64')}`
    await writeFile(path, JSON.stringify(lock))
    expect((await cli([...args, '--include-dev'])).code).toBe(2)
  })
  it('renders all three review commands to HTML and escapes untrusted names', async () => {
    const { analysis, dir, output } = await run()
    await writeFile(
      join(dir, 'dist', 'app.js.map'),
      JSON.stringify(sourceMap({ file: 'other.js' })),
    )
    for (const args of [
      ['verify-artifact', dir],
      ['compare-builds', analysis, analysis],
      ['sbom-quality', join(output, 'sbom.spdx.json')],
    ]) {
      const result = await cli([...args, '--lang', 'de', '--format', 'html'])
      expect(result.code).toBe(args[0] === 'verify-artifact' ? 1 : 0)
      expect(result.out).toContain('<html lang="de">')
      expect(result.out).toContain('id="cradle-data"')
      expect(result.calls).toHaveLength(0)
    }
  })
  it.each(['verify-artifact', 'compare-builds', 'sbom-quality', 'analyze-build'])(
    'documents %s and rejects missing inputs',
    async (name) => {
      expect((await cli([name, '--help'])).out).toContain('Usage:')
      expect((await cli([name, 'missing', 'too', 'many'])).code).toBe(2)
    },
  )
})
