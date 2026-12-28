import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { analyzeBuild, type BuildInput, verifyArtifact } from '../../src/index.js'
import { cli } from '../support/cli.js'
import { buildInput, fixture, metafile, moduleId } from './support.js'

const confirmed = 'pkg:npm/ms@2.1.3'
const other = 'pkg:npm/ms@2.0.0'
const scoped = 'pkg:npm/%40acme/component@1.2.3-beta.1+build'
const both = { requireConfirmed: [confirmed], requireExcluded: [other] }

async function explicitZero() {
  const meta = metafile()
  return buildInput({
    completeMetadata: true,
    metadata: [
      {
        path: 'meta.json',
        data: {
          ...meta,
          inputs: { ...meta.inputs, 'node_modules/ms/index.js': { bytes: 42 } },
          outputs: {
            'dist/app.js': {
              ...meta.outputs['dist/app.js'],
              inputs: {
                [moduleId]: { bytesInOutput: 3 },
                'node_modules/ms/index.js': { bytesInOutput: 0 },
              },
            },
          },
        },
      },
    ],
  })
}
function check(input: BuildInput) {
  return verifyArtifact(analyzeBuild(input), input.artifacts, both).requirements
}

describe('per-release verification', () => {
  it('distinguishes confirmed, explicitly excluded and unknown versions without changing the default object', async () => {
    const input = await explicitZero()
    const analysis = analyzeBuild(input)
    expect(verifyArtifact(analysis, input.artifacts)).not.toHaveProperty('requirements')
    expect(check(input)).toMatchObject([
      {
        purl: confirmed,
        expected: 'confirmed',
        status: 'met',
        matches: [{ location: 'node_modules/debug/node_modules/ms', state: 'ARTIFACT_CONFIRMED' }],
      },
      {
        purl: other,
        expected: 'excluded',
        status: 'met',
        matches: [{ location: 'node_modules/ms', state: 'EXCLUDED' }],
      },
    ])
    expect(check({ ...input, completeMetadata: false })?.map((r) => r.status)).toEqual([
      'met',
      'unresolved',
    ])
    expect(
      verifyArtifact(analysis, input.artifacts, {
        requireConfirmed: [other],
        requireExcluded: [confirmed],
      }).requirements?.map((r) => r.status),
    ).toEqual(['contradicted', 'contradicted'])
  })

  it('does not count missing releases, mere build evidence or an unresolved version as exclusions', async () => {
    const input = await explicitZero()
    expect(check({ ...input, method: 'metadata' })?.map((r) => r.status)).toEqual([
      'unresolved',
      'met',
    ])
    const pending = await buildInput({
      manifests: [{ path: 'package.json', manifest: { dependencies: { noversion: '^1' } } }],
    })
    const report = verifyArtifact(analyzeBuild(pending), pending.artifacts, {
      requireExcluded: ['pkg:npm/unknown@1.2.3', 'pkg:npm/noversion@1.0.0', 'pkg:npm/ms@9.0.0'],
    })
    expect(report.requirements?.map((r) => r.status)).toEqual(['missing', 'unresolved', 'missing'])
  })

  it('checks all copies for exclusion and only needs one confirmed occurrence for inclusion', async () => {
    const input = await explicitZero()
    const base = input.graph.components.find((c) => c.location === 'node_modules/ms')
    if (!base) throw new Error('missing copy')
    input.graph.components.push({
      ...base,
      location: 'node_modules/debug/node_modules/extra/node_modules/ms',
      bomRef: 'extra',
    })
    const rows = check(input)
    expect(rows?.[1]).toMatchObject({ status: 'unresolved' })
    expect(rows?.[1]?.matches).toHaveLength(2)
    input.graph.components.push({
      ...base,
      version: '2.1.3',
      location: 'node_modules/else/node_modules/ms',
      bomRef: 'another',
    })
    expect(check(input)?.[0]).toMatchObject({ status: 'met' })
  })

  it('accepts a confirmed scoped copy, normalizes selectors and deduplicates equivalent requests', async () => {
    const prefix = 'node_modules/@acme/component'
    const input = await buildInput({
      metadata: [],
      artifacts: [
        { path: `${prefix}/index.mjs`, content: 'export const example=1' },
        {
          path: `${prefix}/package.json`,
          content: JSON.stringify({ name: '@acme/component', version: '1.2.3-beta.1+build' }),
        },
      ],
    })
    const result = verifyArtifact(analyzeBuild(input), input.artifacts, {
      requireConfirmed: [
        scoped,
        scoped.replace('%40', '@'),
        scoped,
        scoped.replace('pkg:npm/', 'pkg://NPM/'),
      ],
    })
    expect(result.requirements).toHaveLength(1)
    expect(result.requirements?.[0]).toMatchObject({ purl: scoped, status: 'met' })
  })

  it('refuses to pass against changed or unverifiable payloads even when the reference matches', async () => {
    const input = await explicitZero()
    const changed = verifyArtifact(analyzeBuild(input), [], both)
    expect(changed.status).toBe('different')
    expect(changed.requirements?.map((r) => r.status)).toEqual(['unverified', 'unverified'])
    const none = await buildInput({ artifacts: [], metadata: [] })
    expect(check(none)?.map((r) => r.status)).toEqual(['unverified', 'unverified'])
  })

  it.each([
    'ms',
    'pkg:npm/ms',
    'pkg:npm/ms@latest',
    'pkg:npm/ms@^1.0.0',
    'pkg:npm/ms@2.1.3#part',
    'pkg:npm/ms@2.1.3?os=unix',
    'pkg:npm/acme/mod@1.0.0',
    'pkg:pypi/ms@2.1.3',
    'pkg:npm/a%2Fb@1.2.3',
    'pkg:npm/%ZZ@1.0.0',
    'pkg:npm/MS@2.1.3%20',
    'pkg:npm///ms@2.1.3',
    '',
  ])('requires an exact npm purl without qualifiers for %j', async (purl) => {
    const input = await buildInput()
    expect(() =>
      verifyArtifact(analyzeBuild(input), input.artifacts, { requireConfirmed: [purl] }),
    ).toThrow(/npm package URL/i)
  })
})

describe('verify-artifact policies', () => {
  it('keeps strict and targeted policies independent and works with a bound SBOM', async () => {
    const dir = await fixture()
    expect((await cli(['analyze-build', dir])).code).toBe(0)
    const args = [
      'verify-artifact',
      dir,
      '--format',
      'json',
      '--require-confirmed',
      confirmed,
      '--sbom',
      '.cradle/build/artifact.cdx.json',
      '--require-binding',
    ]
    const pass = await cli(args)
    expect(pass.code, pass.err).toBe(0)
    expect(JSON.parse(pass.out).requirements).toMatchObject([{ status: 'met' }])
    expect((await cli([...args, '--strict'])).code).toBe(1)
    const fail = await cli([
      ...args,
      '--require-excluded',
      other,
      '--require-excluded',
      'pkg:npm/missing@1.0.0',
    ])
    expect(fail.code).toBe(1)
    expect(JSON.parse(fail.out)).toMatchObject({
      status: 'match',
      requirements: [{ status: 'met' }, { status: 'unresolved' }, { status: 'missing' }],
      failures: ['component-requirements'],
    })
    expect(fail.calls).toHaveLength(0)
  })

  it.each([
    ['text', 'en', 'met'],
    ['markdown', 'de', 'erfüllt'],
    ['html', 'de', 'erfüllt'],
  ])('reports the requested release in %s', async (format, lang, word) => {
    const dir = await fixture()
    await rm(join(dir, 'dist', 'app.js.map'))
    await writeFile(join(dir, 'dist', 'app.js'), 'abc')
    const data = metafile(0)
    for (const output of Object.values(data.outputs)) output.bytes = 3
    await writeFile(join(dir, 'metafile.json'), JSON.stringify(data))
    expect((await cli(['analyze-build', dir, '--complete-metadata'])).code).toBe(0)
    const r = await cli([
      'verify-artifact',
      dir,
      '--format',
      format,
      '--lang',
      lang,
      '--require-excluded',
      confirmed,
    ])
    expect(r.code, r.err).toBe(0)
    expect(r.out).toContain(confirmed)
    expect(r.out).toContain(word)
    expect(r.out).toContain('EXCLUDED')
  })

  it('rejects invalid and contradictory requirements as usage errors', async () => {
    const dir = await fixture()
    await cli(['analyze-build', dir])
    for (const flags of [
      ['--require-confirmed', 'ms'],
      ['--require-confirmed', scoped, '--require-excluded', scoped.replace('%40', '@')],
    ]) {
      const r = await cli(['verify-artifact', dir, ...flags])
      expect(r.code).toBe(2)
      expect(r.err).toMatch(/npm package URL|both confirmed and excluded/i)
    }
  })
})
