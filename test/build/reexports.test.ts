import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { analyzeBuild } from '../../src/core/build/analyze.js'
import { compareBuilds } from '../../src/core/build/compare.js'
import { parseBuildAnalysis } from '../../src/core/build/document.js'
import { artifactCoverage } from '../../src/core/build/verify.js'
import { buildInput, code, lookup, metafile, moduleId, sourceMap } from './support.js'

const forward = 'export {default as display} from "@example/presenter";'

async function sample(content: unknown, other?: string, bytes = 8) {
  const map = sourceMap({
    sources: [`../${moduleId}`, ...(other ? [`../${moduleId.replace('index', 'extra')}`] : [])],
    mappings: other ? 'AAAA,CCAA' : 'AAAA',
    sourcesContent: other ? [content, other] : [content],
  })
  return buildInput({
    artifacts: [
      { path: 'app.js', content: code },
      { path: 'app.js.map', content: JSON.stringify(map) },
    ],
    metadata: [{ path: 'meta.json', data: metafile(bytes) }],
    reviewReexports: true,
  })
}

describe('optional review of source-mapped ESM forwarding modules', () => {
  it('keeps installation corroboration separate from an assertion of delivery', async () => {
    const input = await sample(forward)
    const map = sourceMap({
      sources: ['../virtual/node_modules/ms/index.js'],
      mappings: 'AAAA',
      sourcesContent: [forward],
    })
    const result = analyzeBuild({
      ...input,
      artifacts: [
        { path: 'app.js', content: code },
        { path: 'app.js.map', content: JSON.stringify(map) },
      ],
    })
    expect(lookup(result).evidence).toContainEqual(
      expect.objectContaining({
        signal: 'facade',
        reliability: 'weak',
        sourceModule: 'virtual/node_modules/ms/index.js',
        module: moduleId,
      }),
    )
    expect(result.summary.confirmed).toBe(0)
    expect(parseBuildAnalysis(JSON.stringify(result))).toEqual(result)
  })

  it('keeps the option visible in scope comparisons even when sources are unavailable', async () => {
    const a = await sample(null)
    const diff = compareBuilds(analyzeBuild({ ...a, reviewReexports: false }), analyzeBuild(a))
    expect(diff.kinds).toEqual(['scope'])
    expect(diff.settings.after.reviewReexports).toBe(true)
  })

  it('limits scanning even on long malformed comments and unbounded source content', async () => {
    for (const content of [
      `/*${'*'.repeat(65000)}${forward}`,
      `//${'a'.repeat(65536)}\n${forward}`,
    ]) {
      expect(lookup(analyzeBuild(await sample(content))).delivery).toBe('confirmed')
    }
  })

  it('distinguishes a mapped re-export from an independent shipped implementation', async () => {
    const input = await sample(forward)
    const normal = analyzeBuild({ ...input, reviewReexports: false })
    const reviewed = analyzeBuild(input)
    expect(lookup(normal).delivery).toBe('confirmed')
    const row = lookup(reviewed)
    expect(row).toMatchObject({ state: 'BUILD_INCLUDED', delivery: 'unknown' })
    expect(row.uncertainties.join(' ')).toContain('re-export')
    expect(row.evidence).toContainEqual(
      expect.objectContaining({
        signal: 'facade',
        provider: 'sourcemap',
        module: moduleId,
        positions: 1,
        artifact: 'app.js',
        sourceSha256: createHash('sha256').update(forward).digest('hex'),
      }),
    )
    expect(JSON.stringify(reviewed)).not.toContain('@example/presenter')
    expect(artifactCoverage(reviewed).buildOnly).toBe(1)
    expect(compareBuilds(normal, reviewed).kinds).toEqual(
      expect.arrayContaining(['scope', 'state', 'evidence']),
    )
    expect(parseBuildAnalysis(JSON.stringify(reviewed))).toEqual(reviewed)
    expect(() =>
      parseBuildAnalysis(JSON.stringify({ ...reviewed, reviewReexports: undefined })),
    ).toThrow()
    expect(() =>
      parseBuildAnalysis(JSON.stringify({ ...reviewed, reviewReexports: 'true' })),
    ).toThrow()
  })

  it('keeps contradictory zero bytes visible even with closed metadata', async () => {
    const reviewed = analyzeBuild({
      ...(await sample(forward, undefined, 0)),
      completeMetadata: true,
    })
    expect(lookup(reviewed)).toMatchObject({ state: 'UNKNOWN', delivery: 'unknown' })
    expect(lookup(reviewed).conflicts).toHaveLength(1)
    expect(reviewed.completeMetadata).toBe(false)
    expect(parseBuildAnalysis(JSON.stringify(reviewed))).toEqual(reviewed)
  })

  it('retains the independent contribution of a second module of the same installation', async () => {
    const reviewed = analyzeBuild(await sample(forward, 'export const component = 42;'))
    expect(lookup(reviewed).delivery).toBe('confirmed')
    expect(lookup(reviewed).evidence.filter((e) => e.signal === 'mapped')).toHaveLength(1)
  })

  it.each([
    'export * from "./impl.js"',
    'export * as api from "pkg"',
    'import value from "pkg"; export {value};',
    'import item from "catalog-source"; export {item as value};',
    'import {title as name,default as data} from "./source"\nexport {data, name as heading}',
    'import * as ns from "src"; export { ns as default };',
    'import base, {a as b,c,} from "lib";export{b,base,c};',
    'import base, * as lib from "src"; export {lib}; export {base as default};',
    'export {one, two}; import {a as one} from "a"; import two from "b";',
    'import /* A */ value from "a"; export * from "b";export{value as a, value as b};',
    'export{default, a, b as $y,}from "x"; export * from "z";',
    '\uFEFF/* header */ export /* x */ {a} from "./source" // marker\nexport * from "./extra";',
  ])('retains mapped positions without confirming a pure forwarding module %j', async (source) => {
    const row = lookup(analyzeBuild({ ...(await sample(source)), method: 'sourcemap' }))
    expect(row).toMatchObject({ state: 'UNKNOWN', delivery: 'unknown' })
    expect(row.evidence.find((e) => e.provider === 'sourcemap')).toMatchObject({
      signal: 'facade',
      positions: 1,
    })
  })

  it.each([
    undefined,
    null,
    '',
    '// export * from "x"',
    'export {local}',
    'export const a=1;',
    'import "side-effect"; export * from "pkg";',
    'import {value, unused} from "pkg"; export {value};',
    'import { value } from "pkg"; export {other};',
    'import { value } from "pkg"; export {value, unknown};',
    'import foo from "a"; import foo from "b"; export {foo};',
    'import value from "pkg"; export default value;',
    'import value from "pkg"; const extra = value; export {extra};',
    'import value from "pkg"; logger(value); export { value as a };',
    'import value from "pkg"; export {value as v}; export const extra = 1;',
    'import {default} from "pkg"; export {default};',
    'import value from "pkg"; export {value} from "another";',
    'import static from "pkg"; export {static};',
    'import {} from "pkg"; export * from "another";',
    'import {bad as } from "pkg"; export {bad};',
    'import x from "pkg" export {x}',
    'import * as n from "pkg"; export { n as result, n as result };',
    'import type {Data} from "pkg"; export {Data};',
    'import d from "pkg" with { type: "json" }; export {d};',
    'export * from "pkg"; sideEffect()',
    'export * from "pkg";\nexport {value} from "other";\nexport default 5',
    'export {a} from "pkg"; /* unfinished',
    'export {a} from "pkg";\n//x\nrun()',
    'export {a} from "pkg";\n"export * from x";',
    'export * from "pkg" with {type:"json"}',
    'export {a as} from "pkg"',
    'export * from "pkg";\u0000',
  ])(
    'preserves ordinary mapping semantics for missing, mixed or unsupported input %j',
    async (value) => {
      const row = lookup(analyzeBuild(await sample(value)))
      expect(row.delivery).toBe('confirmed')
      expect(row.evidence.find((e) => e.provider === 'sourcemap')?.signal).toBe('mapped')
    },
  )
})
