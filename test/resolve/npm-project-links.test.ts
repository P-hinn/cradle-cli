import { mkdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { resolveNpmTree } from '../../src/core/resolve/npm.js'
import { analyzeBuild, readSbom, resolveNpm } from '../../src/index.js'
import { cli, scratch } from '../support/cli.js'

async function setup(deep = true) {
  const base = await realpath(await scratch())
  const actual = join(base, deep ? 'releases/stable/checkout' : 'checkout')
  const linked = join(base, 'current')
  await mkdir(actual, { recursive: true })
  await symlink(actual, linked, 'junction')
  const prefix = relative(linked, actual).replaceAll('\\', '/')
  const write = async (
    root: object,
    entries: Record<string, unknown>,
    filename = 'package-lock.json',
    marker = prefix,
  ) => {
    await writeFile(join(actual, 'package.json'), JSON.stringify(root))
    await writeFile(
      join(actual, filename),
      JSON.stringify({
        name: 'demo',
        version: `file:${marker}`,
        lockfileVersion: 3,
        packages: { '': root, ...entries },
      }),
    )
  }
  return { linked, actual, prefix, write }
}
const root = {
  name: 'demo',
  version: '1.0.0',
  dependencies: { lib: '1.0.0', '@org/item': '1.1.0' },
}
const lib = { version: '1.0.0', dependencies: { '@org/item': '2.2.0' } }
const records = (prefix: string) => ({
  [`${prefix}/node_modules/lib`]: lib,
  [`${prefix}/node_modules/lib/node_modules/@org/item`]: { version: '2.2.0' },
  [`${prefix}/node_modules/@org/item`]: { version: '1.1.0' },
})
const resolve = (projectDir: string) => resolveNpm({ projectDir, includeDev: false })
const locations = [
  'node_modules/@org/item',
  'node_modules/lib',
  'node_modules/lib/node_modules/@org/item',
]
describe('npm install --prefix through a project link', () => {
  it('does not rebase captured entries after the checkout becomes unavailable', async () => {
    const { actual, prefix, write } = await setup()
    await write(root, records(prefix))
    const lockfile = 'package-lock.json'
    const graph = await resolveNpmTree(
      { projectDir: join(actual, 'missing'), includeDev: false },
      {
        manifest: root,
        lockfile,
        raw: await readFile(join(actual, lockfile), 'utf8'),
        member: async () => undefined,
      },
    )
    expect(graph.components).toEqual([])
    expect(graph.notes.map((n) => n.subject).sort()).toEqual(['@org/item', 'lib'])
  })

  it('requires a verified alias when a saved prefix points back to the physical checkout', async () => {
    const { actual, write } = await setup()
    const darwin = process.platform === 'darwin' && /^\/private\/(?:var|tmp)\//.test(actual)
    const alias = darwin ? actual.slice('/private'.length) : join(actual, 'unrelated')
    const prefix = relative(alias, actual).replaceAll('\\', '/')
    await write(root, records(prefix), 'package-lock.json', prefix)
    const graph = await resolve(actual)
    expect(graph.components.map((c) => c.location).sort()).toEqual(darwin ? locations : [])
  })
  it.each(['package-lock.json', 'npm-shrinkwrap.json'])(
    'recovers the exact physical installation paths in %s',
    async (filename) => {
      const { linked, actual, prefix, write } = await setup()
      await write(root, records(prefix), filename)
      const graph = await resolve(linked)
      expect(graph.notes).toEqual([])
      expect(graph.components.map((c) => c.location).sort()).toEqual(locations)
      const parent = graph.components.find((c) => c.name === 'lib')
      const nested = graph.components.find((c) => c.version === '2.2.0')
      expect(graph.edges.get(parent?.bomRef ?? '')).toContain(nested?.bomRef)
      const result = await cli(['scan', linked, '--offline', '--sbom-format', 'both'])
      expect(result.code, result.err).toBe(0)
      for (const format of ['cdx', 'spdx']) {
        const path = join(actual, '.cradle', `sbom.${format}.json`)
        const raw = await readFile(path, 'utf8')
        expect(raw).not.toContain(prefix)
        expect(
          readSbom(raw, { projectDir: linked, path })
            .components.map((c) => c.version)
            .sort(),
        ).toEqual(['1.0.0', '1.1.0', '2.2.0'])
      }
      await mkdir(join(actual, 'dist'))
      await writeFile(join(actual, 'dist/app.js'), 'app()\n')
      await writeFile(
        join(actual, 'dist/app.js.map'),
        JSON.stringify({
          version: 3,
          file: 'app.js',
          sources: ['../node_modules/lib/node_modules/@org/item/index.js'],
          names: [],
          mappings: 'AAAA',
        }),
      )
      const review = await cli(['analyze-build', linked, '--format', 'json'])
      expect(review.code, review.err).toBe(0)
      const a = JSON.parse(review.out)
      expect(
        a.components
          .filter((c: { delivery: string }) => c.delivery === 'confirmed')
          .map((c: { version: string }) => c.version),
      ).toEqual(['2.2.0'])
    },
  )
  it('accepts a former sibling path that normalizes to the same physical project', async () => {
    const { actual, prefix, write } = await setup(false)
    await write(root, records(prefix))
    expect((await resolve(actual)).components.map((c) => c.location).sort()).toEqual(locations)
  })

  it('can enter the same project link through another name of its parent', async () => {
    const { linked, actual, prefix, write } = await setup()
    await write(root, records(prefix))
    const parent = join(await scratch(), 'parent')
    await symlink(join(linked, '..'), parent, 'junction')
    const graph = await resolve(join(parent, 'current'))
    expect(await realpath(graph.projectDir)).toBe(actual)
    expect(graph.components.map((c) => c.location).sort()).toEqual(locations)
  })

  it('never promotes a suffix alone after a checkout move', async () => {
    const { actual, prefix, write } = await setup()
    await write(root, records(prefix))
    const graph = await resolve(actual)
    expect(graph.components).toEqual([])
    expect(graph.notes.map((n) => n.subject).sort()).toEqual(['@org/item', 'lib'])
  })

  it('keeps a missing workspace target visible after losing the link context', async () => {
    const { actual, prefix, write } = await setup()
    await write(
      { name: 'demo', version: '1.0.0', workspaces: ['packages/*'] },
      { [`${prefix}/node_modules/member`]: { link: true, resolved: 'packages/api' } },
    )
    const graph = await resolve(actual)
    expect(graph.components).toEqual([])
    expect(graph.notes.map((n) => n.subject)).toEqual(['member'])
  })
  it('never binds a foreign project or a non-canonical path by matching the package suffix', async () => {
    const { linked, prefix, write } = await setup()
    for (const foreign of [
      '../other/checkout',
      '../checkout',
      `${prefix}-other`,
      `${prefix}/unrelated/..`,
      `${prefix}/`,
    ]) {
      await write(root, records(foreign), 'package-lock.json', foreign)
      const graph = await resolve(linked)
      expect(graph.components).toEqual([])
      expect(graph.notes.filter((n) => n.kind === 'unresolved-dependency')).toHaveLength(2)
    }
  })
  it('keeps canonical entries when only some records have the checkout prefix', async () => {
    const { linked, prefix, write } = await setup()
    const rows: Record<string, unknown> = records(prefix)
    delete rows[`${prefix}/node_modules/lib`]
    rows['node_modules/lib'] = lib
    await write(root, rows)
    const graph = await resolve(linked)
    expect(graph.components.map((c) => c.location).sort()).toEqual(locations)
    expect(graph.notes).toEqual([])
  })
  it('rejects conflicting physical and canonical records regardless of order', async () => {
    const { linked, prefix, write } = await setup()
    for (const reverse of [false, true]) {
      const entries = Object.entries({
        ...records(prefix),
        'node_modules/lib': { version: '9.0.0' },
      })
      await write(root, Object.fromEntries(reverse ? entries.toReversed() : entries))
      await expect(resolve(linked)).rejects.toThrow(/conflicting.*location/i)
    }
  })
  it('uses the same project mapping for workspace links and their recorded targets', async () => {
    const { linked, prefix, write } = await setup()
    const manifest = { name: 'demo', version: '1.0.0', workspaces: ['packages/*'] }
    const member = { name: 'member', version: '1.2.3', dependencies: { lib: '1.0.0' } }
    for (const target of ['packages/api', `${prefix}/packages/api`]) {
      await write(manifest, {
        [`${prefix}/node_modules/member`]: { link: true, resolved: target },
        [target]: member,
        [`${prefix}/node_modules/lib`]: { version: '1.0.0' },
      })
      const graph = await resolve(linked)
      expect(graph.notes).toEqual([])
      expect(graph.components.map((c) => c.location).sort()).toEqual([
        'node_modules/lib',
        'packages/api',
      ])
    }
  })
  it('reports the link when npm writes no corresponding workspace record', async () => {
    const { linked, prefix, write } = await setup()
    await write(
      { name: 'demo', version: '1.0.0', workspaces: ['packages/*'] },
      { [`${prefix}/node_modules/member`]: { link: true, resolved: 'packages/api' } },
    )
    const graph = await resolve(linked)
    expect(graph.components).toEqual([])
    expect(graph.notes).toContainEqual(
      expect.objectContaining({ kind: 'unresolved-dependency', subject: 'member' }),
    )
    const a = analyzeBuild({
      graph,
      directory: 'dist',
      artifacts: [{ path: 'app.js', content: 'x()' }],
      metadata: [
        { path: 'meta.json', data: { inputs: {}, outputs: { 'dist/app.js': { inputs: {} } } } },
      ],
      completeMetadata: true,
    })
    expect(a.completeMetadata).toBe(false)
  })
})
