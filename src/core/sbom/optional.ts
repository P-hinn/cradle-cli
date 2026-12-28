import type { DependencyGraph, ResolvedComponent } from '../../types/index.js'

export const OPTIONAL_FOR = 'cradle:optionalFor'
export const OPTIONAL_COMMENT = 'cradle:optional=true'

/** In a projected release graph several aliases or peer contexts can
 * describe one edge. It is optional only if all of them agree. */
export function optionalParents(graph: DependencyGraph) {
  const result = new Map<string, true | Set<string>>()
  for (const component of graph.components) {
    // Older JavaScript callers of diffSboms also supply projections without
    // dependency kinds. Missing annotations cannot establish optionality.
    if (!component.kinds?.includes('optional')) continue
    if (component.kinds.length === 1) {
      result.set(component.bomRef, true)
      continue
    }
    const parents = new Set<string>()
    const required = new Set<string>()
    for (const { from, kind } of component.incomingKinds ?? []) {
      const owner = graph.pnpmContexts?.get(from)?.ref ?? from
      if (graph.edges.has(owner)) (kind === 'optional' ? parents : required).add(owner)
    }
    for (const owner of required) parents.delete(owner)
    if (parents.size) result.set(component.bomRef, parents)
  }
  return result
}

/** Flat inventories can mark a component optional without identifying a
 * declaring package. Preserve the scope without manufacturing an edge. */
export function standaloneOptionals(
  graph: DependencyGraph,
  optional: ReturnType<typeof optionalParents>,
) {
  const refs = new Set<string>()
  for (const [ref, parents] of optional) if (parents === true) refs.add(ref)
  for (const targets of graph.edges.values()) {
    if (!refs.size) break
    for (const target of targets) refs.delete(target)
  }
  return refs
}

/** Restore mixed edges only when the supplied graph links the two refs.
 * An annotation alone cannot introduce an installation or a relationship. */
export function restoreOptionalParents(
  components: ResolvedComponent[],
  edges: DependencyGraph['edges'],
  optional: Map<string, Set<string>>,
) {
  if (!optional.size) return
  const byRef = new Map(components.map((c) => [c.bomRef, c]))
  for (const [from, targets] of edges) {
    const owner = byRef.get(from)
    const dev = owner?.devDependencies && new Set(owner.devDependencies)
    for (const target of targets) {
      const parents = optional.get(target)
      if (!parents) continue
      const component = byRef.get(target)
      if (!component) continue
      const kind = dev?.has(target)
        ? 'dev'
        : parents.has(from)
          ? 'optional'
          : owner?.workspace
            ? 'workspace'
            : 'prod'
      component.incomingKinds ??= []
      component.incomingKinds.push({ from, kind })
    }
  }
  for (const component of components) {
    const records = component.incomingKinds
    if (!records) continue
    const kinds = new Set(records.map((r) => r.kind))
    if (kinds.has('optional')) component.kinds = [...kinds].sort()
    if (!kinds.has('optional') || kinds.size === 1) delete component.incomingKinds
  }
}
