import { describe, expect, it } from 'vitest'
import { CradleError } from '../../src/core/errors.js'
import { MemoryCache, NULL_CACHE } from '../../src/core/vulns/cache.js'
import { queryOsv } from '../../src/core/vulns/osv.js'
import { fakeOsv } from '../support/osv.js'

const PACKAGES = [
  { name: 'lodash', version: '4.17.15' },
  { name: 'minimist', version: '1.2.0' },
]

const noSleep = () => Promise.resolve()

describe('queryOsv', () => {
  it('refuses malformed UTF-8 even when replacement would produce valid JSON', async () => {
    const body = Buffer.concat([
      Buffer.from('{"results":[{},{}],"note":"'),
      Buffer.of(0xff),
      Buffer.from('"}'),
    ])
    await expect(
      queryOsv(PACKAGES, { fetch: async () => new Response(body), cache: NULL_CACHE }),
    ).rejects.toThrow('OSV returned invalid JSON')
  })

  it.each([
    { batchSize: Infinity },
    { batchSize: 1001.1 },
    { batchSize: 0 },
    { concurrency: 0.1 },
    { maxRetries: -1 },
    { maxRetries: Infinity },
  ])('rejects invalid limits before making a request (%j)', async (overrides) => {
    const server = fakeOsv()
    await expect(
      queryOsv(PACKAGES, { fetch: server.fetch, cache: NULL_CACHE, ...overrides }),
    ).rejects.toThrow('Invalid OSV')
    expect(server.calls).toEqual([])
  })

  it('respects an immediate retry with the default timer', async () => {
    const server = fakeOsv({ failWith: [429] })
    const result = await queryOsv(PACKAGES, { fetch: server.fetch, cache: NULL_CACHE })
    expect(server.osvCalls.filter((url) => url.endsWith('querybatch'))).toHaveLength(2)
    expect(result.byPackage.size).toBe(2)
  })

  it('resolves advisories for the packages that have them', async () => {
    const osv = fakeOsv()
    const result = await queryOsv(PACKAGES, { fetch: osv.fetch, cache: NULL_CACHE })

    expect([...result.byPackage.keys()].sort()).toEqual(['lodash@4.17.15', 'minimist@1.2.0'])
    expect(result.byPackage.get('lodash@4.17.15')?.map((v) => v.id)).toContain(
      'GHSA-p6mc-m468-83gw',
    )
  })

  it('asks about each name@version once, however often it appears in the tree', async () => {
    const osv = fakeOsv()
    await queryOsv([...PACKAGES, ...PACKAGES, ...PACKAGES], {
      fetch: osv.fetch,
      cache: NULL_CACHE,
    })
    const [batch] = osv.batchBodies as { queries: unknown[] }[]
    expect(batch?.queries).toHaveLength(2)
  })

  it('splits into batches of at most the configured size', async () => {
    const many = Array.from({ length: 5 }, (_, i) => ({ name: `pkg-${i}`, version: '1.0.0' }))
    const osv = fakeOsv()
    await queryOsv(many, { fetch: osv.fetch, cache: NULL_CACHE, batchSize: 2 })

    const batches = osv.calls.filter((url) => url.endsWith('/querybatch'))
    expect(batches).toHaveLength(3)
    expect((osv.batchBodies as { queries: unknown[] }[]).map((b) => b.queries.length)).toEqual([
      2, 2, 1,
    ])
  })

  it('sends the npm ecosystem and the exact resolved version', async () => {
    const osv = fakeOsv()
    await queryOsv([{ name: '@acme/ui', version: '0.4.2' }], {
      fetch: osv.fetch,
      cache: NULL_CACHE,
    })
    expect(osv.batchBodies[0]).toEqual({
      queries: [{ package: { name: '@acme/ui', ecosystem: 'npm' }, version: '0.4.2' }],
    })
  })

  it('serves advisory details from the cache on a second run', async () => {
    const cache = new MemoryCache()
    const first = fakeOsv()
    const cold = await queryOsv(PACKAGES, { fetch: first.fetch, cache })
    expect(cold.cacheHits).toBe(0)
    expect(cache.size).toBe(8)

    const second = fakeOsv()
    const warm = await queryOsv(PACKAGES, { fetch: second.fetch, cache })
    expect(warm.cacheHits).toBe(8)
    // Only the batch call goes out; the eight detail requests are served locally.
    expect(second.calls).toHaveLength(1)
    expect(warm.byPackage).toEqual(cold.byPackage)
  })

  it('keys the cache on the advisory timestamp, so an updated advisory refetches', async () => {
    const cache = new MemoryCache()
    await queryOsv(PACKAGES, { fetch: fakeOsv().fetch, cache })

    // Same ids, newer modified stamps.
    const moved = fakeOsv({
      batchResponse: {
        results: [{ vulns: [{ id: 'GHSA-p6mc-m468-83gw', modified: '2099-01-01T00:00:00Z' }] }, {}],
      },
    })
    const result = await queryOsv(PACKAGES, { fetch: moved.fetch, cache })
    expect(result.cacheHits).toBe(0)
    expect(moved.calls.filter((u) => u.includes('/vulns/'))).toHaveLength(1)
  })

  it('retries a 429 and then succeeds', async () => {
    const osv = fakeOsv({ failWith: [429, 429] })
    const result = await queryOsv(PACKAGES, {
      fetch: osv.fetch,
      cache: NULL_CACHE,
      sleep: noSleep,
    })
    expect(result.byPackage.size).toBe(2)
  })

  it('retries a network error and then succeeds', async () => {
    const osv = fakeOsv({ networkErrors: 2 })
    const result = await queryOsv(PACKAGES, {
      fetch: osv.fetch,
      cache: NULL_CACHE,
      sleep: noSleep,
    })
    expect(result.byPackage.size).toBe(2)
  })

  it('gives up with an actionable message when OSV stays unreachable', async () => {
    const osv = fakeOsv({ networkErrors: 99 })
    const error = await queryOsv(PACKAGES, {
      fetch: osv.fetch,
      cache: NULL_CACHE,
      sleep: noSleep,
      maxRetries: 2,
    }).catch((e: unknown) => e)

    expect(error).toBeInstanceOf(CradleError)
    expect((error as CradleError).hint).toContain('--offline')
  })

  it('does not retry a 4xx that is our own fault', async () => {
    const osv = fakeOsv({ failWith: [400] })
    const error = await queryOsv(PACKAGES, {
      fetch: osv.fetch,
      cache: NULL_CACHE,
      sleep: noSleep,
    }).catch((e: unknown) => e)

    expect(error).toBeInstanceOf(CradleError)
    expect((error as CradleError).message).toContain('HTTP 400')
    expect(osv.calls).toHaveLength(1)
  })

  it('drops withdrawn advisories', async () => {
    const osv = fakeOsv({
      batchResponse: { results: [{ vulns: [{ id: 'withdrawn', modified: 'x' }] }] },
    })
    const withdrawn = {
      ...osv,
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input)
        if (url.endsWith('/querybatch')) return osv.fetch(input, init)
        return Response.json({ id: 'withdrawn', withdrawn: '2026-01-01T00:00:00Z' })
      }) as typeof globalThis.fetch,
    }
    const result = await queryOsv([{ name: 'x', version: '1.0.0' }], {
      fetch: withdrawn.fetch,
      cache: NULL_CACHE,
    })
    expect(result.byPackage.size).toBe(0)
  })

  it('makes no request at all for an empty tree', async () => {
    const osv = fakeOsv()
    const result = await queryOsv([], { fetch: osv.fetch, cache: NULL_CACHE })
    expect(osv.calls).toEqual([])
    expect(result.byPackage.size).toBe(0)
  })
})

describe('OSV paging and incomplete data', () => {
  it('only requests more pages for affected queries and deduplicates overlapping results', async () => {
    const bodies: unknown[] = []
    const fetch: typeof globalThis.fetch = async (input, init) => {
      if (!String(input).endsWith('/querybatch'))
        return Response.json({ id: String(input).split('/').pop() })
      bodies.push(JSON.parse(String(init?.body)))
      return Response.json({
        results:
          bodies.length === 1
            ? [{}, { vulns: [{ id: 'one' }], next_page_token: 'next' }]
            : [{ vulns: [{ id: 'one' }, { id: 'two' }] }],
      })
    }
    const result = await queryOsv(PACKAGES, { fetch, cache: NULL_CACHE })
    expect(bodies[1]).toEqual({
      queries: [
        { package: { name: 'minimist', ecosystem: 'npm' }, version: '1.2.0', page_token: 'next' },
      ],
    })
    expect(result.byPackage.get('minimist@1.2.0')?.map((v) => v.id)).toEqual(['one', 'two'])
    expect(result.requests).toBe(4)
  })
  it.each([
    {},
    { results: [{}] },
    { results: [null, {}] },
    { results: [{ vulns: [{}] }, {}] },
    { results: [{ next_page_token: 'again' }, {}] },
  ])('rejects malformed or partial results %j', async (batchResponse) => {
    await expect(
      queryOsv(PACKAGES, { fetch: fakeOsv({ batchResponse }).fetch, cache: NULL_CACHE }),
    ).rejects.toThrow('incomplete')
  })
  it('refuses a response that repeats a page token', async () => {
    const server = fakeOsv({ batchResponse: { results: [{ next_page_token: 'again' }] } })
    await expect(
      queryOsv(PACKAGES.slice(0, 1), { fetch: server.fetch, cache: NULL_CACHE }),
    ).rejects.toThrow('incomplete')
    expect(server.calls).toHaveLength(2)
  })
  it('does not trust details for another advisory', async () => {
    const fetch: typeof globalThis.fetch = async (input) =>
      Response.json(
        String(input).endsWith('/querybatch')
          ? { results: [{ vulns: [{ id: 'wanted' }] }, {}] }
          : { id: 'another' },
      )
    await expect(queryOsv(PACKAGES, { fetch, cache: NULL_CACHE })).rejects.toThrow('incomplete')
  })
})

describe('OSV detail integrity', () => {
  const batch = { results: [{ vulns: [{ id: 'one', modified: '2026-07-12T00:00:00Z' }] }, {}] }
  const key = 'osv/v1/one@2026-07-12T00:00:00Z'
  function server(detail: unknown): typeof globalThis.fetch {
    return async (input) => Response.json(String(input).endsWith('/querybatch') ? batch : detail)
  }
  it.each([
    { withdrawn: null },
    { withdrawn: false },
    { withdrawn: '' },
    { withdrawn: 'yesterday' },
    { withdrawn: '2026-02-31T12:15:30Z' },
    { severity: [{ type: 'CVSS_V3', score: 7.8 }] },
    { affected: [null] },
    { affected: [{ severity: [{}] }] },
    { affected: [{ package: 'minimist' }] },
    { affected: [{ package: { name: 42, ecosystem: 'npm' } }] },
    { affected: [{ versions: '1.0.0' }] },
    { affected: [{ versions: [null] }] },
    { affected: [{ ranges: [{ type: 42, events: [{ introduced: '0' }] }] }] },
    { affected: [{ ranges: [{ type: 'SEMVER', events: [{ introduced: 0 }] }] }] },
    {
      affected: [
        { ranges: [{ type: 'SEMVER', events: [{ fixed: '2.0.0', introduced: '1.0.0' }] }] },
      ],
    },
    { affected: [{ ranges: [{ type: 'SEMVER', events: [{ limit: false }] }] }] },
    { affected: [{ ranges: [{ events: { fixed: '2.0.0' } }] }] },
    { affected: [{ ranges: [{ events: [{ fixed: 42 }] }] }] },
    { aliases: 'CVE-2026-1234' },
    { aliases: [null] },
    { references: [{ url: 0 }] },
    { summary: {} },
    { details: [] },
  ])('never treats malformed fields as a clean or cacheable response (%j)', async (bad) => {
    const cache = new MemoryCache()
    await expect(
      queryOsv(PACKAGES, { cache, fetch: server({ id: 'one', ...bad }) }),
    ).rejects.toThrow('incomplete')
    expect(cache.size).toBe(0)
    await cache.set(key, JSON.stringify({ id: 'one', ...bad }))
    const result = await queryOsv(PACKAGES, {
      cache,
      fetch: server({ id: 'one', summary: 'fresh' }),
    })
    expect(result.cacheHits).toBe(0)
    expect(result.byPackage.get('lodash@4.17.15')).toEqual([{ id: 'one', summary: 'fresh' }])
    expect(JSON.parse((await cache.get(key)) ?? '{}')).toEqual({ id: 'one', summary: 'fresh' })
  })
  it('refetches cached details with a shadowed advisory field', async () => {
    const cache = new MemoryCache()
    await cache.set(key, '{"id":"other","id":"one","summary":"stale"}')
    const result = await queryOsv(PACKAGES, {
      cache,
      fetch: server({ id: 'one', summary: 'fresh' }),
    })
    expect(result.cacheHits).toBe(0)
    expect(result.byPackage.get('lodash@4.17.15')).toEqual([{ id: 'one', summary: 'fresh' }])
  })
  it('does not serve stale advisory details without a batch modification stamp', async () => {
    const cache = new MemoryCache()
    let active = false
    const fetch: typeof globalThis.fetch = async (input) =>
      Response.json(
        String(input).endsWith('/querybatch')
          ? { results: [{ vulns: [{ id: 'one' }] }, {}] }
          : active
            ? { id: 'one' }
            : { id: 'one', withdrawn: '2026-01-01T10:00:00.002Z' },
      )
    expect((await queryOsv(PACKAGES, { cache, fetch })).byPackage.size).toBe(0)
    active = true
    const fresh = await queryOsv(PACKAGES, { cache, fetch })
    expect(fresh.cacheHits).toBe(0)
    expect(fresh.byPackage.size).toBe(1)
  })
  it('reports unparseable JSON as an OSV input error', async () => {
    const fetch = async () => new Response('not json')
    await expect(queryOsv(PACKAGES, { fetch, cache: NULL_CACHE })).rejects.toThrow(CradleError)
  })
  it('refetches an older cached revision even when the advisory ID agrees', async () => {
    const cache = new MemoryCache()
    await cache.set(
      key,
      JSON.stringify({
        id: 'one',
        modified: '2026-03-01T10:00:00Z',
        withdrawn: '2026-03-01T10:00:00Z',
      }),
    )
    const fresh = await queryOsv(PACKAGES, {
      cache,
      fetch: server({ id: 'one', modified: '2026-07-12T00:00:00.000000Z' }),
    })
    expect(fresh.byPackage.size).toBe(1)
    expect(fresh.cacheHits).toBe(0)
    const next = await queryOsv(PACKAGES, { cache, fetch: server(null) })
    expect(next.cacheHits).toBe(1)
  })

  it('does not trust one timestamp when different batches disagree', async () => {
    const cache = new MemoryCache()
    await cache.set(key, JSON.stringify({ id: 'one', withdrawn: '2026-02-01T00:00:00Z' }))
    const fetch: typeof globalThis.fetch = async (input) =>
      Response.json(
        String(input).endsWith('/querybatch')
          ? {
              results: [
                { vulns: [{ id: 'one', modified: '2026-05-01T09:00:00Z' }] },
                batch.results[0],
              ],
            }
          : { id: 'one' },
      )
    const fresh = await queryOsv(PACKAGES, { cache, fetch })
    expect(fresh.byPackage.size).toBe(2)
    expect(fresh.cacheHits).toBe(0)
  })
})
