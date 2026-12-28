import { createHash } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { join, relative } from 'node:path'
import type { DependencyGraph, ResolvedComponent } from '../../types/index.js'
import { parseJson } from '../json.js'
import { readSizedFile } from '../read-file.js'
import { storeDirectory } from '../resolve/installation.js'
import { readUtf8 } from '../utf8.js'
import { record } from './adapters/common.js'
import { artifactKind, packageIndex, slash } from './identity.js'
import { hasWasmCode, payloadStart } from './payload.js'
import type { AssetSource, BuildAnalysis, BuildIssue, ModuleObservation } from './types.js'

const MAX_FILES = 4096
const MAX_BYTES = 64 * 1024 * 1024
export const MAX_SOURCE_BYTES = 4 * 1024 * 1024
const MAX_COPIES = 32

function safeParts(path: string, store = false) {
  return (
    path.length <= 1024 &&
    path
      .split('/')
      .every(
        (part, i, parts) =>
          /^[\w@~-][\w@+~.-]*$/.test(part) ||
          (store && part === '.pnpm' && parts[i - 1] === 'node_modules') ||
          (store && parts[i - 1] === '.pnpm' && /^[\w@~-][\w@+~.=-]*$/.test(part)),
      )
  )
}
function sourcePath(module: string, copied = false) {
  const parts = module.split('/')
  const last = parts.lastIndexOf('node_modules')
  if (last < 0) return
  const path = parts.slice(last + (parts[last + 1]?.startsWith('@') ? 3 : 2)).join('/')
  if (safeParts(path) && (copied || /\.(?:[mc]?[jt]sx?|css|vue|svelte)$/.test(path))) return path
}

interface FileDigest {
  sha256: string
  bytes: number
  name?: string
  version?: string
  payload?: boolean
}

/** Only graph-derived directories qualify. A map supplies a module suffix,
 * never a lookup root. pnpm's ordinary links are skipped by the reader, but
 * the physical directory under the project-local store can be checked. */
function installationPaths(graph: DependencyGraph) {
  const members = new Set(graph.components.filter((c) => c.workspace).map((c) => c.location))
  const stores = new Map<string, Set<string>>()
  for (const entry of graph.pnpmContexts?.values() ?? []) {
    if (!entry.snapshot) continue
    const slots = stores.get(entry.ref) ?? new Set<string>()
    slots.add(storeDirectory(entry.snapshot))
    stores.set(entry.ref, slots)
  }
  const cache = new Map<ResolvedComponent, Set<string>>()
  return (c: ResolvedComponent) => {
    const prior = cache.get(c)
    if (prior) return prior
    const paths = new Set<string>()
    cache.set(c, paths)
    if (graph.packageManager === 'yarn-berry' && c.installationFiles) {
      for (const slot of c.localLinks ?? [])
        if (safeParts(slot) && slot.split('/').includes('node_modules')) paths.add(slot)
      return paths
    }
    if (c.workspace || c.localDirectory || c.localLinks?.length) return paths
    if (graph.packageManager === 'npm') {
      if (safeParts(c.location) && c.location.split('/').includes('node_modules'))
        paths.add(c.location)
      return paths
    }
    paths.add(`node_modules/${c.name}`)
    for (const edge of c.requests ?? []) {
      paths.add(`node_modules/${edge.name}`)
      if (members.has(edge.from)) paths.add(`${edge.from}/node_modules/${edge.name}`)
    }
    if (graph.packageManager === 'pnpm') {
      const slots = stores.get(c.bomRef) ?? [storeDirectory(`${c.name}@${c.version}`)]
      for (const slot of slots) paths.add(`node_modules/.pnpm/${slot}/node_modules/${c.name}`)
    }
    return paths
  }
}

/** The last installation in a literal asset path must own the source file.
 * Unlike a map, an asset hint cannot select by suffix or by shortening a path. */
export function copyLocation(module: string, output: string) {
  if (!safeParts(module, true) || !/\.(?:[cm]?js|css|wasm)$/i.test(module)) return
  if (/(?:^|\/)package\.json$|\.node$/i.test(output)) return
  const wasm = /\.wasm$/i.test(module)
  if (/\.wasm$/i.test(output) && !wasm) return
  if (
    artifactKind(output) === 'code' &&
    (wasm || /\.css$/i.test(module) !== /\.css$/i.test(output))
  )
    return
  const path = sourcePath(module, true)
  if (path) return module.slice(0, -path.length - 1)
}

/** Match maps across competing releases, then verify named asset copies
 * at their exact installation. Both checks use one bounded file cache. */
export async function matchInstalledSources(
  graph: DependencyGraph,
  root: string | undefined,
  {
    modules,
    inputs,
    issues,
    copies,
  }: {
    modules: ModuleObservation[]
    inputs: BuildAnalysis['inputs']
    issues: BuildIssue[]
    copies: AssetSource[]
  },
) {
  if (!copies.length && !modules.some((m) => m.signal === 'mapped' && m.sourceSha256)) return
  const index = packageIndex(graph)
  const locations = installationPaths(graph)
  // The locator check has already read every bound Yarn manifest. Keep
  // that generation and its recorded digest for the byte comparison.
  const captured = new Map<string, ResolvedComponent>()
  if (graph.packageManager === 'yarn-berry')
    for (const c of graph.components) {
      if (!c.installationFiles) continue
      const files = new Set(c.installationFiles.map((f) => f.path))
      for (const path of locations(c)) if (files.has(`${path}/package.json`)) captured.set(path, c)
    }
  const manifestAt = (location: string) =>
    captured.get(location) ?? check(`${location}/package.json`, true)
  let unavailable = false
  const cache = new Map<string, FileDigest | undefined>()
  const resources = new Set(
    copies.filter(({ file }) => file.kind === 'asset').map(({ source }) => source),
  )
  let remaining = MAX_BYTES
  function checkRoot(origin: string) {
    if (!root && !unavailable) {
      unavailable = true
      issues.push({
        code: 'installation-unavailable',
        origin,
        detail: 'The project directory is unavailable for local source comparison.',
      })
    }
  }
  async function check(path: string, manifest = false): Promise<FileDigest | undefined> {
    if (cache.has(path)) return cache.get(path)
    if (!root || cache.size >= MAX_FILES || !safeParts(path, graph.packageManager === 'pnpm'))
      return
    cache.set(path, undefined)
    try {
      const file = join(root, path)
      // No symlinks, including intermediate directories, even into another copy.
      if (slash(relative(root, await realpath(file))) !== path) return
      const info = await lstat(file)
      if (!info.isFile() || !info.size || info.size > MAX_SOURCE_BYTES || info.size > remaining)
        return
      remaining -= info.size
      const bytes = await readSizedFile(file, info.size)
      const value: FileDigest = {
        sha256: createHash('sha256').update(bytes).digest('hex'),
        bytes: bytes.byteLength,
      }
      if (manifest) {
        const body: unknown = parseJson(readUtf8(bytes, path))
        if (!record(body) || typeof body.name !== 'string' || typeof body.version !== 'string')
          return
        value.name = body.name
        value.version = body.version
      } else if (resources.has(path)) {
        if (/\.wasm$/i.test(path)) value.payload = hasWasmCode(bytes)
        else {
          const text = readUtf8(bytes, path)
          value.payload = payloadStart(text, /\.css$/i.test(path)) < text.length
        }
      }
      inputs.push({ path, provider: 'installation', sha256: value.sha256 })
      cache.set(path, value)
      return value
    } catch {
      return
    }
  }

  async function compare(candidates: ResolvedComponent[], path: string) {
    const digests = []
    const checked = new Set<string>()
    for (const c of candidates) {
      const before = digests.length
      for (const location of locations(c)) {
        checked.add(location)
        if (checked.size > MAX_COPIES) return
        const manifest = await manifestAt(location)
        if (!manifest || manifest.name !== c.name || manifest.version !== c.version) continue
        const file = `${location}/${path}`
        const hash = await check(file)
        if (!hash) return
        digests.push({ file, sha256: hash.sha256, c })
      }
      if (digests.length === before) return
    }
    return digests
  }

  for (const entry of modules) {
    if (entry.signal !== 'mapped' || !entry.sourceSha256) continue
    const path = sourcePath(entry.module)
    if (!path) continue
    const match = index.matchNormalized(entry.module)
    if (!match || (match.reason && match.reason !== 'ambiguous-installation')) continue
    const candidates = index.named(match.name).candidates
    if (candidates.length < 2 || candidates.length > MAX_COPIES) continue
    checkRoot(entry.origin)
    const digests = await compare(candidates, path)
    const matches = digests?.filter((d) => d.sha256 === entry.sourceSha256) ?? []
    const only = matches[0]
    if (!digests || !only) {
      entry.detail += digests
        ? ' No installed copy has the embedded bytes. The source may have been transformed.'
        : ' Local source comparison was incomplete.'
      continue
    }
    // Yarn and pnpm use logical IDs, but a complete mapped path can also
    // point at a concrete, manifest-verified file. A stale sourcesContent
    // entry for an alias must not silently override that installation.
    const original = digests.find((d) => d.file === entry.module)
    if (matches.length > 1) {
      entry.detail += ` Embedded bytes match ${matches.length} of ${digests.length} local files and do not identify a unique installation.`
      // Defer this constraint through the output join. A rendered module
      // can supply a missing path but cannot override incompatible bytes.
      entry.matchingRefs = matches.map(({ c }) => c.bomRef)
      if (original && !entry.matchingRefs.includes(original.c.bomRef))
        entry.matchedRef = original.c.bomRef
      continue
    }
    entry.matchedSource = only.file
    if (!match.candidates.includes(only.c) || (original && original.c !== only.c)) {
      if (original) entry.matchedRef = original.c.bomRef
      entry.sourceConflict = `The embedded source for ${entry.module} matches only ${only.file} (${only.c.name}@${only.c.version}). The path points to a different installation.`
      continue
    }
    if (entry.module !== only.file) {
      entry.sourceModule = entry.module
      entry.module = only.file
      entry.reliability = 'moderate'
    }
    entry.matchedRef = only.c.bomRef
    entry.detail += ` Embedded bytes match only ${only.file} among ${digests.length} local copies.`
  }
  for (const { source, file, origin, provider } of copies) {
    if (!source || file.bytes > MAX_SOURCE_BYTES) continue
    const location = copyLocation(source, file.path)
    if (!location) continue
    const match = index.matchNormalized(source)
    if (!match || (match.reason && match.reason !== 'ambiguous-installation')) continue
    if (match.candidates.length > MAX_COPIES) continue
    const exact = match.candidates.filter((c) => locations(c).has(location))
    if (!exact.length) continue
    checkRoot(origin)
    if (!root) continue
    const manifest = await manifestAt(location)
    const verified = exact.filter(
      (c) => c.name === manifest?.name && c.version === manifest.version,
    )
    const candidate = verified[0]
    const installed = candidate && verified.length === 1 ? await check(source) : undefined
    if (!candidate || !installed) {
      issues.push({
        origin,
        code: 'asset-source-unavailable',
        detail: `Cannot verify the declared package, version and source of ${file.path} in this installation.`,
      })
      continue
    }
    if (installed.bytes !== file.bytes || installed.sha256 !== file.sha256) {
      issues.push({
        origin,
        code: 'asset-source-mismatch',
        detail: `The declared source and ${file.path} have different bytes. The plugin may have transformed the file.`,
      })
      continue
    }
    if (file.kind === 'asset' && !installed.payload) {
      issues.push({
        origin,
        code: 'asset-source-no-code',
        detail: `No verifiable code in the declared source of ${file.path}.`,
      })
      continue
    }
    modules.push({
      provider,
      origin,
      module: source,
      matchedSource: source,
      matchedRef: candidate.bomRef,
      signal: 'copied',
      reliability: 'strong',
      sourceSha256: file.sha256,
      artifact: file.path,
      bytes: file.bytes,
      detail: `The declared asset source ${source} and the shipped file have identical bytes.`,
    })
  }
}
