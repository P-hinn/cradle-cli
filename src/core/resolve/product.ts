import type { DependencyGraph, RootComponent } from '../../types/index.js'

/** Graph readers preserve the v1 fallback for callers that inspect root.version.
 * Evidence and reports must distinguish a missing version from a real 0.0.0. */
export function productIdentity(root: RootComponent) {
  return { name: root.name, version: root.versionMissing ? '' : root.version }
}

export function reportingGraph(graph: DependencyGraph): DependencyGraph {
  const { root } = graph
  if (!root.versionMissing || root.version === '') return graph
  return { ...graph, root: { ...root, ...productIdentity(root) } }
}
