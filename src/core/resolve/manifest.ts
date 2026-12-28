import { realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { mapLimited } from '../concurrency.js'
import { CradleError } from '../errors.js'
import { parseJson } from '../json.js'
import { readTextFile } from '../utf8.js'
import type { RootManifest } from './graph.js'

export function isMapping(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Dependency ranges in manifests, Yarn and pnpm snapshots are strings. */
export function validRanges(ranges: unknown) {
  return (
    ranges === undefined ||
    (isMapping(ranges) && Object.values(ranges).every((range) => typeof range === 'string'))
  )
}

/** Check the identity and dependency fields used by our resolvers. */
export function isManifest(value: unknown): value is RootManifest {
  if (!isMapping(value)) return false
  const m = value as RootManifest
  if (m.name !== undefined && typeof m.name !== 'string') return false
  if (m.version !== undefined && typeof m.version !== 'string') return false
  for (const ranges of [
    m.dependencies,
    m.devDependencies,
    m.optionalDependencies,
    m.peerDependencies,
  ]) {
    if (!validRanges(ranges)) return false
  }
  return true
}

/** Internal input boundary for analysis. Resolution and evidence must
 * describe the same file generation, including workspace declarations. */
export interface ResolutionFiles {
  manifest: RootManifest
  lockfile: string
  raw: string
  member: (projectDir: string, location: string) => Promise<RootManifest | undefined>
}

/** Read independent files concurrently, then process declarations and
 * missing-member diagnostics in the project's original traversal order. */
export async function readMembers(
  projectDir: string,
  locations: Iterable<string>,
  read?: ResolutionFiles['member'],
) {
  const load = read ? (location: string) => read(projectDir, location) : memberFiles(projectDir)
  // An importer and a file: installation can name the same directory as
  // "local" and "./local". Both need the same generation of its manifest.
  const pending = new Map<string, Promise<RootManifest | undefined>>()
  const entries = await mapLimited([...locations], 16, async (location) => {
    const key = resolve(projectDir, location)
    let task = pending.get(key)
    if (!task) {
      task = load(location)
      pending.set(key, task)
    }
    return [location, await task] as const
  })
  return new Map(entries)
}

/** Read the project's own package.json. */
export async function readManifest(projectDir: string): Promise<RootManifest> {
  return projectManifest(projectDir)
}

export async function projectManifest(projectDir: string, raw?: string): Promise<RootManifest> {
  const path = join(projectDir, 'package.json')
  try {
    const manifest: unknown = parseJson(raw ?? (await readTextFile(path)), path)
    if (!isManifest(manifest)) throw new Error('Invalid package identity or dependency fields.')
    return manifest
  } catch (cause) {
    if (cause instanceof CradleError) throw cause
    throw new CradleError(
      `Could not read ${path}`,
      'Run cradle from the root of the project you want to scan.',
      { cause },
    )
  }
}

/** Local member paths are supplied by the lockfile. Resolve symlinks before
 * trusting a manifest to describe a member of this repository. */
export function memberFiles(projectDir: string, physicalRoot?: string) {
  const root = resolve(projectDir)
  let anchor: string | Promise<string> | undefined = physicalRoot
  const inside = (base: string, path: string) => {
    const rel = relative(base, path)
    return rel !== '' && !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`)
  }
  return async (location: string, load?: () => Promise<string>) => {
    const dir = resolve(root, location)
    if (!inside(root, dir)) return undefined
    try {
      anchor ??= realpath(root)
      const [base, file] = await Promise.all([anchor, realpath(join(dir, 'package.json'))])
      if (!inside(base, file)) return undefined
      const manifest: unknown = parseJson(load ? await load() : await readTextFile(file), file)
      if (!isManifest(manifest) || !manifest.name?.trim()) return undefined
      return manifest
    } catch (error) {
      if (error instanceof CradleError) throw error
      return undefined
    }
  }
}
