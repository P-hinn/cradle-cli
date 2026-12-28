import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  analyzeBuild,
  buildBom,
  buildSpdx,
  diffFailures,
  diffSboms,
  npmPurl,
  readSbom,
  resolveNpm,
  sbomQuality,
} from '../../src/index.js'
import { cli, scratch } from '../support/cli.js'
import { fixture } from '../support/fixtures.js'
import { validateBom, validateSpdx } from '../support/schema.js'

const meta = {
  timestamp: '2026-03-19T13:15:00Z',
  serialNumber: 'urn:uuid:11111111-2222-4333-8444-555555555555',
  specVersion: '1.6' as const,
}
const read = (doc: object) => readSbom(JSON.stringify(doc), { path: 'input.json', projectDir: '.' })
const property = 'cradle:resolution:notes'

describe('preserve resolution gaps across SBOM handoffs', () => {
  it('keeps strict and license gates closed after CLI export and re-import', async () => {
    const project = fixture('npm-edge-cases')
    const dir = await scratch()
    const out = await cli([
      'scan',
      project,
      '--offline',
      '--output-dir',
      dir,
      '--sbom-format',
      'both',
    ])
    expect(out.code).toBe(0)
    const policy = join(dir, 'policy.json')
    await writeFile(policy, '{"unknown":"fail"}')
    const original = await cli(['check', project, '--offline', '--format', 'json'])
    const notes = (raw: string) =>
      (JSON.parse(raw).notes as { kind: string; subject: string }[]).map(({ kind, subject }) => [
        kind,
        subject,
      ])
    expect(notes(original.out)).toContainEqual(['unresolved-dependency', 'missing-from-lockfile'])
    for (const format of ['cdx', 'spdx']) {
      const args = [dir, '--from-sbom', join(dir, `sbom.${format}.json`)]
      const checked = await cli(['check', ...args, '--offline', '--format', 'json'])
      expect(checked).toMatchObject({ code: 0, calls: [] })
      expect(notes(checked.out)).toEqual(notes(original.out))
      const strict = await cli(['check', ...args, '--offline', '--require-complete'])
      expect(strict).toMatchObject({ code: 2, calls: [] })
      expect(strict.err).toContain('Incomplete dependency inventory')
      const license = await cli(['licenses', ...args, '--policy', policy, '--format', 'json'])
      expect(license.code).toBe(1)
      expect(JSON.parse(license.out).entries).toContainEqual(
        expect.objectContaining({
          name: 'missing-from-lockfile',
          decision: 'blocked',
          reasons: ['unresolved'],
        }),
      )
    }
    const compare = await cli([
      'diff',
      join(dir, 'sbom.cdx.json'),
      join(dir, 'sbom.spdx.json'),
      '--fail-on',
      'incomplete',
      '--format',
      'json',
    ])
    expect(compare.code).toBe(1)
    expect(JSON.parse(compare.out).failures).toEqual(['incomplete'])
  })

  it('carries skipped supplier records across CycloneDX → SPDX → CycloneDX without inventing packages', async () => {
    const dir = await scratch()
    let file = join(dir, 'vendor.json')
    await writeFile(
      file,
      JSON.stringify({
        bomFormat: 'CycloneDX',
        metadata: { component: { name: 'demo', version: '1' } },
        components: [
          { name: 'vendor-library', purl: 'pkg:pypi/vendor-library@3.0' },
          { name: 'unknown' },
          { name: 'ms', purl: 'pkg:npm/ms@2.0.0' },
        ],
      }),
    )
    for (const [i, format] of ['spdx', 'cdx', 'spdx'].entries()) {
      const output = join(dir, String(i))
      const run = await cli([
        'scan',
        dir,
        '--offline',
        '--from-sbom',
        file,
        '--sbom-format',
        'both',
        '--output-dir',
        output,
      ])
      expect(run).toMatchObject({ code: 0, calls: [] })
      file = join(output, `sbom.${format}.json`)
      const graph = read(JSON.parse(await readFile(file, 'utf8')))
      expect(graph.notes.map((i) => i.kind)).toEqual([
        'non-npm-component',
        'unidentified-component',
      ])
      expect(graph.components.map((c) => c.name)).toEqual(['ms'])
    }
  })

  it.each(['1.6', '1.7'] as const)(
    'uses schema-valid optional fields in CycloneDX %s and SPDX while preserving build provenance',
    async (specVersion) => {
      const graph = await resolveNpm({ projectDir: fixture('npm-edge-cases'), includeDev: true })
      const analysis = analyzeBuild({
        graph,
        directory: 'dist',
        artifacts: [{ path: 'file.js', content: 'export {}' }],
      })
      for (const confirmedOnly of [false, true]) {
        const opts = {
          ...meta,
          specVersion,
          includeResolutionNotes: true,
          build: { analysis, confirmedOnly },
        }
        const cdx = buildBom(graph, opts)
        const spdx = buildSpdx(graph, opts)
        expect(validateBom(cdx, specVersion).errors).toEqual([])
        expect(validateSpdx(spdx).errors).toEqual([])
        for (const doc of [cdx, spdx]) {
          const reread = read(doc)
          expect(reread.notes.map((n) => n.subject)).toEqual(graph.notes.map((n) => n.subject))
          expect(reread.notes.every((n) => n.reported)).toBe(true)
          const quality = sbomQuality(JSON.stringify(doc), analysis)
          expect(quality.comparison).toMatchObject({ binding: 'match', inventoryMatches: true })
          expect(quality.notes).toHaveLength(graph.notes.length)
        }
      }
    },
  )

  it('keeps the existing library opt-in boundary and avoids copying free text and local paths', async () => {
    const graph = await resolveNpm({ projectDir: fixture('npm-basic'), includeDev: false })
    graph.notes.push({
      kind: 'non-npm-component',
      subject: 'pkg:generic/acme?url=private',
      message: 'read from /private',
      hint: 'request private docs',
      locations: ['private/app'],
    })
    expect(read(buildBom(graph, meta)).notes).toEqual([])
    expect(read(buildSpdx(graph, meta)).notes).toEqual([])
    const opts = { ...meta, includeResolutionNotes: true }
    for (const doc of [buildBom(graph, opts), buildSpdx(graph, opts)]) {
      expect(JSON.stringify(doc)).not.toContain('private')
      const imported = read(doc)
      expect(imported.notes).toHaveLength(1)
      expect(imported.notes[0]).toMatchObject({ kind: 'non-npm-component', reported: true })
      expect(diffFailures(diffSboms(imported, imported), 'any')).toEqual(['incomplete'])
    }
  })

  it('does not duplicate notes already reconstructed from an unversioned workspace', async () => {
    const graph = await resolveNpm({ projectDir: fixture('npm-workspaces'), includeDev: true })
    const item = graph.components.find((c) => c.workspace)
    if (!item) throw new Error('test setup')
    item.version = ''
    item.purl = npmPurl(item.name, '')
    const before = read(buildBom(graph, meta))
    expect(before.notes).toHaveLength(1)
    const again = read(buildSpdx(before, { ...meta, includeResolutionNotes: true }))
    expect(again.notes).toEqual(before.notes)
  })

  it('rejects duplicate note fields instead of letting the last one erase the first', async () => {
    const graph = await resolveNpm({ projectDir: fixture('npm-edge-cases'), includeDev: false })
    const options = { ...meta, includeResolutionNotes: true }
    const cdx = buildBom(graph, options)
    cdx.metadata.properties?.push({ name: property, value: '[]' })
    const spdx = buildSpdx(graph, options)
    const root = spdx.packages[0]
    if (!root) throw new Error('test setup')
    root.comment += `\n${property}=[]`
    for (const doc of [cdx, spdx]) expect(() => read(doc)).toThrow(/resolution notes/i)
  })

  it.each([
    '[null]',
    '{}',
    '[{"kind":"typo"}]',
    '[{"kind":"local-dependency","subject":"../user"}]',
    'not-json',
  ])('rejects broken reserved note metadata %s', async (value) => {
    const graph = await resolveNpm({ projectDir: fixture('npm-basic'), includeDev: false })
    const cdx = buildBom(graph, meta)
    cdx.metadata.properties?.push({ name: property, value })
    const spdx = buildSpdx(graph, meta)
    const root = spdx.packages[0]
    if (!root) throw new Error('test setup')
    root.comment = `${property}=${value}`
    for (const doc of [cdx, spdx]) expect(() => read(doc)).toThrow(/resolution notes/i)
  })
})
