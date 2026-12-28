import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { cli, scratch } from '../support/cli.js'
import { copyProject, fixture } from '../support/fixtures.js'
import { type FakeOsv, fakeOsv } from '../support/osv.js'

async function monorepo() {
  const dir = await scratch()
  await copyProject(fixture('npm-vulnerable-workspaces'), dir)
  return dir
}

function queries(server: FakeOsv) {
  const bodies = server.batchBodies as {
    queries: { package: { name: string }; version: string }[]
  }[]
  return bodies.map((b) => b.queries.map((q) => `${q.package.name}@${q.version}`).sort())
}

describe('workspace lookup scope', () => {
  it.each(['check', 'plan', 'scan'])(
    'only sends the selected graph to OSV in %s',
    async (command) => {
      const dir = await monorepo()
      const server = fakeOsv()
      const result = await cli([command, dir, '--workspace', '@acme/web'], server)
      expect(result.code).toBe(0)
      expect(queries(server)).toEqual([['ms@2.1.3']])
      expect(server.priorityCalls).toEqual([])
      expect(server.calls.some((url) => url.includes('lodash') || url.includes('minimist'))).toBe(
        false,
      )
      expect(server.osvCalls).toHaveLength(1)
    },
  )

  it.each(['check', 'plan', 'scan'])(
    'rejects an unknown workspace before %s contacts any feed',
    async (command) => {
      const dir = await monorepo()
      const result = await cli([command, dir, '--workspace', '@acme/missing'])
      expect(result.code).toBe(2)
      expect(result.err).toContain('@acme/missing')
      expect(result.calls).toEqual([])
    },
  )

  it.each(['check', 'plan', 'scan'])(
    'validates member VEX before %s makes any request',
    async (command) => {
      const dir = await monorepo()
      const reports = join(dir, 'packages/api/.cradle')
      await mkdir(reports, { recursive: true })
      await writeFile(join(reports, 'vex.json'), '{"statements":false}')
      const result = await cli([command, dir, '--workspace', '@acme/api'])
      expect(result.code).toBe(2)
      expect(result.err).toContain('vex.json')
      expect(result.calls).toEqual([])
    },
  )

  it('uses the union of member dependencies once and leaves root-only packages out', async () => {
    const dir = await monorepo()
    const lockFile = join(dir, 'package-lock.json')
    const manifestFile = join(dir, 'package.json')
    const lock = JSON.parse(await readFile(lockFile, 'utf8'))
    const manifest = JSON.parse(await readFile(manifestFile, 'utf8'))
    manifest.dependencies['internal-root-only'] = '8.0.0'
    lock.packages[''].dependencies = manifest.dependencies
    lock.packages['node_modules/internal-root-only'] = { version: '8.0.0' }
    // Both members depend on ms. It should appear only once in the union.
    const api = join(dir, 'packages/api/package.json')
    const member = JSON.parse(await readFile(api, 'utf8'))
    member.dependencies.ms = '2.1.3'
    lock.packages['packages/api'].dependencies = member.dependencies
    await writeFile(api, JSON.stringify(member))
    await writeFile(manifestFile, JSON.stringify(manifest))
    await writeFile(lockFile, JSON.stringify(lock))
    const server = fakeOsv()
    const result = await cli(['scan', dir, '--workspace', 'all'], server)
    expect(result.code).toBe(0)
    expect(queries(server)).toEqual([['lodash@4.17.15', 'minimist@1.2.0', 'ms@2.1.3']])
    expect(server.calls.every((url) => !url.includes('internal-root-only'))).toBe(true)
    const doc = (member: string) =>
      readFile(join(dir, 'packages', member, '.cradle/findings.json'), 'utf8').then((json) =>
        JSON.parse(json),
      )
    expect((await doc('api')).findings).toHaveLength(8)
    expect((await doc('web')).findings).toHaveLength(0)
    const repoServer = fakeOsv()
    expect((await cli(['check', dir, '--fail-on', 'never'], repoServer)).code).toBe(0)
    expect(queries(repoServer)[0]).toContain('internal-root-only@8.0.0')
  })

  it('does not make advisory requests for a selected member without dependencies', async () => {
    const dir = await monorepo()
    const manifestFile = join(dir, 'packages/web/package.json')
    const manifest = JSON.parse(await readFile(manifestFile, 'utf8'))
    delete manifest.dependencies
    await writeFile(manifestFile, JSON.stringify(manifest))
    const file = join(dir, 'package-lock.json')
    const lock = JSON.parse(await readFile(file, 'utf8'))
    delete lock.packages['packages/web'].dependencies
    await writeFile(file, JSON.stringify(lock))
    const result = await cli(['check', dir, '--workspace', '@acme/web'])
    expect(result.code).toBe(0)
    expect(result.calls).toEqual([])
  })

  it('does not treat an empty workspace name as a full build', async () => {
    const dir = await monorepo()
    await mkdir(join(dir, 'dist'))
    await writeFile(join(dir, 'dist/app.js'), 'hello()')
    const result = await cli(['analyze-build', dir, '--workspace', ''])
    expect(result.code).toBe(2)
    expect(result.err).toContain('workspace')
  })
})

it.each([
  ['check', '@acme/api'],
  ['scan', 'all'],
  ['plan', '@acme/api'],
  ['licenses', '@acme/api'],
])('refuses duplicate workspace names in %s instead of choosing one package', async (cmd, name) => {
  const dir = await monorepo()
  const file = join(dir, 'package-lock.json')
  const lock = JSON.parse(await readFile(file, 'utf8'))
  lock.packages['packages/web'].name = '@acme/api'
  await writeFile(file, JSON.stringify(lock))
  const path = join(dir, 'packages/web/package.json')
  const web = JSON.parse(await readFile(path, 'utf8'))
  web.name = '@acme/api'
  await writeFile(path, JSON.stringify(web))
  const result = await cli([cmd, dir, '--workspace', name])
  expect(result.code).toBe(2)
  expect(result.err).toMatch(/ambiguous workspace.*@acme\/api/i)
  expect(result.calls).toEqual([])
  for (const member of ['api', 'web']) {
    await expect(
      readFile(join(dir, 'packages', member, '.cradle/sbom.cdx.json')),
    ).rejects.toMatchObject({ code: 'ENOENT' })
  }
})
