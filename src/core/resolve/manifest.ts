import { readFile, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { CradleError } from '../errors.js'
import type { RootManifest } from './graph.js'

/** Read the project's own package.json. */
export async function readManifest(projectDir: string): Promise<RootManifest> {
  const path = join(projectDir, 'package.json')
  try {
    return JSON.parse(await readFile(path, 'utf8')) as RootManifest
  } catch (cause) {
    throw new CradleError(
      `Could not read ${path}`,
      'Run cradle from the root of the project you want to scan.',
      { cause },
    )
  }
}

/** Local member paths are supplied by the lockfile. Resolve symlinks before
 * trusting a manifest to describe a member of this repository. */
export async function readMemberManifest(
  projectDir: string,
  location: string,
): Promise<RootManifest | undefined> {
  const root = resolve(projectDir)
  const inside = (base: string, path: string) => {
    const rel = relative(base, path)
    return rel !== '' && !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`)
  }
  const dir = resolve(root, location)
  if (!inside(root, dir)) return undefined
  try {
    const [base, file] = await Promise.all([realpath(root), realpath(join(dir, 'package.json'))])
    if (!inside(base, file)) return undefined
    const manifest = JSON.parse(await readFile(file, 'utf8')) as RootManifest
    if (typeof manifest?.name !== 'string' || !manifest.name.trim()) return undefined
    if (manifest.version !== undefined && typeof manifest.version !== 'string') return undefined
    return manifest
  } catch {
    return undefined
  }
}
