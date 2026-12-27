import { isBuiltin } from 'node:module'
import { posix } from 'node:path'
import type { DependencyGraph, ResolvedComponent } from '../../types/index.js'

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

/** Normalize identifiers only. No normalized source identifier is ever opened. */
export function normalizeId(id: string, projectDir: string, base = ''): string {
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
  const root = slash(projectDir).replace(/\/$/, '')
  if (root && path.startsWith(`${root}/`)) path = path.slice(root.length + 1)
  else if (base && !path.startsWith('/') && !/^[a-zA-Z][\w+.-]*:/.test(path))
    path = posix.join(base, path)
  path = posix.normalize(path)
  if (/^(?:[a-zA-Z]:)?\//.test(path)) {
    const start = path.indexOf('/node_modules/')
    if (start >= 0) path = path.slice(start + 1)
  }
  return path
}

function specifierName(path: string): string | undefined {
  return /^((?:@[\w.-]+\/)?[a-zA-Z0-9_~-][\w.~-]*)(?:\/|$)/.exec(path)?.[1]
}

export function declaredName(alias: string, range: string) {
  return range.startsWith('npm:')
    ? (/^npm:((?:@[^/]+\/)?[^@/]+)(?:@|$)/.exec(range)?.[1] ?? alias)
    : alias
}

export interface Match {
  name: string
  candidates: ResolvedComponent[]
  reason?: string
  version?: string
  nameOnly?: boolean
}

/** Prefer a complete installation path. A partial name cannot select among copies. */
export function packageIndex(graph: DependencyGraph) {
  const byName = new Map<string, ResolvedComponent[]>()
  const byLocation = new Map<string, ResolvedComponent>()
  const workspaces = new Map<string, ResolvedComponent>()
  for (const item of graph.components) {
    const values = byName.get(item.name) ?? []
    values.push(item)
    byName.set(item.name, values)
    const location = posix.normalize(slash(item.location))
    if (item.workspace) workspaces.set(location, item)
    if (location.includes('node_modules/')) byLocation.set(location, item)
  }
  function named(name: string, version?: string): Match {
    const versions = byName.get(name) ?? []
    const candidates = version ? versions.filter((c) => c.version === version) : versions
    if (!candidates.length && versions.length && version)
      return { name, candidates: versions, version, reason: 'version-mismatch' }
    return {
      name,
      candidates,
      ...(version ? { version } : { nameOnly: true }),
      ...(candidates.length > 1 ? { reason: 'ambiguous-installation' } : {}),
    }
  }
  function matchNormalized(path: string, external = false): Match | undefined {
    const parts = path.split('/')
    const last = parts.lastIndexOf('node_modules')
    if (last >= 0) {
      const tail = parts.slice(last + 1).join('/')
      const name = specifierName(tail)
      if (!name) return undefined
      const location = parts
        .slice(0, last + 1)
        .concat(name)
        .join('/')
      const exact = byLocation.get(location)
      if (exact) return { name: exact.name, candidates: [exact] }
      const pnpm = parts[last - 2] === '.pnpm' ? parts[last - 1] : undefined
      if (pnpm) {
        const prefix = `${name.replace('/', '+')}@`
        const version = pnpm.startsWith(prefix)
          ? pnpm.slice(prefix.length).split(/[_()]/)[0]
          : undefined
        if (version) return named(name, version)
      }
      const result = named(name)
      // npm has physical locations. An unrecognised nested installation may
      // be a third copy even if only one version appears in the supplied lock.
      if (
        graph.packageManager === 'npm' &&
        parts.slice(0, last).includes('node_modules') &&
        !pnpm &&
        result.candidates.length
      )
        result.reason = 'unmatched-installation'
      return result
    }
    if (external) {
      if (isBuiltin(path)) return undefined
      const name = specifierName(path)
      if (!name) return undefined
      const alias = byLocation.get(`node_modules/${name}`)
      if (alias) return { name: alias.name, candidates: [alias] }
      return named(name)
    }
    // Source maps from a relocated checkout may contain absolute workspace paths.
    // Never pick a workspace solely by matching a suffix such as "src/index.js".
    let prefix = ''
    let workspace: ResolvedComponent | undefined
    for (const segment of parts) {
      prefix = prefix ? `${prefix}/${segment}` : segment
      workspace = workspaces.get(prefix) ?? workspace
    }
    if (workspace) return { name: workspace.name, candidates: [workspace] }
    return undefined
  }
  const match = (id: string, external = false) =>
    matchNormalized(normalizeId(id, graph.projectDir), external)
  return { match, matchNormalized, named, byLocation }
}
