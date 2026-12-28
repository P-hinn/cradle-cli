import { setImmediate } from 'node:timers/promises'
import { describe, expect, it } from 'vitest'
import { mapLimited } from '../src/core/concurrency.js'
import { readMembers } from '../src/core/resolve/manifest.js'

describe('bounded parallel work', () => {
  it('keeps manifest order and shares in-flight reads for equivalent locations', async () => {
    const keys = Array.from({ length: 64 }, (_, i) => `packages/member-${i}`)
    keys.splice(1, 0, './packages/member-0')
    const reads: string[] = []
    let active = 0
    let peak = 0
    const records = await readMembers('.', keys, async (_dir, location) => {
      reads.push(location)
      peak = Math.max(peak, ++active)
      if (location === keys[0]) await setImmediate()
      await setImmediate()
      active--
      if (location.endsWith('-7')) return undefined
      return { name: location }
    })
    expect(peak).toBeGreaterThan(1)
    expect(peak).toBeLessThanOrEqual(16)
    expect(active).toBe(0)
    expect(reads).toHaveLength(64)
    expect([...records.keys()]).toEqual(keys)
    expect(records.get('./packages/member-0')).toBe(records.get('packages/member-0'))
    expect(records.get('packages/member-7')).toBeUndefined()
    expect(records.get('packages/member-63')?.name).toBe('packages/member-63')
  })

  it.each([0, -1, 0.1, NaN, Infinity])(
    'rejects invalid limit %s even for an empty batch',
    async (limit) => {
      await expect(mapLimited([], limit, async (x) => x)).rejects.toThrow('concurrency')
    },
  )

  it('handles undefined items and preserves order across batches', async () => {
    let peak = 0
    let active = 0
    const values = [3, undefined, 1, 7, 5, 0, 9]
    const results = await mapLimited(values, 2, async (value) => {
      active++
      peak = Math.max(active, peak)
      if (value) await setImmediate()
      active--
      return value ?? 42
    })
    expect(peak).toBe(2)
    expect(active).toBe(0)
    expect(results).toEqual([3, 42, 1, 7, 5, 0, 9])
  })

  it('stops scheduling on error and lets in-flight work finish before rejecting', async () => {
    const started: number[] = []
    const finished: number[] = []
    const task = mapLimited([0, 1, 2, 3, 4], 2, async (id) => {
      started.push(id)
      if (!id) throw new Error('first failure')
      await setImmediate()
      finished.push(id)
    })
    await expect(task).rejects.toThrow('first failure')
    expect(finished).toEqual([1])
    await setImmediate()
    expect(started).toEqual([0, 1])
  })

  it('keeps the first observed error even if another task fails during cleanup', async () => {
    await expect(
      mapLimited([1, 2], 2, async (id) => {
        if (id === 1) await setImmediate()
        throw new Error(`worker ${id}`)
      }),
    ).rejects.toThrow('worker 2')
  })
})
