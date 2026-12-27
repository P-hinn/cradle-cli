import { createHash } from 'node:crypto'
import { lstat, readFile, realpath } from 'node:fs/promises'
import { join, relative } from 'node:path'
import type { DependencyGraph } from '../../types/index.js'
import { record } from './adapters/common.js'
import { packageIndex, slash } from './identity.js'
import type { BuildAnalysis, BuildIssue, ModuleObservation } from './types.js'

const MAX_FILES = 4096
const MAX_BYTES = 64 * 1024 * 1024
const MAX_FILE = 4 * 1024 * 1024
const MAX_COPIES = 32

function safeParts(path: string) {
  return path.length <= 1024 && path.split('/').every((part) => /^[\w@~-][\w@+~.-]*$/.test(part))
}
function sourcePath(module: string) {
  const parts = module.split('/')
  const last = parts.lastIndexOf('node_modules')
  if (last < 0) return
  const path = parts.slice(last + (parts[last + 1]?.startsWith('@') ? 3 : 2)).join('/')
  if (safeParts(path) && /\.(?:[mc]?[jt]sx?|css|vue|svelte)$/.test(path)) return path
}

interface FileDigest {
  sha256: string
  name?: string
  version?: string
}

/** Optional local comparison. Only explicit npm installations qualify. A
 * positive match requires every competing copy to be available for comparison,
 * have the expected manifest, and exactly one byte-identical source file. */
export async function matchInstalledSources(
  graph: DependencyGraph,
  modules: ModuleObservation[],
  inputs: BuildAnalysis['inputs'],
  issues: BuildIssue[],
) {
  if (
    graph.packageManager !== 'npm' ||
    !modules.some((m) => m.signal === 'mapped' && m.sourceSha256)
  )
    return
  const index = packageIndex(graph)
  const root = await realpath(graph.projectDir)
  const cache = new Map<string, FileDigest | undefined>()
  let remaining = MAX_BYTES
  async function check(path: string, manifest = false): Promise<FileDigest | undefined> {
    if (cache.has(path)) return cache.get(path)
    if (cache.size >= MAX_FILES || !safeParts(path)) return
    cache.set(path, undefined)
    try {
      const file = join(root, path)
      // No symlinks, including intermediate directories, even into another copy.
      if (slash(relative(root, await realpath(file))) !== path) return
      const info = await lstat(file)
      if (!info.isFile() || !info.size || info.size > MAX_FILE || info.size > remaining) return
      remaining -= info.size
      const bytes = await readFile(file)
      const value: FileDigest = { sha256: createHash('sha256').update(bytes).digest('hex') }
      if (manifest) {
        const body: unknown = JSON.parse(bytes.toString('utf8'))
        if (!record(body) || typeof body.name !== 'string' || typeof body.version !== 'string')
          return
        value.name = body.name
        value.version = body.version
      }
      inputs.push({ path, provider: 'installation', sha256: value.sha256 })
      cache.set(path, value)
      return value
    } catch {
      return
    }
  }

  for (const entry of modules) {
    if (entry.signal !== 'mapped' || !entry.sourceSha256) continue
    const path = sourcePath(entry.module)
    if (!path) continue
    const match = index.matchNormalized(entry.module)
    if (!match || (match.reason && match.reason !== 'ambiguous-installation')) continue
    const candidates = index.named(match.name).candidates
    if (candidates.length < 2 || candidates.length > MAX_COPIES) continue
    const digests = []
    for (const c of candidates) {
      if (c.workspace || !safeParts(c.location) || !c.location.split('/').includes('node_modules'))
        break
      const manifest = await check(`${c.location}/package.json`, true)
      if (!manifest || manifest.name !== c.name || manifest.version !== c.version) break
      const file = `${c.location}/${path}`
      const hash = await check(file)
      if (!hash) break
      digests.push({ file, sha256: hash.sha256, c })
    }
    const matches = digests.filter((d) => d.sha256 === entry.sourceSha256)
    const only = matches[0]
    if (digests.length !== candidates.length || matches.length !== 1 || !only) {
      entry.detail += ' Local source comparison was incomplete or not unique.'
      continue
    }
    entry.matchedSource = only.file
    if (!match.candidates.includes(only.c)) {
      entry.sourceConflict = `The embedded source for ${entry.module} matches only ${only.file} (${only.c.name}@${only.c.version}). The path points to a different installation.`
      issues.push({
        code: 'source-version-conflict',
        origin: entry.origin,
        detail: entry.sourceConflict,
      })
      continue
    }
    if (entry.module !== only.file) {
      entry.sourceModule = entry.module
      entry.module = only.file
      entry.reliability = 'moderate'
    }
    entry.detail += ` Embedded bytes match only ${only.file} among ${digests.length} local copies.`
  }
}
