import { createHash } from 'node:crypto'
import { mkdir, readFile, realpath, truncate, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { loadBuildInput, measureArtifacts, readBuildDocument } from '../../src/cli/build-files.js'
import { analyzeMeasuredBuild } from '../../src/core/build/analyze.js'
import { scratch } from '../support/cli.js'

// Change a real file exactly once after the size check. A timer or a parallel
// writer would only test this race on some runs.
const change = vi.hoisted(() => ({ file: '', bytes: 0, target: '' }))
const blocked = vi.hoisted(() => new Set<string>())
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...fs,
    open: async (...args: Parameters<typeof fs.open>) => {
      if (blocked.has(String(args[0])))
        throw new Error('Opened content before validating the budget')
      return fs.open(...args)
    },
    lstat: async (...args: Parameters<typeof fs.lstat>) => {
      const result = await fs.lstat(...args)
      if (args[0] === change.file) {
        const { file, bytes } = change
        change.file = ''
        if (change.target) {
          const target = change.target
          change.target = ''
          await fs.unlink(file)
          await fs.symlink(target, file)
        } else await fs.truncate(file, bytes)
      }
      return result
    },
  }
})

describe('artifact measurement', () => {
  it.skipIf(process.platform === 'win32').each([17, 256 * 1024 + 1])(
    'refuses a final symlink swapped in for a %i byte file after lstat',
    async (size) => {
      const dir = await scratch()
      const file = join(dir, 'asset.bin')
      const target = join(await scratch(), 'copy.bin')
      await writeFile(file, Buffer.alloc(size, 42))
      await writeFile(target, Buffer.alloc(size, 11))
      change.file = file
      change.target = target
      await expect(measureArtifacts(dir)).rejects.toMatchObject({ code: 'ELOOP' })
    },
  )
  it.each([
    [17, 0],
    [17, 18],
    [256 * 1024 + 1, 256 * 1024],
    [256 * 1024 + 1, 512 * 1024 + 2],
  ])('refuses a concurrent change from %i to %i bytes and can retry', async (before, after) => {
    const dir = await scratch()
    const file = join(dir, 'asset.bin')
    await writeFile(file, Buffer.alloc(before, 42))
    change.file = file
    change.bytes = after
    await expect(measureArtifacts(dir)).rejects.toThrow('File size changed during measurement')
    const sha256 = createHash('sha256')
      .update(await readFile(file))
      .digest('hex')
    await expect(measureArtifacts(dir)).resolves.toEqual([
      { path: 'asset.bin', bytes: after, sha256 },
    ])
  })
})

describe('build input limits and decoding', () => {
  async function localProject() {
    const dir = await realpath(await scratch())
    await writeFile(join(dir, 'package.json'), '{"name":"budget","version":"1"}')
    await mkdir(join(dir, 'dist'))
    return dir
  }
  it.each(['package.json', 'package-lock.json', 'meta.json'])(
    'rejects invalid UTF-8 before interpreting %s',
    async (name) => {
      const dir = await localProject()
      const bytes = Buffer.from(
        '{"name":"project","comment":"~","lockfileVersion":3,"packages":{"":{}},"inputs":{},"outputs":{}}',
      )
      bytes[bytes.indexOf('~')] = 255
      await writeFile(join(dir, name), bytes)
      await expect(loadBuildInput(dir, { artifact: 'dist' })).rejects.toThrow(/UTF-8/)
      await expect(readBuildDocument(join(dir, name))).rejects.toThrow(/UTF-8/)
    },
  )

  it('refuses oversized inputs before allocating a buffer and allows a retry', async () => {
    const dir = await scratch()
    const file = join(dir, 'big.map')
    await writeFile(file, '')
    await truncate(file, 64 * 1024 * 1024 + 1)
    await expect(readBuildDocument(file)).rejects.toThrow('Unsupported input')
    await expect(measureArtifacts(dir)).rejects.toThrow('Unsupported input')
    await truncate(file, 0)
    await expect(measureArtifacts(dir)).resolves.toMatchObject([{ path: 'big.map', bytes: 0 }])
  })

  it.each(['measured', 'artifact', 'mirror', 'explicit'] as const)(
    'rejects oversized %s inputs before reading the set',
    async (kind) => {
      const root = await localProject()
      const dir = join(root, kind === 'artifact' || kind === 'measured' ? 'dist' : 'private')
      await mkdir(dir, { recursive: true })
      const maps: string[] = []
      for (let i = 0; i < 5; i++) {
        const folder = join(dir, String(i))
        await mkdir(folder)
        const file = join(folder, kind === 'measured' ? 'a.bin' : 'a.map')
        await writeFile(file, '')
        await truncate(file, i === 4 ? 1 : 64 * 1024 * 1024)
        blocked.add(file)
        maps.push(file)
      }
      try {
        const task =
          kind === 'measured'
            ? measureArtifacts(dir)
            : loadBuildInput(root, {
                artifact: 'dist',
                ...(kind === 'mirror' ? { mapDir: 'private' } : {}),
                ...(kind === 'explicit' ? { map: maps } : {}),
              })
        await expect(task).rejects.toThrow(/exceeds? 256 MiB/)
      } finally {
        blocked.clear()
      }
    },
  )

  it('checks the combined budget of explicit inputs and mirrored maps before opening payloads', async () => {
    const root = await localProject()
    const app = join(root, 'dist', 'app.js')
    await writeFile(app, 'app()')
    const extra = join(root, 'one.map')
    await writeFile(extra, 'x')
    const mirror = join(root, 'private')
    await mkdir(mirror)
    for (let i = 0; i < 4; i++) {
      const path = join(mirror, `${i}.map`)
      await writeFile(path, '')
      await truncate(path, 64 * 1024 * 1024)
      blocked.add(path)
    }
    blocked.add(app)
    blocked.add(extra)
    try {
      await expect(
        loadBuildInput(root, { artifact: 'dist', map: [extra], mapDir: 'private' }),
      ).rejects.toThrow('exceed 256 MiB')
    } finally {
      blocked.clear()
    }
  })

  it('keeps normalized nested paths in a deterministic order with a trailing separator', async () => {
    const root = await localProject()
    const dir = join(root, 'dist')
    await mkdir(join(dir, 'nested', 'a'), { recursive: true })
    await mkdir(join(dir, 'other'))
    for (const name of [
      'z.js',
      'nested/ä.css',
      'nested/a.css',
      'a.js',
      'nested.bak',
      'nested/a/z.css',
      'other/b.js',
    ])
      await writeFile(join(dir, name), name)
    const files = await measureArtifacts(`${dir}/`)
    expect(files.map((f) => f.path)).toEqual([
      'a.js',
      'nested/a/z.css',
      'nested/a.css',
      'nested/ä.css',
      'nested.bak',
      'other/b.js',
      'z.js',
    ])
  })

  it('refuses a second binding of an explicit map in the mirror before opening it', async () => {
    const root = await localProject()
    await mkdir(join(root, 'private'))
    const path = join(root, 'private/app.js.map')
    await writeFile(path, '{}')
    blocked.add(path)
    try {
      await expect(
        loadBuildInput(root, { artifact: 'dist', map: [path], mapDir: 'private' }),
      ).rejects.toThrow('Conflicting source map')
    } finally {
      blocked.clear()
    }
  })

  it('accepts 64 levels and refuses deeper trees', async () => {
    const dir = await scratch()
    const folder = join(dir, ...Array<string>(63).fill('a'))
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, 'a.js'), 'ok')
    await expect(measureArtifacts(dir)).resolves.toHaveLength(1)
    await mkdir(join(folder, 'b'))
    await writeFile(join(folder, 'b', 'b.js'), 'ok')
    await expect(measureArtifacts(dir)).rejects.toThrow('Oversized file tree')
  })

  it('treats a web app manifest as payload and flags malformed build exports', async () => {
    const dir = await localProject()
    await writeFile(
      join(dir, 'dist/manifest.json'),
      JSON.stringify({ name: 'PWA', icons: [{ src: 'icon.png' }] }),
    )
    const { input, assets } = await loadBuildInput(dir, { artifact: 'dist' })
    expect(input.metadata).toEqual([])
    expect((await analyzeMeasuredBuild(input, assets, false)).artifacts[0]?.kind).toBe('asset')
    await writeFile(join(dir, 'invalid.json'), '{')
    await expect(
      loadBuildInput(dir, { artifact: 'dist', metadata: ['invalid.json'] }),
    ).rejects.toThrow('Invalid metadata JSON')
  })
})
