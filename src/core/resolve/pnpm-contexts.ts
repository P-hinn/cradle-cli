import type { DependencyGraph, ResolvedComponent, ResolvedLicense } from '../../types/index.js'
import { assignBomRefs } from '../sbom/bomref.js'
import { licenseText } from '../sbom/license.js'
import type { RawPackage } from './graph.js'

/** Strip pnpm's peer suffix for release identity, while keeping it for traversal. */
export function basePackageKey(key: string): string {
  const paren = key.indexOf('(')
  return paren === -1 ? key : key.slice(0, paren)
}

/**
 * Use separate nodes during reachability when a release has more than one
 * dependency snapshot. Otherwise a later context can silently replace the
 * first one's peers, or pull development-only peers into production.
 */
export function expandSnapshots(packages: Map<string, RawPackage>, keys: string[]) {
  const variants = new Map<string, string[]>()
  for (const key of keys) {
    const base = basePackageKey(key)
    const group = variants.get(base) ?? []
    group.push(key)
    variants.set(base, group)
  }
  const expanded = new Map<string, string>()
  const snapshots = new Map<string, string>()
  for (const [base, keys] of variants) {
    const release = packages.get(base)
    if (!release || release.location) continue
    if (keys.length === 1) {
      const key = keys[0]
      if (key && key !== base) snapshots.set(base, key)
      continue
    }
    packages.delete(base)
    for (const key of keys) {
      packages.set(key, {
        ...release,
        key,
        ...(!release.localDirectory ? { peerSnapshot: true as const } : {}),
        dependencies: new Map(),
        ...(release.notes ? { notes: [...release.notes] } : {}),
      })
      expanded.set(key, base)
      snapshots.set(key, key)
    }
  }
  return { expanded, snapshots }
}

/** Only installations reached by this view can provide a common declaration.
 * Preserve partial observations separately so an explicit denial survives a
 * missing or conflicting declaration on another copy. */
export function applySnapshotLicenses(
  components: Iterable<ResolvedComponent>,
  contexts: NonNullable<DependencyGraph['pnpmContexts']>,
) {
  const choices = new Map<string, { first: ResolvedLicense[]; observed?: Set<string> }>()
  for (const { ref, licenses } of contexts.values()) {
    if (!licenses) continue
    const prior = choices.get(ref)
    if (!prior) {
      choices.set(ref, { first: licenses })
      continue
    }
    if (!prior.observed) {
      if (!prior.first.length && !licenses.length) continue
      const first = new Set(prior.first.map(licenseText))
      const next = new Set(licenses.map(licenseText))
      if (first.size === next.size && [...next].every((term) => first.has(term))) continue
      prior.observed = first
    }
    for (const license of licenses) prior.observed.add(licenseText(license))
  }
  if (!choices.size) return
  for (const component of components) {
    const selected = choices.get(component.bomRef)
    if (selected === undefined) continue
    component.licenses = selected.observed ? [] : selected.first
    component.licenseUnknown = !component.licenses.length
    if (selected.observed) component.licenseObservations = [...selected.observed].sort()
    else delete component.licenseObservations
  }
}

/** Report one component per release as before. Preserve the affected
 * snapshot edges for later workspace selection. Unrelated graphs need no
 * extra routing data. */
export function mergeSnapshots(
  graph: DependencyGraph,
  { expanded, snapshots }: ReturnType<typeof expandSnapshots>,
): DependencyGraph {
  if (!snapshots.size) return graph
  const contexts: NonNullable<DependencyGraph['pnpmContexts']> = new Map()
  if (!expanded.size) {
    for (const c of graph.components) {
      const snapshot = snapshots.get(c.location)
      if (snapshot)
        contexts.set(c.bomRef, {
          ref: c.bomRef,
          location: c.location,
          snapshot,
          targets: graph.edges.get(c.bomRef) ?? [],
          dev: [],
        })
    }
    if (contexts.size) graph.pnpmContexts = contexts
    return graph
  }
  const byLocation = new Map<string, ResolvedComponent>()
  for (const c of graph.components) byLocation.set(expanded.get(c.location) ?? c.location, c)
  const refs = assignBomRefs(
    [...byLocation].map(([location, c]) => ({ location, name: c.name, version: c.version })),
  )
  const map = new Map<string, string>()
  for (const c of graph.components) {
    const base = expanded.get(c.location)
    if (!base) continue
    const ref = refs.get(base)
    if (ref) map.set(c.bomRef, ref === graph.root.bomRef ? `${ref}#${base}` : ref)
  }
  const project = (id: string) => map.get(id) ?? id
  const components = new Map<string, ResolvedComponent>()
  const edges = new Map<string, Set<string>>()
  const record = (
    id: string,
    location: string,
    dev: string[] = [],
    licenses?: ResolvedLicense[],
  ) => {
    const ref = project(id)
    const targets = graph.edges.get(id) ?? []
    const snapshot = snapshots.get(location)
    if (snapshot || targets.some((t) => map.has(t)))
      contexts.set(id, {
        ref,
        location,
        targets,
        dev,
        ...(snapshot ? { snapshot } : {}),
        ...(licenses && expanded.has(location) ? { licenses } : {}),
      })
    const union = edges.get(ref) ?? new Set<string>()
    for (const target of targets) union.add(project(target))
    edges.set(ref, union)
  }
  record(graph.root.bomRef, '')
  for (const c of graph.components) {
    record(c.bomRef, c.location, c.devDependencies, c.licenses)
    const bomRef = project(c.bomRef)
    const prior = components.get(bomRef)
    if (prior) {
      prior.direct ||= c.direct
      prior.dev &&= c.dev
      prior.kinds = [...new Set([...prior.kinds, ...c.kinds])].sort()
      if (c.incomingKinds) {
        prior.incomingKinds ??= []
        for (const edge of c.incomingKinds) prior.incomingKinds.push(edge)
      }
      if (c.requests) prior.requests = [...(prior.requests ?? []), ...c.requests]
      continue
    }
    const component = { ...c, bomRef, location: expanded.get(c.location) ?? c.location }
    if (c.incomingKinds) component.incomingKinds = c.incomingKinds.slice()
    if (c.devDependencies) {
      const dev = new Set(c.devDependencies)
      const production = new Set(
        (graph.edges.get(c.bomRef) ?? []).filter((t) => !dev.has(t)).map(project),
      )
      const onlyDev = new Set(c.devDependencies.map(project).filter((t) => !production.has(t)))
      if (onlyDev.size) component.devDependencies = [...onlyDev].sort()
      else delete component.devDependencies
    }
    components.set(bomRef, component)
  }
  applySnapshotLicenses(components.values(), contexts)
  for (const c of components.values()) if (c.kinds.length === 1) delete c.incomingKinds
  return {
    ...graph,
    components: [...components.values()].sort((a, b) => a.bomRef.localeCompare(b.bomRef)),
    edges: new Map([...edges].map(([ref, targets]) => [ref, [...targets].sort()])),
    ...(contexts.size ? { pnpmContexts: contexts } : {}),
  }
}
