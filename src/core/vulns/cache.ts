/**
 * The OSV client accepts a cache through this interface. The CLI supplies the
 * on-disk implementation, and tests can use an isolated in-memory cache.
 */
export interface VulnCache {
  get(key: string): Promise<string | undefined>
  set(key: string, value: string): Promise<void>
}

export class MemoryCache implements VulnCache {
  private readonly entries = new Map<string, string>()

  get(key: string): Promise<string | undefined> {
    return Promise.resolve(this.entries.get(key))
  }

  set(key: string, value: string): Promise<void> {
    this.entries.set(key, value)
    return Promise.resolve()
  }

  get size(): number {
    return this.entries.size
  }
}

/** A cache that stores nothing, for `--no-cache` runs. */
export const NULL_CACHE: VulnCache = {
  get: () => Promise.resolve(undefined),
  set: () => Promise.resolve(),
}
