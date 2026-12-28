import semver from 'semver'
import type { DependencyGraph, ResolvedComponent } from '../../types/index.js'

/** A portal refers directly to its source. Distinct bindings to the same
 * directory have opaque locations so that their references stay unique. */
export function portalDirectory(graph: DependencyGraph, c: ResolvedComponent) {
  if (
    graph.packageManager === 'yarn-berry' &&
    (c.localDirectory === c.location || c.location.startsWith('yarn:portal:'))
  )
    return c.localDirectory
  return undefined
}

/** Yarn can also prefix a plain range with npm:. Only treat a package
 * specifier as an alias, keeping scoped target names intact. */
export function registryAlias(range: string): string | undefined {
  const target = /^npm:((?:@[\w.-]+\/)?[a-zA-Z0-9_~-][\w.~-]*)(?:@|$)/.exec(range)?.[1]
  if (!target || (target.length + 4 === range.length && semver.validRange(target))) return undefined
  return target
}

/** A manifest edge explicitly requesting an installation from a local path. */
export const LOCAL_RANGE = /^(file:|link:|portal:)/

/**
 * Search the materialized tree in Node's order, including intermediate
 * workspace directories. No filesystem reads or resolution outside the graph.
 */
export function installationPath(
  owner: string,
  name: string,
  locations: ReadonlyMap<string, unknown>,
): string | undefined {
  let base = owner === '.' ? '' : owner
  for (;;) {
    if (base !== 'node_modules' && !base.endsWith('/node_modules')) {
      const path = base ? `${base}/node_modules/${name}` : `node_modules/${name}`
      if (locations.has(path)) return path
    }
    if (!base) return undefined
    const slash = base.lastIndexOf('/')
    base = slash < 0 ? '' : base.slice(0, slash)
  }
}

/** The readable part of a pnpm store directory. Long or hashed names need
 * independent evidence before they can select a peer installation. */
export function storeDirectory(key: string) {
  return key.replaceAll('/', '+').replaceAll(')(', '_').replaceAll('(', '_').replaceAll(')', '')
}

/** pnpm installs a directory copy in its virtual store, even when the
 * source directory is also a linked workspace in this project. */
export function pnpmFileStore(name: string, directory: string) {
  const folder = storeDirectory(`${name}@file+${directory}`)
  return `node_modules/.pnpm/${folder}/node_modules/${name}`
}
