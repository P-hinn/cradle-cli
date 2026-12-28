import { createHash } from 'node:crypto'
import type { DependencyGraph, ResolvedComponent } from '../../types/index.js'
import { CradleError } from '../errors.js'
import { reportingGraph } from '../resolve/product.js'
import { exactNpmPurl } from '../sbom/purl.js'
import type { BuildAnalysis, BuildComponent } from './types.js'

// Bind the normalized resolution, not the machine-specific checkout path.
export function graphDigest(graph: DependencyGraph) {
  const sorted = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
  const rows = graph.components
    .map((c) => [
      c.bomRef,
      c.name,
      c.version,
      c.location,
      c.dev,
      c.workspace,
      c.hashes,
      ...(c.localLinks?.toSorted() ?? []),
      ...(c.localDirectory && c.localDirectory !== c.location
        ? [{ localDirectory: c.localDirectory }]
        : []),
      ...(c.requests?.length
        ? [{ requests: c.requests.map((r) => JSON.stringify([r.from, r.name, r.dev])).sort() }]
        : []),
    ])
    .sort((a, b) => sorted(String(a[0]), String(b[0])))
  const edges = [...graph.edges]
    .sort(([a], [b]) => sorted(a, b))
    .map(([from, targets]) => [from, [...targets].sort()])
  const contexts = graph.pnpmContexts
    ? [...graph.pnpmContexts]
        .sort(([a], [b]) => sorted(a, b))
        .map(([id, c]) => [
          id,
          c.ref,
          c.location,
          c.snapshot,
          c.targets.toSorted(),
          c.dev.toSorted(),
        ])
    : []
  return createHash('sha256')
    .update(
      JSON.stringify([
        graph.root.bomRef,
        graph.packageManager,
        rows,
        edges,
        ...(contexts.length ? [contexts] : []),
      ]),
    )
    .digest('hex')
}

export interface BuildProvenance {
  analysis: BuildAnalysis
  /** Only emit confirmed components. The remaining graph is an induced subgraph. */
  confirmedOnly?: boolean
}

export function evidenceIndex(source: DependencyGraph, build?: BuildProvenance) {
  const graph = reportingGraph(source)
  if (!build) return { graph, entries: new Map<string, BuildComponent>() }
  const { analysis } = build
  const entries = new Map(
    analysis.components.filter((c) => c.stages.includes('RESOLVED')).map((c) => [c.ref, c]),
  )
  if (
    graph.source ||
    analysis.graphSha256 !== graphDigest(graph) ||
    graph.root.name !== analysis.project.name ||
    graph.root.version !== analysis.project.version ||
    analysis.scope !== (graph.includeDev ? 'all' : 'production') ||
    entries.size !== graph.components.length ||
    !graph.components.every((c) => {
      const row = entries.get(c.bomRef)
      return (
        row?.name === c.name && row.version === (c.version || null) && row.location === c.location
      )
    })
  ) {
    throw new CradleError(
      'Build analysis does not match the project, scope or installations.',
      'Generate fresh evidence for this lockfile, workspace and dependency scope.',
    )
  }
  if (!build.confirmedOnly) return { graph, entries }
  const components = graph.components.filter((c) => entries.get(c.bomRef)?.delivery === 'confirmed')
  for (const row of analysis.components) {
    if (
      row.delivery !== 'confirmed' ||
      !row.location ||
      !row.version ||
      !row.ref.startsWith('artifact:') ||
      !row.evidence.some((e) => e.signal === 'copied')
    )
      continue
    const copy: ResolvedComponent = {
      bomRef: row.ref,
      name: row.name,
      version: row.version,
      purl: exactNpmPurl(row.name, row.version),
      location: row.location,
      licenses: [],
      licenseUnknown: true,
      hashes: [],
      direct: false,
      dev: false,
      workspace: false,
      kinds: [],
    }
    entries.set(row.ref, row)
    components.push(copy)
  }
  const keep = new Set([graph.root.bomRef, ...components.map((c) => c.bomRef)])
  const edges = new Map<string, string[]>()
  for (const [from, targets] of graph.edges)
    if (keep.has(from))
      edges.set(
        from,
        targets.filter((ref) => keep.has(ref)),
      )
  for (const c of components) if (!edges.has(c.bomRef)) edges.set(c.bomRef, [])
  return {
    entries,
    graph: {
      ...graph,
      components: components.map((c) =>
        c.devDependencies
          ? { ...c, devDependencies: c.devDependencies.filter((ref) => keep.has(ref)) }
          : c,
      ),
      workspaces: components.filter((c) => c.workspace).map((c) => c.name),
      edges,
    },
  }
}

export function provenanceSummary(build: BuildProvenance) {
  return {
    inventory: build.confirmedOnly ? 'confirmed' : 'resolved',
    method: build.analysis.method,
    ...(build.analysis.reviewReexports ? { reviewReexports: true } : {}),
    ...(build.analysis.reviewVersions ? { reviewVersions: true } : {}),
    graphSha256: build.analysis.graphSha256,
    unresolved: build.analysis.summary.unresolved,
    conflicts: build.analysis.summary.conflicts,
    issues: build.analysis.issues.length,
    directory: build.analysis.directory,
    artifacts: build.analysis.artifacts.map(({ path, sha256 }) => ({ path, sha256 })),
  }
}

export function componentProvenance(row: BuildComponent) {
  const locations =
    row.delivery === 'confirmed'
      ? [
          ...new Set(
            row.evidence.flatMap((e) =>
              !e.disputed && (e.signal === 'mapped' || e.signal === 'copied') && e.artifact
                ? [e.artifact]
                : [],
            ),
          ),
        ].sort()
      : []
  return {
    state: row.state,
    delivery: row.delivery,
    locations,
    conflicts: row.conflicts,
    uncertainties: row.uncertainties,
    evidence: row.evidence.map(
      ({
        origin,
        provider,
        signal,
        reliability,
        disputed,
        artifact,
        candidateArtifacts,
        module,
        sourceModule,
        sourceSha256,
        matchedSource,
        dataEntry,
        positions,
        bytes,
      }) => ({
        origin,
        provider,
        signal,
        reliability,
        disputed,
        artifact,
        candidateArtifacts,
        module,
        sourceModule,
        sourceSha256,
        matchedSource,
        dataEntry,
        positions,
        bytes,
      }),
    ),
  }
}
