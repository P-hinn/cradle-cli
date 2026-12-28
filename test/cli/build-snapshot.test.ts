import { createHash } from 'node:crypto'
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { loadBuildInput } from '../../src/cli/build-files.js'
import { analyzeBuild, analyzeMeasuredBuild } from '../../src/core/build/analyze.js'
import { resolvePnpm } from '../../src/core/resolve/pnpm.js'
import { scratch } from '../support/cli.js'
import { copyProject, fixture } from '../support/fixtures.js'

// Rotate a single file as soon as the first read completes. The next
// generation is deliberately different so a second read is observable.
const rotate = vi.hoisted(() => ({ path: '', next: '', reads: 0 }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  const after = async (path: unknown) => {
    if (path === rotate.path && ++rotate.reads === 1) await fs.writeFile(rotate.path, rotate.next)
  }
  return {
    ...fs,
    readFile: async (...args: Parameters<typeof fs.readFile>) => {
      const result = await fs.readFile(...args)
      await after(args[0])
      return result
    },
    open: async (...args: Parameters<typeof fs.open>) => {
      const handle = await fs.open(...args)
      if (args[0] === rotate.path) {
        const close = handle.close.bind(handle)
        handle.close = async () => {
          await close()
          await after(args[0])
        }
      }
      return handle
    },
  }
})

async function project(name: string) {
  const dir = await realpath(await scratch())
  await copyProject(fixture(name), dir)
  await mkdir(join(dir, 'dist'))
  await writeFile(join(dir, 'dist', 'app.js'), 'abc')
  return dir
}
async function replaceAfterRead(dir: string, file: string, next: string) {
  const path = join(dir, file)
  const sha = createHash('sha256')
    .update(await readFile(path))
    .digest('hex')
  Object.assign(rotate, { path, reads: 0, next })
  return sha
}

describe('one generation per build input', () => {
  it.each([
    ['npm-basic', 'package-lock.json', 'npm'],
    ['pnpm-basic', 'pnpm-lock.yaml', 'pnpm'],
    ['yarn-berry-basic', 'yarn.lock', 'yarn-berry'],
    ['yarn-classic-basic', 'yarn.lock', 'yarn-classic'],
  ])('hashes the bytes it resolves for %s', async (name, lockfile, manager) => {
    const dir = await project(name)
    const sha = await replaceAfterRead(dir, lockfile, 'broken next generation')
    const { input } = await loadBuildInput(dir, { artifact: 'dist' })
    expect(rotate.reads).toBe(1)
    expect(input.graph.packageManager).toBe(manager)
    expect(input.graph.components.length).toBeGreaterThan(0)
    expect(input.lockfileSha256).toBe(sha)
    expect(analyzeBuild(input).inputs.find((i) => i.provider === 'lockfile')?.sha256).toBe(sha)
  })
  it('uses the captured root manifest for both the graph and declarations', async () => {
    const dir = await project('npm-basic')
    const sha = await replaceAfterRead(dir, 'package.json', '{"name":"changed"}')
    const { input } = await loadBuildInput(dir, { artifact: 'dist' })
    expect(rotate.reads).toBe(1)
    expect(input.graph.root.name).toBe('acme-widget')
    expect(input.manifests?.[0]).toMatchObject({ manifest: { name: 'acme-widget' }, sha256: sha })
  })
  it.each(['yarn-classic-workspaces', 'yarn-berry-workspaces'])(
    'retains the manifest used to resolve a %s member',
    async (name) => {
      const dir = await project(name)
      const path = 'packages/app/package.json'
      const original = JSON.parse(await readFile(join(dir, path), 'utf8'))
      const sha = await replaceAfterRead(dir, path, '{"name":"changed"}')
      const { input } = await loadBuildInput(dir, { artifact: 'dist' })
      expect(rotate.reads).toBe(1)
      expect(input.manifests?.find((m) => m.path === path)).toEqual({
        path,
        manifest: original,
        sha256: sha,
      })
      expect(input.graph.components.some((c) => c.workspace && c.name === original.name)).toBe(true)
    },
  )
  it('uses the captured pnpm member for version, licence and declaration evidence', async () => {
    const dir = await realpath(await scratch())
    await mkdir(join(dir, 'app'))
    await mkdir(join(dir, 'dist'))
    await writeFile(join(dir, 'package.json'), '{"name":"repo"}')
    const manifest = { name: 'member', version: '1.0.0', license: 'MIT' }
    await writeFile(join(dir, 'app/package.json'), JSON.stringify(manifest))
    await writeFile(
      join(dir, 'pnpm-lock.yaml'),
      JSON.stringify({ lockfileVersion: '9.0', importers: { '.': {}, app: {} } }),
    )
    const sha = await replaceAfterRead(
      dir,
      'app/package.json',
      JSON.stringify({ ...manifest, version: '2.0.0', license: 'ISC' }),
    )
    const { input } = await loadBuildInput(dir, { artifact: 'dist' })
    expect(rotate.reads).toBe(1)
    expect(input.manifests?.find((m) => m.path === 'app/package.json')).toMatchObject({
      manifest,
      sha256: sha,
    })
    const member = input.graph.components.find((c) => c.workspace)
    expect(member?.version).toBe('1.0.0')
    expect(JSON.stringify(member?.licenses)).toContain('MIT')
  })

  it.each([false, true])(
    'captures a pnpm directory only once and prefers its separate installation when present (%s)',
    async (installed) => {
      const dir = await realpath(await scratch())
      await mkdir(join(dir, 'local'))
      await mkdir(join(dir, 'dist'))
      const manifest = { name: 'lib', version: '1.0.0', license: 'MIT' }
      const spec = 'file:local'
      await writeFile(
        join(dir, 'package.json'),
        JSON.stringify({ name: 'repo', dependencies: { lib: spec } }),
      )
      await writeFile(join(dir, 'local/package.json'), JSON.stringify(manifest))
      if (installed) {
        const store = join(dir, 'node_modules/.pnpm/lib@file+local/node_modules/lib')
        await mkdir(store, { recursive: true })
        await writeFile(
          join(store, 'package.json'),
          JSON.stringify({ ...manifest, license: 'BSD-2-Clause' }),
        )
      }
      await writeFile(
        join(dir, 'pnpm-lock.yaml'),
        JSON.stringify({
          lockfileVersion: '9.0',
          importers: {
            '.': { dependencies: { lib: { specifier: spec, version: spec } } },
            local: {},
          },
          packages: {
            'lib@file:local': { resolution: { type: 'directory', directory: './local' } },
          },
          snapshots: { 'lib@file:local': {} },
        }),
      )
      const sha = await replaceAfterRead(
        dir,
        'local/package.json',
        JSON.stringify({ ...manifest, license: 'ISC' }),
      )
      const { input } = await loadBuildInput(dir, { artifact: 'dist' })
      expect(rotate.reads).toBe(1)
      expect(input.manifests?.filter((m) => m.path === 'local/package.json')).toEqual([
        { path: 'local/package.json', manifest, sha256: sha },
      ])
      const copies = input.graph.components.filter((c) => c.name === 'lib')
      expect(copies).toHaveLength(2)
      expect(copies.find((c) => c.workspace)?.licenses).toEqual([{ kind: 'id', id: 'MIT' }])
      expect(copies.find((c) => !c.workspace)?.licenses).toEqual([
        { kind: 'id', id: installed ? 'BSD-2-Clause' : 'MIT' },
      ])
      // The resolver and its manifest cache belong to one run only.
      await replaceAfterRead(
        dir,
        'local/package.json',
        JSON.stringify({ ...manifest, license: 'Zlib' }),
      )
      const graph = await resolvePnpm({ projectDir: dir, includeDev: true })
      expect(rotate.reads).toBe(1)
      expect(graph.components.find((c) => c.workspace)?.licenses).toEqual([
        { kind: 'id', id: 'ISC' },
      ])
      expect(graph.components.find((c) => !c.workspace)?.licenses).toEqual([
        { kind: 'id', id: installed ? 'BSD-2-Clause' : 'ISC' },
      ])
    },
  )

  it('reuses a sidecar named explicitly and also present in the output tree', async () => {
    const dir = await project('npm-basic')
    const path = 'dist/app.js.map'
    await writeFile(
      join(dir, path),
      JSON.stringify({
        version: 3,
        file: 'app.js',
        sources: ['../node_modules/debug/main.js'],
        mappings: 'AAAA',
      }),
    )
    const sha = await replaceAfterRead(dir, path, '{}')
    const { input, assets } = await loadBuildInput(dir, {
      artifact: 'dist',
      map: [path, './dist/app.js.map'],
    })
    expect(rotate.reads).toBe(1)
    const result = await analyzeMeasuredBuild(input, assets, false)
    expect(result.summary.confirmed).toBe(1)
    expect(result.artifacts.find((a) => a.kind === 'map')?.sha256).toBe(sha)
  })
  it.each(['direct', 'mirror'])('reads a shared metadata and %s map input once', async (kind) => {
    const dir = await project('npm-basic')
    const path = 'private/app.js.map'
    await mkdir(join(dir, 'private'))
    const document = {
      version: 3,
      file: 'app.js',
      sources: ['../node_modules/debug/main.js'],
      mappings: 'AAAA',
      inputs: {},
      outputs: { 'dist/app.js': { inputs: {} } },
    }
    await writeFile(join(dir, path), JSON.stringify(document))
    const sha = await replaceAfterRead(dir, path, '{}')
    const { input, assets } = await loadBuildInput(dir, {
      artifact: 'dist',
      metadata: [path],
      ...(kind === 'direct' ? { map: [path] } : { mapDir: 'private' }),
    })
    expect(rotate.reads).toBe(1)
    expect(input.metadata?.[0]?.sha256).toBe(sha)
    const analysis = await analyzeMeasuredBuild(input, assets, false)
    expect(analysis.inputs.filter((item) => item.path === path).map((item) => item.sha256)).toEqual(
      [sha, sha],
    )
  })

  it('reuses the Vite manifest actually measured in the shipped tree', async () => {
    const dir = await project('npm-basic')
    const path = 'dist/manifest.json'
    await writeFile(join(dir, path), '{"index.html":{"file":"app.js","isEntry":true}}')
    const sha = await replaceAfterRead(dir, path, '{"index.html":{"file":"different.js"}}')
    const { input, assets } = await loadBuildInput(dir, { artifact: 'dist' })
    expect(rotate.reads).toBe(1)
    expect(assets.find((a) => a.path === 'manifest.json')?.sha256).toBe(sha)
    const result = await analyzeMeasuredBuild(input, assets, false)
    expect(result.issues).toEqual([])
    expect(result.inputs.find((i) => i.provider === 'vite')?.sha256).toBe(sha)
    expect(result.artifacts.find((a) => a.kind === 'metadata')?.sha256).toBe(sha)
  })
})
