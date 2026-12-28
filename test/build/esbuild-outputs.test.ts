import { describe, expect, it } from 'vitest'
import { analyzeBuild, parseBuildAnalysis, verifyArtifact } from '../../src/index.js'
import { buildInput, lookup, moduleId } from './support.js'

const style = moduleId.replace('index.js', 'style.css')
const css = 'dist/app.css'
const js = 'dist/app.js'
const files = [
  { path: 'app.js', content: 'x()' },
  { path: 'app.css', content: 'p{color:red}' },
]
const zero = { bytesInOutput: 0 }
const row = { inputs: { [style]: zero }, cssBundle: css, entryPoint: 'main.js' }
const inputs = { 'main.js': { imports: [{ path: style }] }, [style]: {} }
const gate = { requireExcluded: ['pkg:npm/ms@2.1.3'] }

async function examine(data: unknown, artifacts = files) {
  const analysis = analyzeBuild(
    await buildInput({
      artifacts,
      metadata: [{ path: 'metafile.json', data }],
      completeMetadata: true,
    }),
  )
  expect(parseBuildAnalysis(JSON.stringify(analysis))).toEqual(analysis)
  return {
    analysis,
    component: lookup(analysis),
    requirement: verifyArtifact(analysis, artifacts, gate).requirements?.[0],
  }
}

describe('esbuild cross-file evidence', () => {
  it.each([
    { contribution: {}, state: 'UNKNOWN', met: false },
    { contribution: { [style]: zero }, state: 'EXCLUDED', met: true },
    { contribution: { [style]: { bytesInOutput: 8 } }, state: 'BUILD_INCLUDED', met: false },
  ])('does not apply the JavaScript zero to CSS ($state)', async ({ contribution, state, met }) => {
    const { analysis, component, requirement } = await examine({
      inputs,
      outputs: { [js]: row, [css]: { inputs: contribution } },
    })
    expect(analysis.completeMetadata).toBe(true)
    expect(component.state).toBe(state)
    expect(requirement?.status).toBe(met ? 'met' : 'unresolved')
    if (state === 'UNKNOWN') expect(component.uncertainties.join(' ')).toContain('stylesheet')
  })

  it('does not infer an exclusion from a JS zero even if the CSS edge has been stripped', async () => {
    const result = await examine(
      { inputs, outputs: { [js]: { inputs: row.inputs } } },
      files.slice(0, 1),
    )
    expect(result.component.state).toBe('UNKNOWN')
    expect(result.requirement?.status).toBe('unresolved')
    const fake = structuredClone(result.analysis)
    const release = lookup(fake)
    release.state = 'EXCLUDED'
    release.stages.push('EXCLUDED')
    release.delivery = 'excluded'
    expect(() => parseBuildAnalysis(JSON.stringify(fake))).toThrow()
  })

  it('does not use a zero in a different stylesheet for the linked CSS output', async () => {
    const { analysis, component, requirement } = await examine(
      {
        inputs,
        outputs: {
          [js]: row,
          [css]: { inputs: {} },
          'dist/other.css': { inputs: { [style]: zero } },
        },
      },
      [...files, { path: 'other.css', content: '.x{}' }],
    )
    expect(analysis.completeMetadata).toBe(true)
    expect(component.state).toBe('UNKNOWN')
    expect(requirement?.status).toBe('unresolved')
    expect(component.evidence).toContainEqual(
      expect.objectContaining({ signal: 'input', artifact: 'app.css', module: style }),
    )
  })

  it('rejects a CSS bundle reference to an existing script', async () => {
    const { analysis, component } = await examine(
      {
        inputs,
        outputs: {
          [js]: { ...row, cssBundle: 'dist/other.mjs' },
          [css]: { inputs: { [style]: zero } },
          'dist/other.mjs': { inputs: {} },
        },
      },
      [...files, { path: 'other.mjs', content: 'export{}' }],
    )
    expect(analysis.completeMetadata).toBe(false)
    expect(component.state).toBe('UNKNOWN')
  })

  it.each([
    { cssBundle: 'dist/missing.css' },
    { cssBundle: js },
    { cssBundle: 42 },
    { cssBundle: '' },
    { entryPoint: false },
    { entryPoint: 'absent.js' },
    { entryPoint: '' },
  ])('keeps the inventory open for %j', async (fields) => {
    const { analysis, component } = await examine({
      inputs,
      outputs: { [js]: { ...row, ...fields }, [css]: { inputs: { [style]: zero } } },
    })
    expect(analysis.completeMetadata).toBe(false)
    expect(analysis.issues.map((i) => i.code)).toContain('open-inventory')
    expect(component.state).toBe('UNKNOWN')
  })

  it.each([
    {},
    { 'main.js': {} },
    { ...inputs, 'main.js': { imports: 'oops' } },
    { ...inputs, 'main.js': { imports: [{ path: 'missing.js' }] } },
    { ...inputs, 'main.js': { imports: [{ path: style, external: 'true' }] } },
    { ...inputs, 'main.js': { imports: [null] } },
  ])('does not accept an incomplete input inventory %j', async (table) => {
    const { analysis, component } = await examine({
      inputs: table,
      outputs: { [js]: row, [css]: { inputs: { [style]: zero } } },
    })
    expect(analysis.completeMetadata).toBe(false)
    expect(component.state).toBe('UNKNOWN')
  })

  it('keeps a bound contribution visible while reporting a missing input', async () => {
    const { analysis, component } = await examine(
      { inputs: {}, outputs: { [js]: { inputs: { [moduleId]: { bytesInOutput: 1 } } } } },
      files.slice(0, 1),
    )
    expect(component.state).toBe('BUILD_INCLUDED')
    expect(analysis.issues.map((i) => i.code)).toContain('missing-input')
    expect(analysis.completeMetadata).toBe(false)
  })

  it('does not turn a parsed external import into a delivered edge', async () => {
    const externalInputs = {
      ...inputs,
      'main.js': { imports: [{ path: 'debug', external: true }, { path: style }] },
    }
    const { analysis } = await examine({
      inputs: externalInputs,
      outputs: { [js]: row, [css]: { inputs: { [style]: zero } } },
    })
    expect(analysis.completeMetadata).toBe(true)
    expect(lookup(analysis, 'node_modules/debug').state).toBe('RESOLVED')
  })
})
