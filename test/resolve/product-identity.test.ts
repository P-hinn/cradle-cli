import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  analyzeBuild,
  buildBom,
  buildSpdx,
  parseBuildAnalysis,
  readSbom,
  resolveNpm,
  sbomQuality,
} from '../../src/index.js'
import { cli, scratch } from '../support/cli.js'
import { validateBom, validateSpdx } from '../support/schema.js'

async function project(product: object, leaf: object = {}) {
  const projectDir = await scratch()
  const root = { ...product, dependencies: { lib: '2' } }
  await writeFile(join(projectDir, 'package.json'), JSON.stringify(root))
  await writeFile(
    join(projectDir, 'package-lock.json'),
    JSON.stringify({
      lockfileVersion: 3,
      packages: { '': root, 'node_modules/lib': { name: 'lib', version: '2.0.0', ...leaf } },
    }),
  )
  return projectDir
}

describe('project labels and npm identities', () => {
  it.each([
    { name: 'example app', version: '1.0.0' },
    { name: 'client/mobile', version: '2026 release' },
    { name: 'internal', version: 'Beta build 1' },
    { name: 'Leitstelle 🧭', version: '', private: true },
  ])('round-trips $name with a plain product identifier', async (product) => {
    const projectDir = await project(product)
    const graph = await resolveNpm({ projectDir, includeDev: false })
    expect(graph.root.purl).toBeUndefined()
    expect(graph.root.bomRef).toMatch(/^root:/)
    expect(graph.edges.get(graph.root.bomRef)).toEqual(['pkg:npm/lib@2.0.0'])
    const input = {
      graph,
      directory: 'dist',
      lockfile: 'package-lock.json',
      artifacts: [{ path: 'app.js', content: 'app()' }],
    }
    const analysis = parseBuildAnalysis(JSON.stringify(analyzeBuild(input)))
    const options = {
      timestamp: '2026-12-27T00:00:00Z',
      serialNumber: 'urn:uuid:11111111-2222-4333-8444-555555555555',
      build: { analysis },
    }
    const cdx = buildBom(graph, { ...options, specVersion: '1.6' })
    const spdx = buildSpdx(graph, options)
    expect(validateBom(cdx, '1.6').errors).toEqual([])
    expect(validateSpdx(spdx).errors).toEqual([])
    for (const doc of [cdx, spdx]) {
      const raw = JSON.stringify(doc)
      const imported = readSbom(raw, { projectDir, path: 'sbom.json' })
      expect(imported.root).toMatchObject({ name: product.name, version: product.version })
      expect(imported.root.purl).toBeUndefined()
      expect(imported.components).toMatchObject([{ name: 'lib', direct: true }])
      expect(sbomQuality(raw, analysis).comparison).toMatchObject({
        projectMatches: true,
        inventoryMatches: true,
      })
    }
  })

  it('can review both SBOMs produced by scan for a descriptive product name', async () => {
    const projectDir = await project({ name: 'example app', version: '1.0.0' })
    const result = await cli(['scan', projectDir, '--offline', '--sbom-format', 'both'])
    expect(result.code, result.err).toBe(0)
    for (const format of ['cdx', 'spdx']) {
      const path = join(projectDir, '.cradle', `sbom.${format}.json`)
      const review = await cli(['sbom-quality', path, '--format', 'json'])
      expect(review.code, review.err).toBe(0)
      expect(JSON.parse(review.out).project).toEqual({ name: 'example app', version: '1.0.0' })
    }
  })

  it.each([
    { name: 'lib name' },
    { name: '@org/too/many' },
    { name: '@org' },
    { name: 'lib\\path' },
    { name: 'a\ud800b' },
    { version: 'beta build' },
    { version: '2\u0000x' },
  ])('stops before writing an unreadable npm dependency $name $version', async (leaf) => {
    const projectDir = await project({ name: 'app' }, leaf)
    const result = await cli(['scan', projectDir, '--offline', '--sbom-format', 'both'])
    expect(result.code).toBe(2)
    expect(result.err).toContain('Invalid npm identity')
    expect(result.calls).toEqual([])
    await expect(readFile(join(projectDir, '.cradle', 'sbom.cdx.json'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })

  it.each([
    {},
    { name: '' },
    { name: ' ' },
    { name: 'bad\nlabel' },
    { name: 'app', version: '\ud800' },
  ])('reports unusable project labels before URL encoding', async (product) => {
    const projectDir = await project(product)
    await expect(resolveNpm({ projectDir, includeDev: false })).rejects.toMatchObject({
      name: 'CradleError',
      message: expect.stringContaining('package.json'),
      hint: expect.any(String),
    })
  })
})
