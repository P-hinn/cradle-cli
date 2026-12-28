import type { DependencyGraph, ResolvedComponent, ResolveNote } from '../../types/index.js'
import { CradleError } from '../errors.js'
import { aliasNames, aliasNote, unresolvedFor } from './graph.js'
import { applySnapshotLicenses } from './pnpm-contexts.js'

/** Workspace members of this repository, in the order the graph lists them. */
export function workspaceNames(graph: DependencyGraph): string[] {
  return graph.components.filter((component) => component.workspace).map((c) => c.name)
}

/**
 * Narrow a repository-wide graph down to one workspace member: that member becomes
 * the product, and only what it actually depends on stays.
 *
 * Deriving this from the finished graph rather than resolving the member on its
 * own is the whole point. A monorepo has one lockfile, so a member scanned in
 * isolation would resolve differently from the same member scanned as part of the
 * repository — and then two cradle reports about the same code would disagree.
 * Slicing guarantees they cannot: same lockfile, same resolution, same versions,
 * different root.
 *
 * What changes is the route. `@acme/api › fastify › find-my-way` is the answer to
 * "can my team fix this"; the repository-wide report says `acme-monorepo ›
 * @acme/api › fastify › find-my-way`, which is the same fact with a step that
 * belongs to nobody in particular at the front.
 */
export function sliceWorkspace(graph: DependencyGraph, name: string): DependencyGraph {
  return workspaceSelector(graph, false)(name).graph
}

type Declarations = NonNullable<ResolvedComponent['incomingKinds']>
type IndexedDeclaration = { edge: Declarations[number]; position: number }
interface WorkspaceIndex {
  development: Map<string, Set<string>>
  positions?: Map<string, number>
  declarations?: Map<Declarations, Map<string, IndexedDeclaration[]>>
  unmatched: Set<string>
}

/** When most members share a release, scanning all its declarations
 * once per member is quadratic. Index only the long lists used by
 * small selections, retaining the original order of the surviving edges. */
function scopedDeclarations(
  edges: Declarations,
  member: string,
  states: Set<string>,
  cache: WorkspaceIndex['declarations'],
) {
  if (!cache || edges.length <= 4 * (states.size + 1))
    return edges.filter(({ from, kind }) => from === member || (kind !== 'dev' && states.has(from)))

  let byOwner = cache.get(edges)
  if (!byOwner) {
    byOwner = new Map<string, IndexedDeclaration[]>()
    for (const [position, edge] of edges.entries()) {
      const entries = byOwner.get(edge.from) ?? []
      entries.push({ position, edge })
      byOwner.set(edge.from, entries)
    }
    cache.set(edges, byOwner)
  }
  const active = [...(byOwner.get(member) ?? [])]
  for (const from of states) {
    for (const record of byOwner.get(from) ?? [])
      if (record.edge.kind !== 'dev') active.push(record)
  }
  return active.sort((a, b) => a.position - b.position).map((r) => r.edge)
}

/** Reuse the repository index for a batch of workspace reports. Keep
 * it local to this operation, since callers may mutate a graph later. */
export function workspaceSelector(graph: DependencyGraph, many: boolean) {
  const members = new Map<string, ResolvedComponent | null>()
  const index: WorkspaceIndex = {
    development: new Map(),
    unmatched: new Set(graph.notes.map((n) => n.subject)),
    ...(many ? { positions: new Map<string, number>(), declarations: new Map() } : {}),
  }
  // Only notes with no corresponding package anywhere in the repository
  // have to survive in every selection. Track those subjects directly.
  const versioned = graph.notes.some((n) => n.subject.includes('@', 1))
  let position = 0
  for (const pkg of graph.components) {
    if (pkg.workspace) members.set(pkg.name, members.has(pkg.name) ? null : pkg)
    if (pkg.devDependencies?.length) index.development.set(pkg.bomRef, new Set(pkg.devDependencies))
    if (index.unmatched.size) {
      index.unmatched.delete(pkg.name)
      if (versioned) index.unmatched.delete(`${pkg.name}@${pkg.version}`)
    }
    index.positions?.set(pkg.bomRef, position)
    position++
  }

  return (name: string) => {
    const member = members.get(name)
    if (member === null) {
      throw new CradleError(
        `Ambiguous workspace name '${name}'`,
        'Give each workspace a distinct package name before selecting members.',
      )
    }
    if (!member) {
      throw new CradleError(
        members.size === 0
          ? `${graph.root.name} has no workspace packages, so --workspace has nothing to select`
          : `No workspace package named '${name}'`,
        members.size === 0
          ? 'Run cradle without --workspace to scan the whole project.'
          : `This repository has: ${[...members.keys()].join(', ')}.`,
      )
    }
    return { member, graph: projectMember(graph, member, index) }
  }
}

function inGraphOrder(
  graph: DependencyGraph,
  reachable: Set<string>,
  positions?: Map<string, number>,
) {
  // Dense views are cheaper to filter. For small members, visit just
  // their reachable subset and restore document order by index.
  if (!positions || reachable.size * 4 > graph.components.length)
    return graph.components.filter((c) => reachable.has(c.bomRef))
  const selected: number[] = []
  for (const ref of reachable) {
    const pos = positions.get(ref)
    if (pos !== undefined) selected.push(pos)
  }
  selected.sort((a, b) => a - b)
  return selected.map((pos) => graph.components[pos] as ResolvedComponent)
}

function projectMember(
  graph: DependencyGraph,
  member: ResolvedComponent,
  index: WorkspaceIndex,
): DependencyGraph {
  // A sibling's build tools are not dependencies of the selected package.
  // Compute production reachability again here: a tool used in development
  // by this member may be a runtime dependency elsewhere in the monorepo.
  const memberRef = member.bomRef
  const { development, unmatched, positions } = index
  // Follow the original pnpm snapshot routes before projecting them back
  // to releases. Following the merged graph would leak sibling peers.
  const contexts = graph.pnpmContexts
  const componentRef = (id: string) => contexts?.get(id)?.ref ?? id
  const outgoing = (id: string) => contexts?.get(id)?.targets ?? graph.edges.get(id) ?? []
  function runtimeTargets(ref: string) {
    const route = contexts?.get(ref)
    const dev = route ? (route.dev.length ? new Set(route.dev) : undefined) : development.get(ref)
    const targets = outgoing(ref)
    return dev ? targets.filter((target) => !dev.has(target)) : targets
  }
  function walk(roots: string[]) {
    const seen = new Set<string>()
    const queue = [...roots]
    for (const ref of queue) {
      if (seen.has(ref) || ref === memberRef) continue
      seen.add(ref)
      for (const next of runtimeTargets(ref)) queue.push(next)
    }
    return seen
  }
  const roots = outgoing(memberRef)
  const runtime = runtimeTargets(memberRef)
  const direct = new Set(roots.map(componentRef))
  const productionStates = walk(runtime)
  const states = roots.length !== runtime.length ? walk(roots) : productionStates
  const project = (nodes: Set<string>) => (contexts ? new Set([...nodes].map(componentRef)) : nodes)
  const production = project(productionStates)
  const reachable = states === productionStates ? production : project(states)
  const selected = inGraphOrder(graph, reachable, positions)
  const locations = new Set(selected.map((c) => c.location))
  const scopedContexts: NonNullable<DependencyGraph['pnpmContexts']> = new Map()
  const scopedTargets = new Map<string, Set<string>>()
  if (contexts) {
    for (const id of states) {
      const route = contexts.get(id)
      if (!route) continue
      const targets = runtimeTargets(id)
      locations.add(route.location)
      scopedContexts.set(id, { ...route, targets, dev: [] })
      const union = scopedTargets.get(route.ref) ?? new Set<string>()
      for (const target of targets) union.add(componentRef(target))
      scopedTargets.set(route.ref, union)
    }
    const root = contexts.get(memberRef)
    if (root) scopedContexts.set(memberRef, root)
  }
  const inScope = (owner: string, dev = false) =>
    owner === member.location || (!dev && locations.has(owner))
  const components: ResolvedComponent[] = []
  const edges = new Map<string, string[]>()
  edges.set(member.bomRef, [...direct].sort())
  for (const pkg of selected) {
    const component = {
      ...pkg,
      direct: direct.has(pkg.bomRef),
      dev: pkg.dev || !production.has(pkg.bomRef),
    }
    delete component.devDependencies
    if (component.incomingKinds) {
      const active = scopedDeclarations(
        component.incomingKinds,
        memberRef,
        states,
        index.declarations,
      )
      if (active.length) component.kinds = [...new Set(active.map((edge) => edge.kind))].sort()
      if (component.kinds.length > 1 && active.length) component.incomingKinds = active
      else delete component.incomingKinds
    }
    if (component.requests) {
      component.requests = component.requests.filter((r) => inScope(r.from, r.dev))
      if (!component.requests.length) delete component.requests
    }
    if (component.localLinks && graph.packageManager === 'pnpm') {
      component.localLinks = component.localLinks.filter((link) => {
        const owner = link.slice(0, link.lastIndexOf('node_modules/')).replace(/\/$/, '')
        return inScope(owner)
      })
      if (!component.localLinks.length) delete component.localLinks
    }
    components.push(component)
    const routed = scopedTargets.get(pkg.bomRef)
    edges.set(
      pkg.bomRef,
      routed
        ? [...routed].sort()
        : runtimeTargets(pkg.bomRef).filter(
            (target) => reachable.has(target) || target === member.bomRef,
          ),
    )
  }

  if (scopedContexts.size) applySnapshotLicenses(components, scopedContexts)
  return {
    packageManager: graph.packageManager,
    projectDir: graph.projectDir,
    ...(graph.source ? { source: graph.source } : {}),
    root: {
      bomRef: member.bomRef,
      name: member.name,
      version: member.version,
      purl: member.purl,
      licenses: member.licenses,
    },
    components,
    edges,
    ...(scopedContexts.size ? { pnpmContexts: scopedContexts } : {}),
    includeDev: graph.includeDev,
    // Sibling members this one depends on. They stay components, because from
    // here they are dependencies like any other — just ones you can fix yourself.
    workspaces: components.filter((component) => component.workspace).map((c) => c.name),
    notes: graph.notes.length ? notesFor(graph, components, inScope, unmatched) : [],
  }
}

/**
 * Keep the notes that are about this slice.
 *
 * A note that names a package outside the member's subtree is noise here. But a
 * missing edge is scoped to its requesting installation. Keep notes with
 * no owner and no known package so that they cannot silently disappear.
 */
function notesFor(
  graph: DependencyGraph,
  components: readonly ResolvedComponent[],
  inScope: (owner: string, dev: boolean) => boolean,
  unmatched: ReadonlySet<string>,
): ResolveNote[] {
  const inSlice = new Set<string>()
  const aliases = new Map<string, ResolveNote>()
  for (const component of components) {
    inSlice.add(component.name)
    inSlice.add(`${component.name}@${component.version}`)
    if (component.requests) {
      const names = aliasNames(component)
      if (names.length) {
        const note = aliasNote(component, names)
        aliases.set(note.subject, note)
      }
    }
  }
  return graph.notes.flatMap((note) => {
    // Stored warnings lack issuer locations, so an imported workspace cannot rule them out.
    if (note.reported) return [note]
    if (note.locations) {
      const locations = note.locations.filter((location) => inScope(location, false))
      return locations.length ? [{ ...note, locations }] : []
    }
    if (
      note.requiredBy &&
      (note.kind === 'unresolved-dependency' || note.kind === 'local-dependency')
    ) {
      const requests = note.requiredBy.filter((r) => inScope(r.location, r.dev))
      return requests.length ? [unresolvedFor(note.subject, requests, note.kind)] : []
    }
    if (note.kind === 'aliased-dependency' && graph.packageManager !== 'npm' && !graph.source) {
      const alias = aliases.get(note.subject)
      return alias ? [alias] : []
    }
    return inSlice.has(note.subject) || unmatched.has(note.subject) ? [note] : []
  })
}
