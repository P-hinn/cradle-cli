import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  buildBom,
  buildSpdx,
  type DependencyGraph,
  diffSboms,
  evaluateLicenses,
  type LicensePolicy,
  normalizeLicense,
  readSbom,
  resolveNpm,
  toCycloneDx,
} from '../../src/index.js'
import { cli, scratch } from '../support/cli.js'
import { validateBom, validateSpdx } from '../support/schema.js'

const meta = {
  timestamp: '2026-11-01T00:00:00Z',
  serialNumber: 'urn:uuid:11111111-2222-4333-8444-555555555555',
}
const text = 'MIT OR GPL-3.0-only'
const exception = 'GPL-2.0-only WITH Classpath-exception-2.0'
const other = 'SEE LICENSE IN NOTICE.md'
const read = (file: unknown) =>
  readSbom(JSON.stringify(file), { projectDir: '.', path: 'input.json' })
const declarations = (values: string[]) => ({ licenses: values.map((type) => ({ type })) })
async function fixture(values: string[]) {
  const projectDir = await scratch()
  const declaration = declarations(values)
  const root = { name: 'app', version: '1.0.0', dependencies: { lib: '1.0.0' }, ...declaration }
  const packages = { '': root, 'node_modules/lib': { version: '1.0.0', ...declaration } }
  await writeFile(join(projectDir, 'package.json'), JSON.stringify(root))
  await writeFile(
    join(projectDir, 'package-lock.json'),
    JSON.stringify({ lockfileVersion: 3, packages }),
  )
  return resolveNpm({ projectDir, includeDev: false })
}

describe('multiple license declarations', () => {
  it.each([
    { expression: 'MIT', license: { id: 'GPL-3.0-only' } },
    { expression: 'MIT', license: { name: 'UNLICENSED' } },
    { license: { id: 'MIT', name: 'GPL-3.0-only' } },
  ])('does not silently select the first of conflicting supplier fields in %j', async (choice) => {
    const graph = await fixture(['MIT'])
    const doc = buildBom(graph, { ...meta, specVersion: '1.7' })
    const lib = doc.components[0]
    assert.ok(lib)
    lib.licenses = [choice]
    const path = join(graph.projectDir, 'supplier.json')
    const policy = join(graph.projectDir, 'policy.json')
    await writeFile(path, JSON.stringify(doc))
    await writeFile(policy, JSON.stringify({ allow: ['MIT'] }))
    const result = await cli([
      'licenses',
      graph.projectDir,
      '--from-sbom',
      path,
      '--policy',
      policy,
    ])
    expect(result.code, result.err).toBe(2)
    expect(result.err).toMatch(/conflicting license.*lib/i)
  })

  it('keeps unknown supplier IDs as text without writing an invalid license identifier', async () => {
    const graph = await fixture(['MIT'])
    const doc = buildBom(graph, { ...meta, specVersion: '1.7' })
    const lib = doc.components[0]
    assert.ok(lib)
    lib.licenses = [{ license: { id: 'vendor-local-licence' } }]
    const imported = read(doc)
    expect(imported.components[0]?.licenses).toEqual([
      { name: 'vendor-local-licence', kind: 'name' },
    ])
    expect(evaluateLicenses(imported, { unknown: 'fail' }).counts.blocked).toBe(1)
    for (const specVersion of ['1.6', '1.7'] as const) {
      const converted = buildBom(imported, { ...meta, specVersion })
      expect(validateBom(converted, specVersion).errors).toEqual([])
      expect(converted.components[0]?.licenses).toEqual([
        { license: { name: 'vendor-local-licence' } },
      ])
    }
    const spdx = buildSpdx(imported, meta)
    expect(spdx.packages.find((p) => p.name === 'lib')?.licenseDeclared).toBe('NOASSERTION')
    expect(read(spdx).components[0]?.licenses).toEqual(imported.components[0]?.licenses)
  })
  it('uses the 1.6 projection only on request and restores expression markers locally', async () => {
    const graph = await fixture([text, 'ISC'])
    const values = graph.root.licenses
    const doc = buildBom(graph, { ...meta, specVersion: '1.6' })
    expect(doc.metadata.component.licenses).toEqual(toCycloneDx(values, '1.6'))
    expect([values].map(toCycloneDx)).toEqual([toCycloneDx(values, '1.7')])
    const list = doc.components[0]?.licenses?.[0]?.license?.properties
    assert.ok(list)
    expect(list).toEqual([{ name: 'cradle:licenseExpression', value: 'true' }])
    list.push({ name: 'cradle:licenseExpression', value: 'false' })
    expect(() => read(doc)).toThrow('cradle:licenseExpression')
    list.shift()
    expect(read(doc).components[0]?.licenses[0]).toEqual({ kind: 'name', name: text })
    expect(read(doc).root.licenses[0]).toEqual({ kind: 'expression', expression: text })
  })

  it.each([
    [text, 'ISC'],
    [exception, 'MIT', text],
    [text, other],
    [text, exception, other, 'BSD-3-Clause'],
    [other, 'ISC'],
    ['ISC', 'MIT'],
    [text],
    [other],
  ])(
    'round-trips both CycloneDX versions with %s and its companion declarations',
    async (...values) => {
      const graph = await fixture(values)
      const licenses = normalizeLicense(declarations(values))
      expect(graph.root.licenses).toEqual(licenses)
      expect(graph.components[0]?.licenses).toEqual(licenses)
      for (const specVersion of ['1.6', '1.7'] as const) {
        const file = buildBom(graph, { ...meta, specVersion })
        expect(validateBom(file, specVersion).errors).toEqual([])
        const restored = read(file)
        expect(restored.root.licenses).toEqual(licenses)
        expect(restored.components[0]?.licenses).toEqual(licenses)
        expect(diffSboms(graph, restored).kinds).toEqual([])
        if (specVersion === '1.7' || licenses.length === 1)
          expect(file.components[0]?.licenses).toEqual(toCycloneDx(licenses))
        for (const policy of [
          { allow: ['MIT', 'ISC', exception], unknown: 'warn' as const },
          { deny: ['GPL-2.0-only', 'ISC'], unknown: 'fail' as const },
        ])
          expect(evaluateLicenses(restored, policy).counts).toEqual(
            evaluateLicenses(graph, policy).counts,
          )
      }
    },
  )

  it('keeps license names on the SPDX product as well as installed packages', async () => {
    const graph = await fixture(['MIT', other, 'UNLICENSED'])
    const file = buildSpdx(graph, meta)
    expect(validateSpdx(file).errors).toEqual([])
    expect(file.packages.map((pkg) => pkg.licenseDeclared)).toEqual(['MIT', 'MIT'])
    const restored = read(file)
    expect(restored.root.licenses).toEqual(graph.root.licenses)
    expect(restored.components[0]?.licenses).toEqual(graph.components[0]?.licenses)
  })

  it('does not grow outer parentheses on repeated SPDX conversions', async () => {
    const graph = await fixture([text, other])
    const file = buildSpdx(graph, meta)
    let converted = file
    for (let i = 0; i < 10; i++) converted = buildSpdx(read(converted), meta)
    const labels = (doc: typeof file) => doc.packages.map((p) => p.licenseDeclared)
    expect(labels(converted)).toEqual(labels(file))
    expect(diffSboms(graph, read(converted)).kinds).toEqual([])
  })

  it('produces two valid, comparable SBOMs in the default CLI scan', async () => {
    const { projectDir } = await fixture(['Apache-2.0', text, other])
    const result = await cli(['scan', projectDir, '--offline', '--sbom-format', 'both'])
    expect(result.code, result.err).toBe(0)
    const first = join(projectDir, '.cradle', 'sbom.cdx.json')
    const second = join(projectDir, '.cradle', 'sbom.spdx.json')
    expect(validateBom(JSON.parse(await readFile(first, 'utf8')), '1.6').errors).toEqual([])
    expect(validateSpdx(JSON.parse(await readFile(second, 'utf8'))).errors).toEqual([])
    expect((await cli(['diff', first, second, '--fail-on', 'any'])).code).toBe(0)
  })
})

// Twelve labels, all ordered lists of one to three entries, including repeats.
// Check the declarations, the documents and the policy outcome independently.
const labels = [
  'MIT',
  'Apache-2.0',
  'UNLICENSED',
  'SEE LICENSE IN EULA.txt',
  'GPL-2.0+',
  'ISC OR MIT',
  'MIT AND BSD-2-Clause',
  '(GPL-2.0-only WITH Classpath-exception-2.0)',
  '(ISC OR MIT) AND (Apache-2.0 OR GPL-2.0-only)',
  'custom \n名 ; .',
  'GPL-3.0-only OR (ISC AND MIT)',
  'NOASSERTION',
]
const policies: LicensePolicy[] = [
  { unknown: 'warn' },
  { unknown: 'fail', allow: ['MIT', 'Apache-2.0', 'UNLICENSED'] },
  { unknown: 'fail', deny: ['GPL-2.0-only', 'GPL-2.0', 'MIT'] },
  { unknown: 'warn', deny: ['GPL-3.0-only', 'ISC'] },
]
const decisions = (graph: DependencyGraph) =>
  policies.map((policy) => evaluateLicenses(graph, policy).entries[0]?.decision)
const names = (graph: DependencyGraph) =>
  graph.root.licenses.flatMap((l) => (l.kind === 'name' ? [l.name] : [])).sort()

it.each(labels)(
  'retains the declarations and policy outcomes for lists starting with %s',
  async (first) => {
    const graph = await fixture([first])
    const lib = graph.components[0]
    assert.ok(lib)
    for (const list of [
      [first],
      ...labels.map((b) => [first, b]),
      ...labels.flatMap((b) => labels.map((c) => [first, b, c])),
    ]) {
      const licenses = normalizeLicense(declarations(list))
      assert.equal(licenses.length, list.length)
      graph.root.licenses = licenses
      lib.licenses = licenses
      const expected = decisions(graph)
      for (const version of ['1.6', '1.7', 'spdx'] as const) {
        const doc =
          version === 'spdx'
            ? buildSpdx(graph, meta)
            : buildBom(graph, { ...meta, specVersion: version })
        const check = version === 'spdx' ? validateSpdx(doc) : validateBom(doc, version)
        const label = JSON.stringify([version, list])
        assert.deepEqual(check.errors, [], label)
        const imported = read(doc)
        assert.deepEqual(diffSboms(graph, imported).kinds, [], label)
        assert.deepEqual(names(imported), names(graph), label)
        assert.deepEqual(decisions(imported), expected, label)
      }
    }
  },
)
