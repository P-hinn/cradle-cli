import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { analyzeBuild, buildBom, buildSpdx, qualityFailures, sbomQuality } from '../../src/index.js'
import { cli, scratch } from '../support/cli.js'
import { buildInput, metafile } from './support.js'

const options = {
  timestamp: '2026-11-01T00:00:00Z',
  serialNumber: 'urn:uuid:11111111-2222-4333-8444-555555555555',
  specVersion: '1.6' as const,
}
async function inventory() {
  const input = await buildInput()
  const analysis = analyzeBuild(input)
  const settings = { ...options, build: { analysis } }
  const doc = buildBom(input.graph, settings)
  const spdx = buildSpdx(input.graph, settings)
  const inspect = (data: unknown) => sbomQuality(JSON.stringify(data), analysis)
  return { doc, spdx, inspect }
}

describe('bound SBOM field checks', () => {
  it.each(['cdx', 'spdx'])(
    'validates the artifact list in %s before comparing coverage',
    async (format) => {
      const { doc, spdx, inspect } = await inventory()
      const field = 'cradle:build:inventory'
      const property = doc.metadata.properties?.find((p) => p.name === field)
      const product = spdx.packages[0]
      assert.ok(property && product?.comment)
      const header = JSON.parse(property.value)
      const apply = (value: string) => {
        property.value = value
        product.comment = `${field}=${value}`
        return inspect(format === 'cdx' ? doc : spdx)
      }
      const first = header.artifacts[0]
      expect(apply(JSON.stringify(header)).comparison).toMatchObject({
        binding: 'match',
        inventoryMatches: true,
      })
      for (const artifacts of [
        [null],
        [first, first],
        [{ ...first, path: '' }],
        [{ ...first, sha256: 'z'.repeat(64) }],
      ]) {
        const result = apply(JSON.stringify({ ...header, artifacts }))
        expect(result.comparison?.binding).toBe('invalid')
        expect(qualityFailures(result)).toContain('build-binding')
      }
      expect(apply('invalid json').comparison?.binding).toBe('invalid')
      expect(apply(JSON.stringify({ ...header, artifacts: [] })).comparison?.binding).toBe(
        'different',
      )
    },
  )

  it('does not count a trace with empty or malformed sources as documentation', async () => {
    const { doc, inspect } = await inventory()
    const item = doc.components.find((c) => !c.evidence)
    const entry = item?.properties?.find((p) => p.name === 'cradle:build:provenance')
    assert.ok(item && entry)
    for (const evidence of [[], [{}], [{ signal: 'resolved', origin: ' ' }], null]) {
      entry.value = JSON.stringify({ evidence })
      const report = inspect(doc)
      expect(report.components.find((c) => c.ref === item['bom-ref'])?.documented).toBe(false)
      expect(qualityFailures(report, { requireBinding: true })).toContain('component-provenance')
    }
  })

  it.each(
    [
      { occurrences: { location: 'unexpected.js' } },
      { occurrences: false },
      { occurrences: null },
      { occurrences: [false] },
      { occurrences: [{ location: 42 }] },
      { occurrences: [{ location: '' }] },
      [],
      'unexpected.js',
      null,
    ].map((evidence) => ({ evidence })),
  )(
    'does not accept an invalid occurrence container as an empty list in %j',
    async ({ evidence }) => {
      const { doc, inspect } = await inventory()
      const item = doc.components.find((c) => !c.evidence)
      assert.ok(item)
      Object.assign(item, { evidence })
      const report = inspect(doc)
      expect(report.comparison).toMatchObject({ binding: 'match', inventoryMatches: false })
      expect(qualityFailures(report, { requireBinding: true })).toContain('component-provenance')
    },
  )

  it('accepts empty occurrence arrays and additional evidence categories on unconfirmed rows', async () => {
    const { doc, inspect } = await inventory()
    const item = doc.components.find((c) => !c.evidence)
    assert.ok(item)
    for (const evidence of [{ occurrences: [] }, { identity: { field: 'purl' } }, {}]) {
      Object.assign(item, { evidence })
      expect(inspect(doc).comparison?.inventoryMatches).toBe(true)
    }
  })
})

it('explains product, release and exclusion differences in human-readable reviews', async () => {
  const dir = await scratch()
  const meta = metafile()
  const missing = 'node_modules/ms/index.js'
  Object.assign(meta.inputs, { [missing]: { bytes: 42 } })
  Object.assign(meta.outputs['dist/app.js']?.inputs ?? {}, { [missing]: { bytesInOutput: 0 } })
  const analysis = analyzeBuild(
    await buildInput({
      completeMetadata: true,
      metadata: [{ path: 'metafile.json', data: meta }],
    }),
  )
  expect(analysis.summary).toMatchObject({ confirmed: 1, excluded: 1 })
  const reference = join(dir, 'analysis.json')
  const file = join(dir, 'supplier.cdx.json')
  await writeFile(reference, JSON.stringify(analysis))
  await writeFile(
    file,
    JSON.stringify({
      bomFormat: 'CycloneDX',
      metadata: { component: { name: 'another-project', version: '1.0.0' } },
      components: [{ purl: 'pkg:npm/ms@2.0.0' }],
    }),
  )
  const args = ['sbom-quality', file, '--analysis', reference, '--strict']
  for (const format of ['text', 'markdown', 'html']) {
    const result = await cli([...args, '--format', format])
    expect(result.code, result.err).toBe(1)
    expect(result.out).toContain('Product name or version differs')
    expect(result.out).toContain('Missing from the SBOM')
    expect(result.out).toContain('Different version listed')
    expect(result.out).toContain('Excluded but listed')
    expect(result.out).toContain('ms@2.1.3')
    expect(result.out).toContain('ms@2.0.0')
  }
})
