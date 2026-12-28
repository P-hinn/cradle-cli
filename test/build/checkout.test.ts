import { describe, expect, it } from 'vitest'
import { normalizeId, packageIndex } from '../../src/core/build/identity.js'
import { analyzeBuild, parseBuildAnalysis } from '../../src/index.js'
import { buildInput, code, graph, lookup, moduleId, sourceMap } from './support.js'

const hoisted = 'node_modules/ms/index.js'
it('preserves all competing installations across repeated version and alias lookups', async () => {
  const g = await graph()
  const base = g.components.find((c) => c.name === 'ms')
  if (!base) throw new Error('Missing fixture')
  const releases = Array.from({ length: 512 }, (_, i) => ({
    ...base,
    location: `virtual/${i}`,
    version: `1.0.${i}`,
    bomRef: `ref-${i}`,
  }))
  const duplicate = { ...base, location: 'virtual/extra', version: '1.0.42', bomRef: 'extra' }
  const components = [...releases, duplicate]
  const index = packageIndex({ ...g, components })
  const byVersion = (v: string) =>
    index.matchNormalized(`node_modules/.pnpm/ms@${v}/node_modules/ms/a.js`)
  for (const order of [releases, releases.toReversed()])
    for (const c of order) {
      const result = byVersion(c.version)
      if (c.version === '1.0.42') {
        expect(result?.reason).toBe('ambiguous-installation')
        expect(result?.candidates).toEqual([c, duplicate])
      } else expect(result?.candidates[0]).toBe(c)
    }
  expect(byVersion('1.0.999')).toMatchObject({ reason: 'version-mismatch', candidates: components })
  index.registerAlias('alias', 'ms')
  expect(index.match('alias', true)?.candidates).toEqual(components)
})

function files(source: string) {
  return [
    { path: 'app.js', content: code },
    { path: 'app.js.map', content: JSON.stringify(sourceMap({ sources: [source] })) },
  ]
}

describe('paths from another checkout', () => {
  it.each([
    '/ci/other/',
    'file:///ci/other/',
    'D:/workspace/project/',
    '/node_modules-parent/',
    '/@fs//ci/other/',
  ])('does not assume a hoisted version for %s', async (prefix) => {
    const input = await buildInput({ artifacts: files(prefix + hoisted) })
    const single = analyzeBuild({ ...input, method: 'sourcemap' })
    expect(single.summary.confirmed).toBe(0)
    expect(single.issues.map((i) => i.code)).toContain('ambiguous-installation')
    // The exact rendered module for this output supplies the missing context.
    const joined = analyzeBuild(input)
    expect(lookup(joined).state).toBe('ARTIFACT_CONFIRMED')
    expect(lookup(joined, 'node_modules/ms').state).toBe('RESOLVED')
    expect(lookup(joined).evidence.find((e) => e.signal === 'mapped')).toMatchObject({
      sourceModule: `/${hoisted}`,
      module: moduleId,
      reliability: 'moderate',
    })
    expect(parseBuildAnalysis(JSON.stringify(joined))).toEqual(joined)
    expect(JSON.stringify(joined)).not.toContain(prefix + hoisted)
  })

  it('distinguishes known physical and logical roots, including paths crossing the same link', () => {
    const root = { logical: '/logical/app', physical: '/store/link/app' }
    for (const prefix of [
      '/logical/app/',
      '/store/link/app/',
      '../../store/link/app/',
      '../../../logical/app/',
    ]) {
      expect(normalizeId(prefix + hoisted, root)).toBe(hoisted)
    }
    expect(normalizeId(`../../../other/${hoisted}`, root)).toBe(`../../../other/${hoisted}`)
  })

  it('keeps an absolute path under the supplied project as an exact match', async () => {
    const g = await graph()
    const result = analyzeBuild(
      await buildInput({ graph: g, metadata: [], artifacts: files(`${g.projectDir}/${hoisted}`) }),
    )
    expect(lookup(result, 'node_modules/ms').state).toBe('ARTIFACT_CONFIRMED')
    expect(lookup(result, 'node_modules/ms').evidence.at(-1)?.reliability).toBe('strong')
  })

  it('keeps a unique nested installation but refuses indistinguishable workspace suffixes', async () => {
    const g = await graph()
    const original = g.components.find((c) => c.location === 'node_modules/debug/node_modules/ms')
    if (!original) throw new Error('test fixture is missing the nested installation')
    const foreign = `C:/checkout/${moduleId}`
    const single = packageIndex(g).match(foreign)
    expect(single?.candidates).toEqual([original])
    const alternate = {
      ...original,
      location: `packages/ui/${original.location}`,
      bomRef: 'another',
      version: '8.9.0',
    }
    g.components.push(alternate)
    const ambiguous = packageIndex(g).match(foreign)
    expect(ambiguous?.reason).toBe('ambiguous-installation')
    expect(ambiguous?.candidates).toEqual([original, alternate])
    expect(packageIndex(g).match(moduleId)?.candidates).toEqual([original])
    expect(packageIndex(g).match(`packages/ui/${moduleId}`)?.candidates).toEqual([alternate])
  })

  it('compares contradictory absolute and relative module records after identifying the installation', async () => {
    const relative = 'node_modules/debug/index.js'
    const foreign = `\0/private/build/${relative}?commonjs-es-import`
    const input = await buildInput({
      artifacts: [{ path: 'app.js', content: '123456789' }],
      metadata: [
        {
          path: 'rollup.json',
          data: {
            output: [
              {
                type: 'chunk',
                fileName: 'app.js',
                modules: {
                  [relative]: { renderedLength: 4 },
                  [foreign]: { renderedLength: 3 },
                },
              },
            ],
          },
        },
        {
          path: 'meta.json',
          data: {
            inputs: { [relative]: {} },
            outputs: { 'dist/app.js': { inputs: { [relative]: { bytesInOutput: 0 } } } },
          },
        },
      ],
    })
    const result = analyzeBuild(input)
    const row = lookup(result, 'node_modules/debug')
    expect(row.state).toBe('UNKNOWN')
    expect(row.evidence.filter((e) => e.signal === 'rendered').map((e) => e.disputed)).toEqual([
      true,
      true,
    ])
    expect(parseBuildAnalysis(JSON.stringify(result))).toEqual(result)
  })

  it('reports the lower reliability of a unique installation suffix', async () => {
    const result = analyzeBuild(
      await buildInput({ metadata: [], artifacts: files(`/build/${moduleId}`) }),
    )
    const row = lookup(result)
    expect(row.state).toBe('ARTIFACT_CONFIRMED')
    expect(row.evidence.find((e) => e.signal === 'mapped')?.reliability).toBe('moderate')
    expect(row.uncertainties.join(' ')).toContain('path suffix')
  })

  it('distinguishes alias conflicts in matching nested suffixes', async () => {
    const g = await graph()
    const original = g.components.find((c) => c.location === 'node_modules/debug/node_modules/ms')
    if (!original) throw new Error('test fixture is missing the nested installation')
    g.components.push({
      ...original,
      location: `packages/ui/${original.location}`,
      bomRef: 'another',
      name: 'other',
    })
    const ambiguous = packageIndex(g).match(`/other/${moduleId}`)
    expect(ambiguous?.reason).toBe('ambiguous-alias')
  })

  it('keeps virtual-store version evidence when the checkout has moved', async () => {
    const index = packageIndex(await graph())
    const match = index.match('/build/node_modules/.pnpm/ms@2.0.0_peer/node_modules/ms/index.js')
    expect(match?.candidates.map((c) => c.version)).toEqual(['2.0.0'])
  })
})
