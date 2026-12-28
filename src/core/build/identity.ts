import { isBuiltin } from 'node:module'
import { posix } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { DependencyGraph, ResolvedComponent } from '../../types/index.js'
import { pnpmFileStore, portalDirectory, storeDirectory } from '../resolve/installation.js'
import type { ArtifactRecord, BuildAnalysis } from './types.js'

// Older API snapshots can retain a trailing slash on the output directory.
const directoryPrefix = (directory: string) =>
  directory === '.' || directory === './' ? '' : `${directory.replace(/\/$/, '')}/`

/**
 * A file can be both an input and a shipped artifact, or supply more than
 * one provider. All recorded digests must refer to the same bytes.
 * Call with canonical project-relative paths only.
 */
export function conflictingDigest(
  inputs: BuildAnalysis['inputs'],
  directory: string,
  artifacts: ReadonlyMap<string, { sha256: string }>,
): string | undefined {
  const known = new Map<string, string>()
  const prefix = directoryPrefix(directory)
  for (const { path, sha256 } of inputs) {
    if (!sha256) continue
    const prior = known.get(path)
    if (prior && prior !== sha256) return path
    if (path.startsWith(prefix)) {
      const file = artifacts.get(path.slice(prefix.length))
      if (file && file.sha256 !== sha256) return path
    }
    known.set(path, sha256)
  }
  return undefined
}

export function artifactKind(path: string) {
  if (path.endsWith('.map')) return 'map' as const
  return /\.(?:[cm]?js|css)$/i.test(path) ? 'code' : 'asset'
}

/** Match only the nearest installation. A parent package must never get
 * credit for a nested dependency, even if its manifest is missing. */
function copiedManifest(path: string) {
  const marker = 'node_modules/'
  const nested = path.lastIndexOf(`/${marker}`)
  if (nested < 0 && !path.startsWith(marker)) return
  const start = nested + 1 + marker.length
  let end = path.indexOf('/', start)
  if (end <= start) return
  if (path[start] === '@') {
    if (end === start + 1) return
    end = path.indexOf('/', end + 1)
    if (end < 0) return
  }
  return `${path.slice(0, end)}/package.json`
}

/** When the selected tree starts inside node_modules, recover the logical
 * installation chain. Only manifests inside the selected tree are eligible. */
export function copiedTree(directory: string) {
  const prefix = directoryPrefix(directory).match(/(?:^|\/)(node_modules\/.*)$/)?.[1] ?? ''
  return {
    module: (path: string) => prefix + path,
    manifest(path: string) {
      const owner = copiedManifest(prefix + path)
      if (owner?.startsWith(prefix)) return owner.slice(prefix.length)
    },
  }
}

export const slash = (path: string) => path.replaceAll('\\', '/')
export function localPath(path: string) {
  const normalized = posix.normalize(slash(path))
  return (
    normalized !== '.' &&
    normalized !== '..' &&
    !normalized.startsWith('../') &&
    !posix.isAbsolute(normalized) &&
    !/^[a-zA-Z][\w+.-]*:/.test(normalized) &&
    !normalized.includes('\0')
  )
}

/** A filesystem caller can supply both verified names of the checkout. */
export type ProjectRoot = string | { logical: string; physical: string }

/** Some bundlers resolve the source through a real path while computing
 * its relative path from a symlinked output directory (or vice versa).
 * Only translate prefixes of the known checkout. Never strip arbitrary
 * parent segments to force an installation match. */
export function relativeToCheckout(path: string, project: ProjectRoot) {
  const logical = slash(typeof project === 'string' ? project : project.logical).replace(/\/$/, '')
  if (logical && path.startsWith(`${logical}/`)) return path.slice(logical.length + 1)
  if (typeof project === 'string') return path
  const physical = slash(project.physical).replace(/\/$/, '')
  if (physical && path.startsWith(`${physical}/`)) return path.slice(physical.length + 1)
  if (!path.startsWith('../') || !logical || !physical) return path
  const toPhysical = posix.join(logical, path)
  if (toPhysical.startsWith(`${physical}/`)) return toPhysical.slice(physical.length + 1)
  const toLogical = posix.join(physical, path)
  if (toLogical.startsWith(`${logical}/`)) return toLogical.slice(logical.length + 1)
  return path
}

/** Output names are literal filesystem paths. Loader prefixes, queries
 * and percent escapes have meaning in module IDs, not in filenames.
 * Absolute paths are anchored to the checkout, never to process.cwd(). */
export function outputLookup(
  directory: string,
  project: ProjectRoot,
  artifacts: ReadonlyMap<string, ArtifactRecord>,
) {
  const prefix = directoryPrefix(directory)
  return (raw: string) => {
    let path = slash(raw)
    if (/^file:\/\//i.test(path)) {
      try {
        path = fileURLToPath(path, { windows: false }).replace(/^\/([A-Za-z]:\/)/, '$1')
      } catch {
        return
      }
    }
    const absolute = posix.isAbsolute(path) || /^[A-Za-z]:\//.test(path)
    const normalized = posix.normalize(path)
    const key = absolute ? relativeToCheckout(normalized, project) : normalized
    if (!localPath(key) || (absolute && key === normalized)) return
    const fromProject = key.startsWith(prefix) ? artifacts.get(key.slice(prefix.length)) : undefined
    if (absolute || !prefix) return fromProject
    const fromOutput = artifacts.get(key)
    if (fromOutput && fromProject && fromOutput !== fromProject) return
    return fromProject ?? fromOutput
  }
}

/** Normalize identifiers only. No normalized source identifier is ever opened. */
export function normalizeId(id: string, projectDir: ProjectRoot, base = ''): string {
  let path = slash(id).split('!').at(-1) ?? id
  path = path.replace(/^\0+/, '').replace(/[?#].*$/, '')
  try {
    path = decodeURIComponent(path)
  } catch {
    /* Literal percent signs are allowed in file names. */
  }
  path = slash(path)
  if (path.startsWith('webpack://')) {
    path = path.replace(/^webpack:\/\/[^/]*\/+/, '')
    base = ''
  } else if (path.startsWith('file://')) path = path.replace(/^file:\/\/(?:localhost)?/, '')
  path = path.replace(/^\/@fs\//, '/').replace(/^\/([a-zA-Z]:\/)/, '$1')
  if (base && !path.startsWith('/') && !/^[a-zA-Z][\w+.-]*:/.test(path))
    path = posix.join(base, path)
  path = relativeToCheckout(posix.normalize(path), projectDir)
  if (/^(?:[a-zA-Z]:)?\//.test(path)) {
    const start = path.indexOf('/node_modules/')
    // Keep a leading slash when the checkout prefix is unknown. Dropping
    // it would turn an arbitrary CI path into a verified root installation.
    if (start >= 0) path = path.slice(start)
  }
  return path
}

function specifierName(path: string): string | undefined {
  return /^((?:@[\w.-]+\/)?[a-zA-Z0-9_~-][\w.~-]*)(?:\/|$)/.exec(path)?.[1]
}

export interface Match {
  name: string
  candidates: ResolvedComponent[]
  reason?: string
  version?: string
  nameOnly?: boolean
  inferredPath?: boolean
}

/** Prefer a complete installation path. A partial name cannot select among copies. */
export function packageIndex(graph: DependencyGraph) {
  const byName = new Map<string, ResolvedComponent[]>()
  const byLocation = new Map<string, ResolvedComponent>()
  const aliases = new Map<string, Set<ResolvedComponent>>()
  const targets = new Map<string, Set<string>>()
  const directories = new Map<string, ResolvedComponent[]>()
  const variants = new Map<string, Set<string>>()
  for (const route of graph.pnpmContexts?.values() ?? []) {
    if (!route.snapshot) continue
    const paths = variants.get(route.ref) ?? new Set<string>()
    paths.add(storeDirectory(route.snapshot))
    variants.set(route.ref, paths)
  }
  function registerAlias(alias: string, name: string) {
    if (name === alias) return
    const names = targets.get(alias) ?? new Set<string>()
    names.add(name)
    targets.set(alias, names)
  }
  function addAlias(alias: string, item: ResolvedComponent) {
    if (alias === item.name) return
    registerAlias(alias, item.name)
    const copies = aliases.get(alias) ?? new Set<ResolvedComponent>()
    copies.add(item)
    aliases.set(alias, copies)
  }
  for (const item of graph.components) {
    const values = byName.get(item.name) ?? []
    values.push(item)
    byName.set(item.name, values)
    const location = posix.normalize(slash(item.location))
    if (item.requests) for (const edge of item.requests) addAlias(edge.name, item)
    if (graph.packageManager === 'pnpm' && item.localDirectory)
      byLocation.set(pnpmFileStore(item.name, item.localDirectory), item)
    const directory =
      portalDirectory(graph, item) ??
      (item.workspace || item.localLinks?.length || item.localDirectory === location
        ? location
        : undefined)
    if (directory && localPath(directory)) {
      const entries = directories.get(directory) ?? []
      entries.push(item)
      directories.set(directory, entries)
    }
    for (const path of [location, ...(item.localLinks ?? [])]) {
      if (!path.includes('node_modules/')) continue
      byLocation.set(path, item)
      const alias = path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length)
      addAlias(alias, item)
    }
  }
  // pnpm repeats a store version in every module path. Index only names
  // that need version disambiguation, retaining every installation.
  const releases = new Map<string, Map<string, ResolvedComponent[]>>()
  function named(name: string, version?: string): Match {
    const versions = byName.get(name) ?? []
    let candidates = versions
    if (version && versions.length) {
      if (versions.length > 1) {
        let index = releases.get(name)
        if (!index) {
          index = new Map()
          for (const component of versions) {
            const copies = index.get(component.version) ?? []
            copies.push(component)
            index.set(component.version, copies)
          }
          releases.set(name, index)
        }
        candidates = index.get(version) ?? []
      }
      if (candidates[0]?.version !== version)
        return { name, candidates: versions, version, reason: 'version-mismatch' }
    }
    return {
      name,
      candidates,
      ...(version ? { version } : { nameOnly: true }),
      ...(candidates.length > 1 ? { reason: 'ambiguous-installation' } : {}),
    }
  }
  // An import without an issuer cannot select the alias of a particular
  // workspace. Prefer physical copies of each alias over name-only fallback.
  function unlocated(name: string): Match {
    const declared = targets.get(name)
    if (!declared) return named(name)
    const copies = [...(aliases.get(name) ?? [])]
    const installed = new Set(copies.map((c) => c.name))
    const candidates = [...copies, ...(byName.get(name) ?? [])]
    for (const target of declared) {
      if (!installed.has(target)) for (const copy of byName.get(target) ?? []) candidates.push(copy)
    }
    if (declared.size > 1 || byName.has(name))
      return { name, candidates, nameOnly: true, reason: 'ambiguous-alias' }
    return {
      name: declared.values().next().value ?? name,
      candidates,
      nameOnly: true,
      ...(candidates.length > 1 ? { reason: 'ambiguous-installation' } : {}),
    }
  }
  // A moved checkout may still identify a nested installation chain.
  // Index those chains only if such an absolute path actually occurs.
  let suffixes: Map<string, Set<ResolvedComponent>> | undefined
  function nestedSuffix(location: string, alias: string): Match | undefined {
    if (!suffixes) {
      suffixes = new Map()
      for (const [path, item] of byLocation) {
        const absolute = `/${path}`
        const start = absolute.indexOf('/node_modules/')
        if (start < 0 || !absolute.includes('/node_modules/', start + 1)) continue
        const suffix = absolute.slice(start)
        const copies = suffixes.get(suffix) ?? new Set<ResolvedComponent>()
        copies.add(item)
        suffixes.set(suffix, copies)
      }
    }
    const copies = suffixes.get(location)
    if (!copies) return
    const candidates = [...copies]
    const names = new Set(candidates.map((c) => c.name))
    if (names.size > 1) return { name: alias, candidates, reason: 'ambiguous-alias' }
    return {
      name: candidates[0]?.name ?? alias,
      candidates,
      inferredPath: true,
      ...(candidates.length > 1 ? { reason: 'ambiguous-installation' } : {}),
    }
  }
  function matchNormalized(
    path: string,
    external = false,
    shippedName?: string,
  ): Match | undefined {
    if (external) {
      if (isBuiltin(path)) return undefined
      const name = specifierName(path)
      return name ? unlocated(name) : undefined
    }
    if (path === 'node_modules' || path.endsWith('/node_modules')) return undefined
    // Locate the owning package without splitting and rejoining every
    // module suffix. Most npm paths match their physical location here.
    const last = path.lastIndexOf('/node_modules/')
    if (last >= 0 || path.startsWith('node_modules/')) {
      const start = last + 1 + 'node_modules/'.length
      const name = specifierName(path.slice(start))
      if (!name) return undefined
      const location = path.slice(0, start + name.length)
      const exact = byLocation.get(location)
      if (exact) return { name: exact.name, candidates: [exact] }
      if (last > 0 && location.startsWith('/node_modules/')) {
        const match = nestedSuffix(location, name)
        if (match) return match
      }
      const parents = last > 0 ? path.slice(0, last).split('/') : []
      const pnpm = parents.at(-2) === '.pnpm' ? parents.at(-1) : undefined
      if (pnpm) {
        const prefix = `${name.replace('/', '+')}@`
        const version = pnpm.startsWith(prefix)
          ? pnpm.slice(prefix.length).split(/[_()]/)[0]
          : undefined
        if (version) {
          const result = named(name, version)
          if (graph.packageManager !== 'pnpm' || result.reason === 'version-mismatch') return result
          // A virtual store path for a registry release cannot prove that
          // the workspace of the same name and version was shipped.
          const registry = result.candidates.filter(
            (c) => !c.workspace && !c.localDirectory && !c.localLinks?.length,
          )
          if (registry.length === 1) {
            const paths = variants.get(registry[0]?.bomRef ?? '')
            if (paths && !paths.has(pnpm))
              return { name, version, candidates: registry, reason: 'unmatched-installation' }
            return { name, version, candidates: registry }
          }
          if (!registry.length && result.candidates.length) result.reason = 'unmatched-installation'
          return result
        }
      }
      const result = unlocated(name)
      // Yarn file: locators may hide an alias. A module ID alone cannot
      // prove that copy. A measured package carries its own name and the
      // inventory will check its version as well as the actual payload.
      if (
        graph.packageManager === 'yarn-berry' &&
        shippedName !== result.name &&
        !result.reason &&
        result.candidates[0]?.location.startsWith('yarn:file:')
      )
        result.reason = 'unmatched-installation'
      // npm has physical locations. An unrecognised nested installation may
      // be a third copy even if only one version appears in the supplied lock.
      if (
        graph.packageManager === 'npm' &&
        parents.includes('node_modules') &&
        !pnpm &&
        result.candidates.length &&
        result.reason !== 'ambiguous-alias'
      )
        result.reason = 'unmatched-installation'
      return result
    }
    // Match the longest project-relative workspace or linked directory.
    // Never choose a package based on a suffix such as "src/index.js".
    if (!directories.size || !localPath(path)) return undefined
    let prefix = ''
    let owner: ResolvedComponent[] | undefined
    for (const segment of path.split('/')) {
      prefix = prefix ? `${prefix}/${segment}` : segment
      owner = directories.get(prefix) ?? owner
    }
    if (owner?.[0])
      return {
        name: owner[0].name,
        candidates: owner,
        ...(owner.length > 1 && { reason: 'ambiguous-installation' }),
      }
    return undefined
  }
  const match = (id: string, external = false) =>
    matchNormalized(external ? id : normalizeId(id, graph.projectDir), external)
  return { match, matchNormalized, named, byLocation, registerAlias }
}
