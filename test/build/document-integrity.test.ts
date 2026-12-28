import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { analyzeBuild, type BuildAnalysis, parseBuildAnalysis } from '../../src/index.js'
import { cli } from '../support/cli.js'
import { buildInput, fixture, lookup, metafile } from './support.js'

async function zero() {
  const snapshot = analyzeBuild(
    await buildInput({
      method: 'metadata',
      completeMetadata: true,
      metadata: [{ path: 'meta.json', data: metafile(0) }],
    }),
  )
  expect(lookup(snapshot).state).toBe('EXCLUDED')
  expect(parseBuildAnalysis(JSON.stringify(snapshot))).toEqual(snapshot)
  return snapshot
}
function reject(snapshot: BuildAnalysis) {
  expect(() => parseBuildAnalysis(JSON.stringify(snapshot))).toThrow(/invalid or inconsistent/i)
}

describe('evidence integrity in saved analyses', () => {
  it('rejects closure without one eligible export, a matching method and a payload', async () => {
    const a = await zero()
    const base = a.inputs.filter((i) => i.provider === 'lockfile')
    reject({ ...a, method: 'sourcemap' })
    reject({ ...a, method: 'lockfile' })
    reject({ ...a, inputs: base })
    reject({ ...a, inputs: [...base, { path: 'meta.json', provider: 'vite' }] })
    reject({ ...a, inputs: [...a.inputs, { path: 'second.json', provider: 'rollup' }] })
    const empty = analyzeBuild(
      await buildInput({
        method: 'metadata',
        completeMetadata: true,
        metadata: [
          { path: 'file.json', data: { inputs: {}, outputs: { 'dist/app.js': { inputs: {} } } } },
        ],
      }),
    )
    expect(empty.completeMetadata).toBe(true)
    reject({ ...empty, artifacts: [] })
  })

  it('keeps negative evidence tied to a valid bundler, contribution and payload', async () => {
    for (const patch of [
      { provider: 'lockfile' },
      { provider: 'vite' },
      { provider: 'manifest' },
      { provider: 'webpack' },
      { provider: 'constructor' },
      { artifact: undefined },
      { artifact: 'app.js.map' },
      { bytes: 10 },
      { origin: '' },
      { module: undefined },
      { module: '' },
    ]) {
      const a = await zero()
      const e = lookup(a).evidence.find((e) => e.signal === 'zero')
      if (!e) throw new Error('No zero evidence')
      Object.assign(e, patch)
      reject(a)
    }
  })

  it('does not accept fabricated source, metadata or resolution channels', async () => {
    const a = analyzeBuild(await buildInput())
    reject({ ...a, method: 'metadata' })
    reject({ ...a, method: 'sourcemap' })
    reject({ ...a, inputs: a.inputs.filter((i) => i.provider !== 'esbuild') })
    for (const [signal, provider] of [
      ['rendered', 'manifest'],
      ['rendered', 'vite'],
      ['resolved', 'artifact'],
      ['resolved', 'installation'],
      ['input', 'manifest'],
    ]) {
      const copy = structuredClone(a)
      const e = lookup(copy).evidence.find((e) => e.signal === signal)
      if (!e) throw new Error('Missing evidence')
      Object.assign(e, { provider })
      reject(copy)
    }
    const detached = structuredClone(a)
    const row = lookup(detached)
    row.location = 'node_modules/different'
    reject(detached)
  })

  it('requires a real package manifest next to an attributed copy', async () => {
    const prefix = 'node_modules/ms'
    const a = analyzeBuild(
      await buildInput({
        metadata: [],
        artifacts: [
          { path: `${prefix}/package.json`, content: '{"name":"ms","version":"2.0.0"}' },
          { path: `${prefix}/lib/utils.js`, content: '1' },
          { path: 'elsewhere/package.json', content: '{}' },
        ],
      }),
    )
    expect(parseBuildAnalysis(JSON.stringify(a))).toEqual(a)
    const copy = lookup(a, prefix).evidence.find((e) => e.signal === 'copied')
    if (!copy) throw new Error('Missing copy')
    for (const origin of [
      'elsewhere/package.json',
      'node_modules/ms/lib/utils.js',
      'missing.json',
    ]) {
      copy.origin = origin
      reject(a)
    }
  })

  it('rejects inconsistent issue and input records and damaged long-form JSON', async () => {
    const a = await zero()
    expect(() => parseBuildAnalysis('{')).toThrow(/invalid or inconsistent/i)
    reject({ ...a, issues: [{ code: 'forced', origin: 'dir', detail: 'cannot close' }] })
    const damaged = JSON.stringify({
      ...a,
      completeMetadata: false,
      issues: [{ origin: null, code: 5 }],
    })
    expect(() => parseBuildAnalysis(damaged)).toThrow(/invalid or inconsistent/i)
    reject({ ...a, inputs: [...a.inputs, { provider: 'manifest', path: '../private' }] })
    const copy = structuredClone(a)
    lookup(copy).delivery = 'confirmed'
    reject(copy)
  })

  it('rejects an impossible exclusion before evaluating CLI requirements', async () => {
    const dir = await fixture()
    const snapshot = await zero()
    snapshot.inputs = snapshot.inputs.filter((i) => i.provider !== 'esbuild')
    await writeFile(join(dir, 'decisions.json'), JSON.stringify(snapshot))
    const result = await cli([
      'verify-artifact',
      dir,
      '--analysis',
      'decisions.json',
      '--require-excluded',
      'pkg:npm/ms@2.1.3',
    ])
    expect(result.code).toBe(2)
    expect(result.err).toMatch(/invalid or inconsistent/i)
  })
})
