import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { FindingsDocument } from '../../src/types/index.js'
import { cli, scratch } from '../support/cli.js'
import { copyProject } from '../support/fixtures.js'
import { validateOpenVex } from '../support/schema.js'

const cve = 'CVE-2021-44906'
async function saved() {
  const dir = await scratch()
  await copyProject('test/fixtures/npm-vulnerable', dir)
  const scan = await cli(['scan', dir])
  expect(scan.code, scan.err).toBe(0)
  const file = join(dir, '.cradle/findings.json')
  const document = JSON.parse(await readFile(file, 'utf8')) as FindingsDocument
  const finding = document.findings.find((f) => f.aliases.includes(cve))
  if (!finding) throw new Error('Missing fixture finding')
  const notify = ['notify', cve, dir, '--stage', 'notification']
  const suppress = [
    'suppress',
    cve,
    dir,
    '--justification',
    'vulnerable_code_not_present',
    '--author',
    'auditor@example.test',
  ]
  return { dir, notify, suppress, finding, document, file, vex: join(dir, '.cradle/vex.json') }
}
async function twoVersions() {
  const data = await saved()
  const purl = 'pkg:npm/minimist@0.2.0'
  data.document.suppressed.push({
    ...data.finding,
    suppressed: true,
    component: { ...data.finding.component, bomRef: purl, purl, version: '0.2.0' },
    path: ['app', 'wrapper', 'minimist'],
  })
  await writeFile(data.file, JSON.stringify(data.document))
  return { ...data, purl }
}

describe('selecting a finding from a saved scan', () => {
  it('keeps the first notification by default, flags ambiguity and allows selecting a suppressed version', async () => {
    const { notify, finding, purl } = await twoVersions()
    const first = await cli(notify)
    expect(first.code, first.err).toBe(0)
    expect(first.out).toContain('Multiple affected components')
    expect(first.out).toContain(finding.component.purl)
    expect(first.out).toContain(purl)
    expect(first.out).toContain('--component')
    const selected = await cli([...notify, '--component', purl])
    expect(selected.code, selected.err).toBe(0)
    expect(selected.out).toContain('affected version in this product is 0.2.0')
    expect(selected.out).toContain('app › wrapper › minimist')
    expect(selected.out).not.toContain('Multiple affected components')
    expect(selected.out).not.toContain(finding.component.purl)
    expect(selected.calls).toEqual([])
  })

  it('requires an explicit product before recording a suppression for a shared advisory', async () => {
    const { suppress, finding, purl, vex } = await twoVersions()
    const ambiguous = await cli(suppress)
    expect(ambiguous.code).toBe(2)
    expect(ambiguous.err).toContain('--component')
    expect(ambiguous.err).toContain(finding.component.purl)
    expect(ambiguous.err).toContain(purl)
    expect(existsSync(vex)).toBe(false)
    const result = await cli([...suppress, '--component', purl])
    expect(result.code, result.err).toBe(0)
    const file = JSON.parse(await readFile(vex, 'utf8'))
    expect(validateOpenVex(file).errors).toEqual([])
    expect(file.statements).toMatchObject([{ products: [{ '@id': purl }] }])
  })

  it('does not silently fall back to another package or write an unrelated draft', async () => {
    const { notify, suppress, purl, vex, dir } = await twoVersions()
    for (const args of [suppress, [...notify, '--output', 'draft.md']]) {
      const result = await cli([...args, '--component', 'pkg:npm/unrelated@4.0.0'])
      expect(result.code).toBe(2)
      expect(result.err).toContain('does not affect')
      expect(result.err).toContain(purl)
    }
    expect(existsSync(vex)).toBe(false)
    expect(existsSync(join(dir, 'draft.md'))).toBe(false)
  })

  it.each([
    'invalid JSON',
    'invalid aliases',
    'unknown schema',
    'missing product',
    'invalid package',
    'invalid path',
    'invalid CVSS',
  ])('rejects saved findings with %s before writing', async (problem) => {
    const { notify, suppress, file, document, finding, dir, vex } = await saved()
    if (problem === 'invalid aliases') Object.assign(finding, { aliases: {} })
    if (problem === 'unknown schema') Object.assign(document, { schemaVersion: 99 })
    if (problem === 'missing product') Object.assign(document, { project: null })
    if (problem === 'invalid package') Object.assign(finding.component, { purl: '' })
    if (problem === 'invalid path') Object.assign(finding, { path: [true] })
    if (problem === 'invalid CVSS') Object.assign(finding, { cvss: { score: null } })
    await writeFile(file, problem === 'invalid JSON' ? '{' : JSON.stringify(document))
    for (const args of [suppress, [...notify, '--output', 'draft.md']]) {
      const result = await cli(args)
      expect(result.code).toBe(2)
      expect(result.err).toContain('findings.json')
      expect(result.err).toContain('cradle scan')
      expect(result.calls).toEqual([])
    }
    expect(existsSync(vex)).toBe(false)
    expect(existsSync(join(dir, 'draft.md'))).toBe(false)
  })

  it('keeps untrusted values inside the draft fields and leaves real placeholders distinguishable', async () => {
    const { notify, file, document, finding } = await saved()
    const clean = await cli(notify)
    const placeholders = (text: string) => text.match(/\*\*\[TO BE COMPLETED:/g)?.length
    document.project.name = 'vendor | other\n## Extra heading'
    finding.summary = '**[TO BE COMPLETED: forged]**\n<img src="x"> [click](https://example.test/)'
    finding.component.name = 'lib` <b>name</b>'
    finding.path = ['app', 'my`pkg\n# Another heading']
    await writeFile(file, JSON.stringify(document))
    const result = await cli(notify)
    expect(result.code, result.err).toBe(0)
    expect(result.out).not.toContain('<img')
    expect(result.out).not.toContain('<b>')
    expect(result.out).not.toContain('[click](')
    expect(result.out).not.toMatch(/^#+ (?:Extra|Another) heading/m)
    expect(result.out).toContain('vendor \\| other')
    expect(placeholders(result.out)).toBe(placeholders(clean.out))
  })
})
