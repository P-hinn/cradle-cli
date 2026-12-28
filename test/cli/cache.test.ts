import {
  link,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cacheDirFor, FileCache, projectCache } from '../../src/cli/cache.js'
import { main } from '../../src/cli/main.js'
import { fixture } from '../support/fixtures.js'
import { fakeOsv } from '../support/osv.js'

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
  it('disables an implicit cache under a linked project directory', async () => {
    const root = await temp()
    const elsewhere = await temp()
    await mkdir(join(root, 'node_modules'))
    await symlink(elsewhere, join(root, 'node_modules', '.cache'), 'junction')
    const cache = await projectCache(root)
    await cache.set('id', 'unused')
    expect(await cache.get('id')).toBeUndefined()
    expect(await readdir(elsewhere)).toEqual([])
  })

  it('updates a cache entry without truncating links to the old value', async () => {
    const root = await temp()
    const cache = new FileCache(root)
    await cache.set('id', 'first')
    const files = (await readdir(root, { recursive: true })).filter((f) => f.endsWith('.json'))
    const file = files[0]
    if (!file) throw new Error('Missing cache entry')
    const archive = join(root, 'archive')
    await link(join(root, file), archive)
    await cache.set('id', 'second')
    expect(await cache.get('id')).toBe('second')
    expect(await readFile(archive, 'utf8')).toBe('first')
  })

  it('treats a linked cache bucket as unavailable', async () => {
    const root = await temp()
    const cache = new FileCache(root)
    await cache.set('id', 'first')
    const bucket = (await readdir(root))[0]
    if (!bucket) throw new Error('Missing cache directory')
    const outside = join(await temp(), 'archive')
    await rename(join(root, bucket), outside)
    await symlink(outside, join(root, bucket), 'junction')
    await cache.set('id', 'second')
    expect(await cache.get('id')).toBeUndefined()
    const file = (await readdir(outside))[0]
    if (!file) throw new Error('Missing original cache entry')
    expect(await readFile(join(outside, file), 'utf8')).toBe('first')
  })

  it('shares compact registry facts across CLI runs and bypasses them with --no-cache', async () => {
    process.env.CRADLE_CACHE_DIR = await temp()
    const output = await temp()
    const server = fakeOsv()
    const calls: string[] = []
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const url = new URL(String(input))
      if (url.hostname !== 'registry.npmjs.org') return server.fetch(input, init)
      calls.push(url.href)
      const [name, version] = url.pathname.slice(1).split('/')
      return Response.json(
        version ? { name, version } : { name, time: { '1.0.0': '2026-03-01T10:12:34Z' } },
      )
    }
    const sink = new Writable({
      write(_chunk, _encoding, done) {
        done()
      },
    })
    async function scan(day: string, ...flags: string[]) {
      calls.length = 0
      const code = await main(
        ['scan', fixture('npm-vulnerable'), '--output-dir', output, ...flags],
        sink,
        sink,
        { fetch, now: () => new Date(day) },
      )
      expect(code).toBe(0)
      return calls.length
    }
    expect(await scan('2026-07-12T23:15:00Z')).toBe(4)
    expect(await scan('2026-07-12T23:45:00Z')).toBe(0)
    expect(await scan('2026-07-13T00:01:00Z', '--no-cache')).toBe(4)
    expect(await scan('2026-07-13T00:02:00Z')).toBe(4)
    expect(await scan('2026-07-13T00:03:00Z')).toBe(0)
    const html = await readFile(join(output, 'report.html'), 'utf8')
    expect(html).toContain('Deprecation checked for 2 of 2 external installations')
    expect(html).toContain('release dates for the direct dependencies only (2 of 2)')
  })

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
