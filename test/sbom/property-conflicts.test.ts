import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readSbom } from '../../src/index.js'
import { cli, scratch } from '../support/cli.js'

const options = { path: 'input.json', projectDir: '/example' }
const read = (doc: unknown) => readSbom(JSON.stringify(doc), options)
const component = (name: string) => ({
  'bom-ref': name,
  name,
  version: '1.0.0',
  purl: `pkg:npm/${name}@1.0.0`,
})
function cyclone(properties: { name: string; value: unknown }[], metadata = false) {
  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.6',
    metadata: { component: component('product'), properties: metadata ? properties : [] },
    components: [
      { ...component('lib'), properties: metadata ? [] : properties },
      component('one'),
      component('two'),
    ],
    dependencies: [
      { ref: 'product', dependsOn: ['lib'] },
      { ref: 'lib', dependsOn: ['one', 'two'] },
    ],
  }
}
function spdx(comment: string) {
  return {
    spdxVersion: 'SPDX-2.3',
    documentDescribes: ['SPDXRef-Root'],
    comment: 'cradle:scope=all;cradle:packageManager=npm',
    packages: [
      { SPDXID: 'SPDXRef-Root', name: 'product', versionInfo: '1.0.0' },
      {
        SPDXID: 'SPDXRef-App',
        name: 'lib',
        versionInfo: '1.0.0',
        comment,
        externalRefs: [{ referenceType: 'purl', referenceLocator: 'pkg:npm/lib@1.0.0' }],
      },
    ],
  }
}

describe('Cradle properties in imported inventories', () => {
  it.each([
    ['cradle:scope', 'production', 'all', true],
    ['cradle:packageManager', 'npm', 'pnpm', true],
    ['cradle:dev', 'true', 'false', false],
    ['cradle:workspace', 'false', 'true', false],
    ['cradle:relationship', 'direct', 'transitive', false],
    ['cradle:location', 'vendor/a', 'vendor/b', false],
  ] as const)('rejects conflicting %s in either order', (name, a, b, metadata) => {
    const entries = [
      { name, value: a },
      { name, value: b },
    ]
    for (const props of [entries, entries.toReversed()])
      expect(() => read(cyclone(props, metadata))).toThrow(name)
    expect(() =>
      read(
        cyclone(
          [
            { name, value: a },
            { name, value: a },
          ],
          metadata,
        ),
      ),
    ).not.toThrow()
  })

  it.each([
    ['cradle:scope', 'prod', true],
    ['cradle:workspace', 'yes', false],
    ['cradle:relationship', 'ambiguous', false],
    ['cradle:dev', true, false],
  ] as const)('rejects unusable %s values', (name, value, meta) => {
    expect(() => read(cyclone([{ name, value }], meta))).toThrow(name)
  })

  it('retains all development edges and leaves supplier-defined properties alone', () => {
    const members = read(
      cyclone([
        { name: 'cradle:workspace', value: 'true' },
        { name: 'cradle:devDependency', value: 'one' },
        { name: 'cradle:devDependency', value: 'two' },
        { name: 'vendor:owner', value: 'first' },
        { name: 'vendor:owner', value: 'second' },
      ]),
    )
    expect(members.components.find((c) => c.workspace)?.devDependencies).toEqual(['one', 'two'])
  })

  it.each(['\n', '\r\n'])(
    'reads package flags independently of adjacent SPDX comments (newline %j)',
    (newline) => {
      const lines = ['supplier note', 'cradle:flags=direct,dev', 'cradle:flags=dev,direct']
      for (const order of [lines, lines.toReversed()]) {
        const row = read(spdx(order.join(newline))).components[0]
        expect(row).toMatchObject({ dev: true, direct: true, workspace: false })
      }
      const conflicts = ['cradle:flags=direct,dev', 'cradle:flags=direct,workspace']
      for (const order of [conflicts, conflicts.toReversed()])
        expect(() => read(spdx(order.join(newline)))).toThrow(/cradle:(dev|workspace)/)
      const optional = ['cradle:flags=direct,optional', 'cradle:flags=direct']
      for (const order of [optional, optional.toReversed()])
        expect(() => read(spdx(order.join(newline)))).toThrow(/Conflicting optional flags/)
      expect(read(spdx([optional[0], optional[0]].join(newline))).components[0]?.kinds).toEqual([
        'optional',
      ])
    },
  )

  it.each(['production', 'all'])(
    'does not silently coerce a conflicting SPDX %s scope to production',
    (scope) => {
      const doc = spdx('')
      const lines = [
        `cradle:scope=${scope};cradle:packageManager=npm`,
        `cradle:scope=${scope === 'all' ? 'production' : 'all'};cradle:packageManager=npm`,
      ]
      for (const comment of [lines.join('\n'), lines.join(';')])
        expect(() => read({ ...doc, comment })).toThrow('cradle:scope')
    },
  )

  it.each([
    {
      doc: cyclone([
        { name: 'cradle:workspace', value: 'false' },
        { name: 'cradle:workspace', value: 'true' },
      ]),
    },
    { doc: spdx('cradle:flags=direct,dev\ncradle:flags=workspace') },
  ])('stops a conversion before overwriting reports or sending queries', async ({ doc }) => {
    const dir = await scratch()
    const file = join(dir, 'inventory.json')
    const report = join(dir, 'sbom.cdx.json')
    await writeFile(file, JSON.stringify(doc))
    await writeFile(report, 'previous report')
    const result = await cli(['scan', dir, '--from-sbom', file, '--output-dir', dir])
    expect(result.code, result.err).toBe(2)
    expect(result.err).toMatch(/cradle:(workspace|relationship|dev)/)
    expect(result.calls).toEqual([])
    expect(await readFile(report, 'utf8')).toBe('previous report')
  })
})
