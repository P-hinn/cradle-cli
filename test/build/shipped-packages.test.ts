import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  analyzeBuild,
  artifactCoverage,
  parseBuildAnalysis,
  verifyArtifact,
} from '../../src/index.js'
import { cli } from '../support/cli.js'
import { buildInput, fixture, lookup } from './support.js'

const nested = 'node_modules/debug/node_modules/ms'
const wasm = Buffer.from('0061736d010000000105016000017f030201000a06010400412a0b', 'hex')
const installed = (
  name: string,
  version: string,
  root: string,
  key: string,
  content: string | Buffer,
) => [
  { path: `${root}/package.json`, content: JSON.stringify({ name, version }) },
  { path: `${root}/${key}`, content },
]
const files = [
  ...installed('ms', '2.0.0', 'node_modules/ms', 'index.js', 'const ms = 1;'),
  ...installed('debug', '4.3.7', 'node_modules/debug', 'lib/index.mjs', 'export default 2;'),
  ...installed('ms', '2.1.3', nested, 'core.wasm', wasm),
]
const below = (prefix: string) =>
  files
    .filter((f) => f.path.startsWith(prefix))
    .map(({ path, content }) => ({ path: path.slice(prefix.length), content }))
const cases = [
  { prefix: '', hits: 3 },
  { prefix: 'node_modules/', hits: 3 },
  { prefix: 'node_modules/debug/', hits: 2 },
  { prefix: 'node_modules/debug/node_modules/', hits: 1 },
  { prefix: `${nested}/`, hits: 1 },
]

describe('selecting all or part of a distributed installation tree', () => {
  it.each(cases)(
    'keeps the installation chain when selecting "$prefix" and only its contents',
    async ({ prefix, hits }) => {
      const artifacts = below(prefix)
      const input = await buildInput({ directory: `stage/${prefix}`, artifacts, metadata: [] })
      const a = analyzeBuild(input)
      expect(a.summary.confirmed).toBe(hits)
      expect(a.issues).toEqual([])
      expect(parseBuildAnalysis(JSON.stringify(a))).toEqual(a)
      const c = lookup(a)
      expect(c.state).toBe('ARTIFACT_CONFIRMED')
      const path = `${nested}/core.wasm`.slice(prefix.length)
      const origin = `${nested}/package.json`.slice(prefix.length)
      expect(c.evidence).toContainEqual(
        expect.objectContaining({ origin, signal: 'copied', provider: 'artifact', artifact: path }),
      )
      expect(artifactCoverage(a).outputs.find((o) => o.path === path)?.confirmed).toEqual([c.ref])
      expect(verifyArtifact(a, artifacts, { requireConfirmed: ['pkg:npm/ms@2.1.3'] }).status).toBe(
        'match',
      )
      expect(lookup(a, 'node_modules/ms').state === 'ARTIFACT_CONFIRMED').toBe(hits === 3)
    },
  )
  it.each([
    'node_modules',
    'deploy/node_modules',
    'node_modules/@vendor',
    'deploy/node_modules/@vendor/core',
  ])(
    'recognizes a scoped installation without a matching lockfile row in %s',
    async (directory) => {
      const location = 'node_modules/@vendor/core'
      const artifacts = installed(
        '@vendor/core',
        '9.0.0',
        location,
        'lib/theme.css',
        'main {display: grid}',
      ).map((f) => ({ ...f, path: f.path.slice(directory.replace('deploy/', '').length + 1) }))
      const a = analyzeBuild(await buildInput({ directory, artifacts, metadata: [] }))
      const root = directory.startsWith('deploy/') ? `deploy/${location}` : location
      expect(a.summary.confirmed).toBe(1)
      expect(lookup(a, root).name).toBe('@vendor/core')
      expect(parseBuildAnalysis(JSON.stringify(a))).toEqual(a)
    },
  )
  it('prefers the recorded workspace location over a same-name root install', async () => {
    const input = await buildInput({
      directory: 'packages/web/node_modules',
      artifacts: installed('ms', '2.1.3', 'ms', 'index.js', 'export{}'),
      metadata: [],
    })
    const web = 'packages/web/node_modules/ms'
    const member = input.graph.components.find((c) => c.location === nested)
    if (!member) throw Error('Missing fixture')
    member.location = web
    const a = analyzeBuild(input)
    expect(lookup(a, web).state).toBe('ARTIFACT_CONFIRMED')
    expect(lookup(a, 'node_modules/ms').state).not.toBe('ARTIFACT_CONFIRMED')
    expect(parseBuildAnalysis(JSON.stringify(a))).toEqual(a)
  })
  it.each([
    'stage/node_modules/ms/lib',
    'node_modules/@scope/name/lib',
    'stage/mynode_modules/ms',
    'stage/node_modules-extra/ms',
    'stage/ms',
  ])('never takes ownership from an unrelated manifest in %s', async (directory) => {
    const artifacts = [
      { path: 'package.json', content: JSON.stringify({ name: 'ms', version: '2.0.0' }) },
      { path: 'index.js', content: 'export{}' },
    ]
    const a = analyzeBuild(await buildInput({ directory, artifacts, metadata: [] }))
    expect(a.summary.confirmed).toBe(0)
    expect(parseBuildAnalysis(JSON.stringify(a))).toEqual(a)
  })
  it('keeps parent and child package evidence separate on the CLI', async () => {
    const dir = await fixture()
    for (const f of files) {
      const file = join(dir, 'stage', f.path)
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, f.content)
    }
    for (const { prefix, hits } of cases) {
      const tree = `stage/${prefix}`
      const result = await cli([
        'analyze-build',
        dir,
        '--artifact',
        tree,
        '--format',
        'json',
        '--sbom-format',
        'both',
      ])
      expect(result.code, result.err).toBe(0)
      const a = parseBuildAnalysis(result.out)
      expect(a.summary.confirmed).toBe(hits)
      expect(a.artifacts.length).toBe(hits * 2)
      for (const f of ['cdx', 'spdx']) {
        const verify = await cli([
          'verify-artifact',
          dir,
          '--artifact',
          tree,
          '--sbom',
          `.cradle/build/artifact.${f}.json`,
          '--require-binding',
          '--require-confirmed',
          'pkg:npm/ms@2.1.3',
        ])
        expect(verify.code, verify.err).toBe(0)
      }
    }
  })
})
