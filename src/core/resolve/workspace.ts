import type { DependencyGraph, ResolvedComponent, ResolveNote } from '../../types/index.js'
import { CradleError } from '../errors.js'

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
  const member = graph.components.find(
    (component) => component.workspace && component.name === name,
  )
  if (member === undefined) {
    const available = workspaceNames(graph)
    throw new CradleError(
      available.length === 0
        ? `${graph.root.name} has no workspace packages, so --workspace has nothing to select`
        : `No workspace package named '${name}'`,
      available.length === 0
        ? 'Run cradle without --workspace to scan the whole project.'
        : `This repository has: ${available.join(', ')}.`,
    )
  }

  // A sibling's build tools are not dependencies of the selected package.
  // Compute production reachability again here: a tool used in development
  // by this member may be a runtime dependency elsewhere in the monorepo.
  const memberRef = member.bomRef
  const development = new Map<string, Set<string>>()
  for (const pkg of graph.components) {
    if (pkg.devDependencies?.length) development.set(pkg.bomRef, new Set(pkg.devDependencies))
  }
  function runtimeTargets(ref: string) {
    const dev = development.get(ref)
    const targets = graph.edges.get(ref) ?? []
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
  const direct = new Set(graph.edges.get(member.bomRef) ?? [])
  const production = walk(runtimeTargets(member.bomRef))
  const reachable = member.devDependencies?.length ? walk([...direct]) : production
  const components: ResolvedComponent[] = []
  const edges = new Map<string, string[]>()
  edges.set(member.bomRef, [...direct].sort())
  for (const pkg of graph.components) {
    if (!reachable.has(pkg.bomRef)) continue
    const component = {
      ...pkg,
      direct: direct.has(pkg.bomRef),
      dev: pkg.dev || !production.has(pkg.bomRef),
    }
    delete component.devDependencies
    components.push(component)
    edges.set(
      pkg.bomRef,
      runtimeTargets(pkg.bomRef).filter(
        (target) => reachable.has(target) || target === member.bomRef,
      ),
    )
  }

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
    includeDev: graph.includeDev,
    // Sibling members this one depends on. They stay components, because from
    // here they are dependencies like any other — just ones you can fix yourself.
    workspaces: components.filter((component) => component.workspace).map((c) => c.name),
    notes: notesFor(graph, components),
  }
}

/**
 * Keep the notes that are about this slice.
 *
 * A note that names a package outside the member's subtree is noise here. But a
 * note that names nothing in the repository at all — an `unresolved-dependency`
 * has only a bare name, and by definition no component — must be kept, because
 * dropping it would hide it from every report rather than moving it to the right
 * one.
 */
function notesFor(graph: DependencyGraph, components: readonly ResolvedComponent[]): ResolveNote[] {
  const inSlice = new Set<string>()
  for (const component of components) {
    inSlice.add(component.name)
    inSlice.add(`${component.name}@${component.version}`)
  }
  const anywhere = new Set<string>()
  for (const component of graph.components) {
    anywhere.add(component.name)
    anywhere.add(`${component.name}@${component.version}`)
  }

  return graph.notes.filter((note) => inSlice.has(note.subject) || !anywhere.has(note.subject))
}
