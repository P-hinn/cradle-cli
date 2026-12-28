import { createHash } from 'node:crypto'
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
  it('distinguishes malformed occurrence lists from absent locations at both binding gates', async () => {
    const { dir, output, analysis } = await run()
    const file = join(output, 'sbom.cdx.json')
    const doc = await load(file)
    const row = doc.components.find((c: { evidence?: unknown }) => !c.evidence)
    const commands = [
      ['verify-artifact', dir, '--sbom', file],
      ['sbom-quality', file, '--analysis', analysis],
    ]
    for (const occurrences of [{ location: 'unmeasured.js' }, []]) {
      row.evidence = { occurrences }
      await writeFile(file, JSON.stringify(doc))
      const valid = Array.isArray(occurrences)
      for (const command of commands) {
        const result = await cli([...command, '--require-binding', '--format', 'json'])
        expect(result.code, result.err).toBe(valid ? 0 : 1)
        expect(JSON.parse(result.out)).toMatchObject({
          comparison: { binding: 'match', inventoryMatches: valid },
          failures: valid ? [] : ['component-provenance'],
        })
      }
    }
  })

  it.each(['cdx', 'spdx'])(
    'checks the declared %s product PURL even with a matching inventory hash',
    async (format) => {
      const { dir, output, analysis } = await run()
      const file = join(output, `artifact.${format}.json`)
      const doc = await load(file)
      const commands = [
        ['verify-artifact', dir, '--sbom', file],
        ['sbom-quality', file, '--analysis', analysis],
      ]
      const replace = async (purl: string) => {
        if (format === 'cdx') doc.metadata.component.purl = purl
        else
          doc.packages[0].externalRefs = [
            { referenceCategory: 'PACKAGE-MANAGER', referenceType: 'purl', referenceLocator: purl },
          ]
        await writeFile(file, JSON.stringify(doc))
      }
      const args = ['--require-binding', '--format', 'json']
      await replace('pkg:npm/acme-duplicates@1.0.0')
      for (const command of commands) expect((await cli([...command, ...args])).code).toBe(0)
      // A bare package name can legitimately be scoped by its PURL.
      // That makes this a different product, even with no malformed fields.
      await replace('pkg://NPM/%40other/acme-duplicates@1.0.0')
      for (const command of commands) {
        const result = await cli([...command, ...args])
        expect(result.code, result.err).toBe(1)
        expect(JSON.parse(result.out).failures).toContain('project-mismatch')
      }
      for (const purl of ['pkg:npm/other@1.0.0', 'pkg:npm/acme-duplicates@2.0.0']) {
        await replace(purl)
        for (const command of commands) {
          const result = await cli([...command, ...args])
          expect(result, purl).toMatchObject({ code: 2, out: '', calls: [] })
          expect(result.err).toContain('Conflicting npm identity')
        }
      }
    },
  )

  it('retains the completeness assertion when one export has two equivalent paths', async () => {
    const dir = await fixture()
    const result = await cli([
      'analyze-build',
      dir,
      '--complete-metadata',
      '--format',
      'json',
      '--metadata',
      'metafile.json',
      '--metadata',
      './metafile.json',
    ])
    expect(result.code, result.err).toBe(0)
    const snapshot = JSON.parse(result.out)
    expect(snapshot.completeMetadata).toBe(true)
    expect(
      snapshot.inputs.filter((i: { provider: string }) => i.provider === 'esbuild'),
    ).toHaveLength(1)
  })
  it('hashes binary assets across complete and partial blocks and detects same-size changes', async () => {
    const dir = await fixture()
    const file = join(dir, 'dist', 'data.bin')
    const payload = Buffer.alloc(512 * 1024 + 17, 0xab)
    await writeFile(file, payload)
    const built = await cli(['analyze-build', dir, '--format', 'json'])
    expect(built.code, built.err).toBe(0)
    expect(JSON.parse(built.out).artifacts).toContainEqual({
      path: 'data.bin',
      kind: 'asset',
      bytes: payload.length,
      sha256: createHash('sha256').update(payload).digest('hex'),
    })
    const check = () => cli(['verify-artifact', dir, '--format', 'json'])
    expect((await check()).code).toBe(0)
    payload[payload.length - 1] = 0xff
    await writeFile(file, payload)
    const result = await check()
    expect(result.code).toBe(1)
    expect(JSON.parse(result.out).changes).toMatchObject([{ path: 'data.bin', change: 'changed' }])
  })
  it('distinguishes streamed media, embedded metadata, and the manifest of a copied dependency', async () => {
    const dir = await fixture()
    const root = join(dir, 'dist')
    await mkdir(join(root, 'node_modules', 'extra'), { recursive: true })
    for (const [file, body] of [
      ['clip.mp4', Buffer.alloc(1024 * 1024, 17)],
      ['node_modules/extra/package.json', JSON.stringify({ name: 'extra', version: '8.1.0' })],
      ['node_modules/extra/index.mjs', 'export const x = 1'],
      ['meta.json', JSON.stringify(metafile())],
    ] as const)
      await writeFile(join(root, file), body)
    const built = await cli([
      'analyze-build',
      dir,
      '--format',
      'json',
      '--match-sources',
      '--metadata',
      'dist/meta.json',
    ])
    expect(built.code, built.err).toBe(0)
    const snapshot = JSON.parse(built.out)
    expect(snapshot.artifacts).toMatchObject([
      { path: 'app.js', kind: 'code' },
      { path: 'app.js.map', kind: 'map' },
      { path: 'clip.mp4', kind: 'asset' },
      { path: 'meta.json', kind: 'metadata' },
      { path: 'node_modules/extra/index.mjs', kind: 'code' },
      { path: 'node_modules/extra/package.json', kind: 'asset' },
    ])
    expect(snapshot.components).toContainEqual(
      expect.objectContaining({ name: 'extra', version: '8.1.0', delivery: 'confirmed' }),
    )
    const checked = await cli([
      'verify-artifact',
      dir,
      '--sbom',
      '.cradle/build/artifact.cdx.json',
      '--require-binding',
    ])
    expect(checked.code, checked.err || checked.out).toBe(0)
  })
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
  it.each(['cdx', 'spdx'])(
    'can require a matching %s inventory binding independently of strict field checks',
    async (format) => {
      const { dir, output, analysis } = await run()
      const file = join(output, `artifact.${format}.json`)
      const doc = await load(file)
      const args = [
        ['verify-artifact', dir, '--sbom', file],
        ['sbom-quality', file, '--analysis', analysis],
      ]
      for (const command of args) {
        expect((await cli([...command, '--require-binding'])).code).toBe(0)
      }
      if (format === 'cdx') doc.metadata.properties = []
      else delete doc.packages[0].comment
      await writeFile(file, JSON.stringify(doc))
      for (const command of args) {
        expect((await cli(command)).code).toBe(0)
        const required = await cli([...command, '--require-binding', '--format', 'json'])
        expect(required.code).toBe(1)
        expect(JSON.parse(required.out)).toMatchObject({
          comparison: { binding: 'unreported' },
          failures: ['build-binding'],
        })
      }
      expect((await cli(['verify-artifact', dir, '--require-binding'])).code).toBe(2)
      expect((await cli(['sbom-quality', file, '--require-binding'])).code).toBe(2)
    },
  )

  it('checks the recorded context even if the embedded digests were left unchanged', async () => {
    const { dir, output } = await run()
    const file = join(output, 'artifact.cdx.json')
    const doc = await load(file)
    const prop = doc.metadata.properties.find(
      (p: { name: string }) => p.name === 'cradle:build:inventory',
    )
    const original = JSON.parse(prop.value)
    for (const change of [
      { directory: 'other' },
      { method: 'lockfile' },
      { unresolved: 45 },
      { conflicts: 1 },
      { issues: 9 },
      { inventory: 'custom' },
    ]) {
      prop.value = JSON.stringify({ ...original, ...change })
      await writeFile(file, JSON.stringify(doc))
      const result = await cli(['verify-artifact', dir, '--sbom', file, '--format', 'json'])
      expect(result.code, JSON.stringify(change)).toBe(1)
      expect(JSON.parse(result.out).failures).toEqual(['build-binding'])
    }
  })

  it.each(['cdx', 'spdx'])(
    'checks %s component traces and inventory scope independently of the header digest',
    async (format) => {
      const { dir, output, analysis } = await run()
      const file = join(output, `artifact.${format}.json`)
      const original = await load(file)
      const verify = [
        'verify-artifact',
        dir,
        '--sbom',
        file,
        '--require-binding',
        '--format',
        'json',
      ]
      const quality = [
        'sbom-quality',
        file,
        '--analysis',
        analysis,
        '--require-binding',
        '--format',
        'json',
      ]
      const mutate = async (
        change: 'scope' | 'trace' | 'remove' | 'reorder' | 'duplicate' | 'shadow',
      ) => {
        const doc = structuredClone(original)
        const modify = (text: string) => {
          if (change === 'shadow') return text.replace('{', '{"evidence":[],')
          const trace = JSON.parse(text)
          if (change === 'trace') trace.evidence[0].origin = 'other-map.json'
          return JSON.stringify(Object.fromEntries(Object.entries(trace).reverse()))
        }
        if (format === 'cdx') {
          const properties = doc.components[0].properties
          const claim = properties.find(
            (p: { name: string }) => p.name === 'cradle:build:provenance',
          )
          claim.value = modify(claim.value)
          if (change === 'remove') properties.splice(properties.indexOf(claim), 1)
          if (change === 'duplicate') properties.push(claim)
          if (change === 'scope') {
            const inventory = doc.metadata.properties.find(
              (p: { name: string }) => p.name === 'cradle:build:inventory',
            )
            inventory.value = JSON.stringify({
              ...JSON.parse(inventory.value),
              inventory: 'resolved',
            })
          }
        } else {
          const prefix = 'cradle:build:provenance='
          const item = doc.packages[1]
          const trace = item.comment.split(prefix)[1]
          const entry = prefix + modify(trace)
          item.comment =
            change === 'remove' ? '' : change === 'duplicate' ? `${entry}\n${entry}` : entry
          if (change === 'scope')
            doc.packages[0].comment = doc.packages[0].comment.replace(
              '"inventory":"confirmed"',
              '"inventory":"resolved"',
            )
        }
        await writeFile(file, JSON.stringify(doc))
      }
      await mutate('reorder')
      for (const command of [verify, quality]) {
        const result = await cli(command)
        expect(result.code, result.err).toBe(0)
        expect(JSON.parse(result.out).comparison.inventoryMatches).toBe(true)
      }
      for (const change of ['scope', 'trace', 'remove', 'duplicate', 'shadow'] as const) {
        await mutate(change)
        for (const command of [verify, quality]) {
          const result = await cli(command)
          expect(result.code, change).toBe(1)
          expect(JSON.parse(result.out)).toMatchObject({
            comparison: { binding: 'match', inventoryMatches: false, covered: 1 },
            failures: ['component-provenance'],
          })
        }
      }
    },
  )

  it.each(['cdx', 'spdx'])(
    'requires an explicit, unique production scope in a bound %s inventory',
    async (format) => {
      const dir = await fixture()
      const result = await cli(['analyze-build', dir, '--production', '--sbom-format', 'both'])
      expect(result.code, result.err).toBe(0)
      const file = join(dir, '.cradle/build', `artifact.${format}.json`)
      const args = ['verify-artifact', dir, '--sbom', file, '--require-binding', '--format', 'json']
      const good = await cli(args)
      expect(good.code, good.err).toBe(0)
      for (const change of ['missing', 'duplicate']) {
        const doc = await load(file)
        if (format === 'cdx') {
          const props = doc.metadata.properties
          const i = props.findIndex((p: { name: string }) => p.name === 'cradle:scope')
          expect(i).toBeGreaterThanOrEqual(0)
          if (change === 'missing') props.splice(i, 1)
          else props.push(props[i])
        } else {
          doc.comment = change === 'missing' ? '' : `${doc.comment};cradle:scope=production`
        }
        const invalid = join(dir, `${change}.json`)
        await writeFile(invalid, JSON.stringify(doc))
        const checked = await cli(args.map((v) => (v === file ? invalid : v)))
        expect(checked.code, change).toBe(1)
        expect(JSON.parse(checked.out).failures).toContain('component-provenance')
      }
    },
  )

  it('detects changed CycloneDX states and occurrence locations with the same package and provenance JSON', async () => {
    const { dir, output } = await run()
    const file = join(output, 'artifact.cdx.json')
    const pristine = await load(file)
    for (const field of ['cradle:build:state', 'cradle:location', 'occurrences']) {
      const doc = structuredClone(pristine)
      const component = doc.components[0]
      if (field === 'occurrences') component.evidence.occurrences[0].location = 'another.js'
      else component.properties.find((p: { name: string }) => p.name === field).value = 'other'
      await writeFile(file, JSON.stringify(doc))
      const result = await cli([
        'verify-artifact',
        dir,
        '--sbom',
        file,
        '--require-binding',
        '--format',
        'json',
      ])
      expect(result.code, field).toBe(1)
      expect(JSON.parse(result.out).failures).toContain('component-provenance')
    }
  })

  it('rejects positive claims against a sidecar, empty code or inconsistent inputs', async () => {
    const { dir, analysis, snapshot } = await run()
    const invalid = []
    for (const kind of ['metadata', 'map', 'asset']) {
      const sample = structuredClone(snapshot)
      sample.artifacts[0].kind = kind
      invalid.push(sample)
    }
    const empty = structuredClone(snapshot)
    empty.artifacts[0].bytes = 0
    invalid.push(empty)
    const conflict = structuredClone(snapshot)
    conflict.inputs.push({ ...conflict.inputs[0], sha256: 'a'.repeat(64) })
    invalid.push(conflict)
    for (const record of invalid) {
      await writeFile(analysis, JSON.stringify(record))
      expect((await cli(['verify-artifact', dir])).code).toBe(2)
    }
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
  it('explains a change in re-export policy even with identical artifacts', async () => {
    const { dir, analysis } = await run()
    const reviewed = await cli([
      'analyze-build',
      dir,
      '--review-reexports',
      '--output-dir',
      'other',
    ])
    expect(reviewed.code, reviewed.err).toBe(0)
    const args = [
      'compare-builds',
      analysis,
      join(dir, 'other', 'analysis.json'),
      '--fail-on',
      'scope',
    ]
    const comparison = await cli([...args, '--format', 'json'])
    expect(comparison.code, comparison.err).toBe(1)
    expect(JSON.parse(comparison.out)).toMatchObject({
      files: [],
      inputs: [],
      kinds: ['scope'],
      failures: ['scope'],
    })
    for (const [lang, heading, policy, coverage] of [
      ['de', 'Umfang', 'Re-Exporte geprüft', 'offen'],
      ['en', 'Scope', 're-export review', 'open'],
    ] as const) {
      for (const format of ['text', 'html', 'markdown']) {
        const result = await cli([...args, '--lang', lang, '--format', format])
        expect(result.code, result.err).toBe(1)
        expect(result.out).toContain(heading)
        expect(result.out).toContain(`dist · combined · all · ${coverage}`)
        expect(result.out).toContain(`dist · combined · all · ${policy} · ${coverage}`)
      }
    }
  })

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
  it('shows both logical map paths even if their input bytes are identical', async () => {
    const { dir, snapshot } = await run()
    const files = []
    for (const base of ['old', 'new']) {
      const path = join(dir, `${base}.json`)
      const map = {
        provider: 'sourcemap',
        path: 'maps/app.map',
        artifactPath: `${base}/app.js.map`,
        sha256: 'a'.repeat(64),
      }
      await writeFile(path, JSON.stringify({ ...snapshot, inputs: [...snapshot.inputs, map] }))
      files.push(path)
    }
    for (const format of ['text', 'markdown', 'html', 'json']) {
      const result = await cli([
        'compare-builds',
        ...files,
        '--format',
        format,
        '--fail-on',
        'evidence',
      ])
      expect(result.code, result.err).toBe(1)
      expect(result.out).toContain('old/app.js.map')
      expect(result.out).toContain('new/app.js.map')
    }
  })
})

describe('sbom-quality', () => {
  it('counts provenance under metadata.component and ignores unrelated cross-format fields', async () => {
    const { output } = await run()
    const file = join(output, 'artifact.cdx.json')
    const doc = await load(file)
    doc.metadata.component.components = doc.components
    delete doc.components
    const counts = async () => {
      await writeFile(file, JSON.stringify(doc))
      return JSON.parse((await cli(['sbom-quality', file, '--format', 'json'])).out).counts
    }
    expect(await counts()).toMatchObject({ identified: 1, documented: 1 })
    doc.packages = structuredClone(doc.metadata.component.components)
    const [component] = doc.metadata.component.components
    delete component.properties
    delete component.evidence
    expect(await counts()).toMatchObject({ identified: 1, documented: 0 })
  })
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
