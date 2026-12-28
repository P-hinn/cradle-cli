import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, mkdir } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { readTextFile } from '../core/utf8.js'
import { NULL_CACHE, type VulnCache } from '../core/vulns/cache.js'
import { checkLocalDirectory, writeText } from './output.js'

/**
 * Where advisory details are cached between runs.
 *
 * `node_modules/.cache` is the conventional spot and is already ignored by every
 * npm project, but it does not exist before an install and is ambiguous in a
 * monorepo — so there is a fallback, and an override for CI images that mount a
 * cache elsewhere (SPEC.md §5e).
 */
export function cacheDirFor(projectDir: string): string {
  const override = process.env.CRADLE_CACHE_DIR
  if (override !== undefined && override !== '') return override

  const nodeModules = join(projectDir, 'node_modules')
  if (existsSync(nodeModules)) return join(nodeModules, '.cache', 'cradle')

  const xdg = process.env.XDG_CACHE_HOME
  if (xdg !== undefined && xdg !== '') return join(xdg, 'cradle')

  const home = homedir()
  return home === '' ? join(tmpdir(), 'cradle-cache') : join(home, '.cache', 'cradle')
}

/** A project-supplied link must not redirect an implicit cache directory.
 * Explicit cache roots can be mounted separately in CI. */
export async function projectCache(projectDir: string): Promise<VulnCache> {
  const root = cacheDirFor(projectDir)
  if (
    !process.env.CRADLE_CACHE_DIR &&
    root === join(projectDir, 'node_modules', '.cache', 'cradle')
  ) {
    try {
      await checkLocalDirectory(projectDir, root)
    } catch {
      return NULL_CACHE
    }
  }
  return new FileCache(root)
}

export class FileCache implements VulnCache {
  constructor(private readonly root: string) {}

  async get(key: string): Promise<string | undefined> {
    try {
      const path = this.pathFor(key)
      if (!(await lstat(dirname(path))).isDirectory() || !(await lstat(path)).isFile()) return
      return await readTextFile(path)
    } catch {
      // A missing or unreadable entry is a cache miss, never a failure.
      return undefined
    }
  }

  async set(key: string, value: string): Promise<void> {
    const path = this.pathFor(key)
    try {
      await mkdir(dirname(path), { recursive: true })
      if (!(await lstat(dirname(path))).isDirectory()) return
      await writeText(path, value)
    } catch {
      // A cache we cannot write to must not break the scan — a read-only
      // filesystem is a perfectly normal CI setup.
    }
  }

  private pathFor(key: string): string {
    // A single EPSS batch can exceed filesystem name limits. A fixed length
    // also avoids collisions from replacing punctuation in arbitrary keys.
    const digest = createHash('sha256').update(key).digest('hex')
    return join(this.root, digest.slice(0, 2), `${digest}.json`)
  }
}
