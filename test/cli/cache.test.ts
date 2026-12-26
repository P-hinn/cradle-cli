import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cacheDirFor, FileCache } from '../../src/cli/cache.js'

const created: string[] = []
async function temp(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'cradle-cache-'))
  created.push(dir)
  return dir
}

const savedEnv = { ...process.env }
beforeEach(() => {
  process.env.CRADLE_CACHE_DIR = undefined
  process.env.CRADLE_CACHE_DIR = ''
})
afterEach(async () => {
  process.env = { ...savedEnv }
  await Promise.all(created.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('cacheDirFor', () => {
  it('honours an explicit override, for CI images that mount a cache', async () => {
    process.env.CRADLE_CACHE_DIR = '/mnt/cache'
    expect(cacheDirFor(await temp())).toBe('/mnt/cache')
  })

  it('uses node_modules/.cache when the project is installed', async () => {
    // Built here rather than read off a fixture: fixture node_modules are not
    // committed, so a fixture-based assertion would only hold on a machine that
    // had run npm install.
    const project = await temp()
    await mkdir(join(project, 'node_modules'), { recursive: true })
    expect(cacheDirFor(project)).toBe(join(project, 'node_modules', '.cache', 'cradle'))
  })

  it('falls back outside the project when node_modules is absent', async () => {
    process.env.XDG_CACHE_HOME = '/xdg'
    expect(cacheDirFor(await temp())).toBe(join('/xdg', 'cradle'))
  })
})

describe('FileCache', () => {
  it('round-trips a value', async () => {
    const cache = new FileCache(await temp())
    expect(await cache.get('osv/v1/GHSA-x@2026-01-01T00:00:00Z')).toBeUndefined()
    await cache.set('osv/v1/GHSA-x@2026-01-01T00:00:00Z', '{"id":"GHSA-x"}')
    expect(await cache.get('osv/v1/GHSA-x@2026-01-01T00:00:00Z')).toBe('{"id":"GHSA-x"}')
  })

  it('keeps a key from escaping the cache directory', async () => {
    const root = await temp()
    const cache = new FileCache(root)
    await cache.set('../../escaped', 'nope')
    // The traversal is neutralised, so the value lands inside the cache root.
    expect(await cache.get('../../escaped')).toBe('nope')
  })

  it('treats an unwritable cache as a miss rather than an error', async () => {
    const root = await temp()
    const blocked = join(root, 'file')
    await writeFile(blocked, 'not a directory')
    const cache = new FileCache(join(blocked, 'under-a-file'))

    // A read-only or impossible cache path is a normal CI situation; it must
    // never break the scan.
    await expect(cache.set('k', 'v')).resolves.toBeUndefined()
    await expect(cache.get('k')).resolves.toBeUndefined()
  })
})

it('caches full EPSS batches and keeps punctuation-distinct keys apart', async () => {
  const cache = new FileCache(await temp())
  const batch = Array.from({ length: 100 }, (_, i) => `CVE-2026-${i}`).join(',')
  await cache.set(batch, 'batch')
  await cache.set('id?x', 'one')
  await cache.set('id:x', 'two')
  expect(await cache.get(batch)).toBe('batch')
  expect(await cache.get('id?x')).toBe('one')
  expect(await cache.get('id:x')).toBe('two')
})
