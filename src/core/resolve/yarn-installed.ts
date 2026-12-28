import { createHash } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { parse } from 'yaml'
import { mapLimited } from '../concurrency.js'
import { parseJson } from '../json.js'
import { readSizedFile } from '../read-file.js'
import { readUtf8 } from '../utf8.js'
import type { RawPackage } from './graph.js'
import { isManifest, isMapping } from './manifest.js'
import type { YarnEntry } from './yarn.js'

const state = 'node_modules/.yarn-state.yml'
const limit = 4 * 1024 * 1024
type Budget = { remaining: number }

/** Installation data is optional. Reject links (even into another local
 * copy), special files and partial reads. Never load a PnP hook. */
async function readFile(root: string, path: string, budget: Budget) {
  const file = join(root, path)
  try {
    if ((await realpath(file)) !== file) return
    const info = await lstat(file)
    if (!info.isFile() || !info.size || info.size > limit) return
    budget.remaining -= info.size
    if (budget.remaining < 0) return
    const bytes = await readSizedFile(file, info.size)
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    return { text: readUtf8(bytes, path), evidence: { path, sha256 } }
  } catch {
    return
  }
}

function locations(text: string) {
  try {
    const data: unknown = parse(text, { logLevel: 'silent', maxAliasCount: 0 })
    if (!isMapping(data) || !isMapping(data.__metadata) || data.__metadata.version !== 1) return
    const paths = new Map<string, string[]>()
    const seen = new Set<string>()
    for (const [locator, row] of Object.entries(data)) {
      if (locator === '__metadata') continue
      if (!isMapping(row) || !Array.isArray(row.locations)) return
      for (const path of row.locations) {
        if (typeof path !== 'string' || seen.has(path)) return
        seen.add(path)
      }
      paths.set(locator, row.locations)
    }
    return paths
  } catch {
    return
  }
}

function validSlot(path: string, name: string) {
  return (
    path.length <= 1024 &&
    path.split('/').every((part) => /^[\w@~-][\w@+~.-]*$/.test(part)) &&
    `/${path}`.endsWith(`/node_modules/${name}`)
  )
}

async function manifestAt(root: string, path: string, budget: Budget) {
  const file = await readFile(root, `${path}/package.json`, budget)
  if (!file) return
  try {
    const manifest: unknown = parseJson(file.text)
    if (isManifest(manifest) && manifest.name && manifest.version)
      return { manifest, evidence: file.evidence }
  } catch {
    return
  }
}

/** A file: resolution records the installation name, which may be an
 * alias. Verify the entire locator (including hash and issuer), all slots
 * and the original directory before assigning any installed path or name.
 * The lockfile version remains authoritative for the copy. */
export async function yarnCopies(
  projectDir: string,
  bindings: Map<
    YarnEntry,
    Pick<RawPackage, 'localDirectory' | 'localLinks' | 'memberManifest' | 'installationFiles'>
  >,
) {
  const copies = [...bindings].filter(
    ([entry, b]) => b.localDirectory && entry.resolution?.startsWith(`${entry.name}@file:`),
  )
  if (!copies.length) return
  const root = await realpath(projectDir).catch(() => undefined)
  if (!root) return
  const budget = { remaining: 64 * 1024 * 1024 }
  const file = await readFile(root, state, budget)
  if (!file) return
  const byLocator = locations(file.text)
  if (!byLocator) return
  const pending = new Map<YarnEntry, string[]>()
  const directories = new Set<string>()
  for (const [entry, { localDirectory }] of copies) {
    const slots = byLocator.get(entry.resolution ?? '')
    if (!localDirectory || !slots?.length || slots.some((path) => !validSlot(path, entry.name)))
      continue
    const paths = [localDirectory, ...slots.toSorted()]
    pending.set(entry, paths)
    for (const path of paths) directories.add(path)
    if (directories.size > 4096) return
  }
  const manifests = new Map(
    await mapLimited(
      [...directories],
      16,
      async (path) => [path, await manifestAt(root, path, budget)] as const,
    ),
  )
  // Ignore the entire optional input set on overflow. A result must not
  // depend on which file happened to finish reading first.
  if (budget.remaining < 0) return
  for (const [entry, paths] of pending) {
    const binding = bindings.get(entry)
    const [source, ...installed] = paths.map((path) => manifests.get(path))
    if (!binding || !source || source.manifest.version !== entry.version) continue
    const verified = installed.filter((slot) => slot !== undefined)
    const first = verified[0]
    if (
      !first ||
      first.manifest.name !== source.manifest.name ||
      first.manifest.version !== entry.version ||
      verified.length !== installed.length ||
      verified.some((slot) => slot.evidence.sha256 !== first.evidence.sha256)
    )
      continue
    binding.memberManifest = first.manifest
    binding.localLinks = paths.slice(1)
    binding.installationFiles = [
      file.evidence,
      source.evidence,
      ...verified.map((item) => item.evidence),
    ]
  }
}
