import type { DependencyGraph, Finding, ResolvedComponent, Severity } from '../../types/index.js'
import { npmReleases } from './affected.js'
import { packageKey } from './osv.js'
import type { OsvVulnerability } from './osv-types.js'
import { normalizeSeverity, severityRank } from './severity.js'

/**
 * Turn raw OSV advisories into findings a human can act on.
 *
 * The part that matters for triage is the path: knowing that a vulnerable
 * package sits three levels down behind a dependency you chose deliberately is
 * the difference between "upgrade this" and "there is nothing I can do here".
 */
export function resolveFindings(
  graph: DependencyGraph,
  byPackage: ReadonlyMap<string, OsvVulnerability[]>,
): Finding[] {
  if (!byPackage.size) return []
  const affected = []
  const releases = new Map<string, ReturnType<typeof describe>[]>()
  const dependents = new Map<string, Set<string>>()
  for (const component of graph.components) {
    if (!component.version) continue
    const key = packageKey(component.name, component.version)
    let vulnerabilities = releases.get(key)
    if (!vulnerabilities) {
      const records = byPackage.get(key)
      if (!records?.length) continue
      // Multiple installations share the advisory details, while each
      // occurrence has its own identity, dependents and dependency path.
      vulnerabilities = records.map((record) => describe(record, component))
      releases.set(key, vulnerabilities)
    }
    affected.push({ component, vulnerabilities })
    dependents.set(component.bomRef, new Set())
  }
  if (!affected.length) return []

  const names = componentNames(graph)
  const parents = shortestPathParents(graph)
  for (const [from, targets] of graph.edges) {
    const fromName = names.get(from)
    if (fromName === undefined) continue
    for (const target of targets) dependents.get(target)?.add(fromName)
  }
  const findings: Finding[] = []
  for (const { component, vulnerabilities } of affected) {
    const path = []
    let ref: string | undefined = component.bomRef
    while (ref !== undefined) {
      path.push(names.get(ref) ?? ref)
      ref = parents.get(ref)
    }
    path.reverse()
    const directParents = [...(dependents.get(component.bomRef) ?? [])].sort()
    for (const vulnerability of vulnerabilities) {
      findings.push(toFinding(vulnerability, component, path, directParents))
    }
  }

  // Worst first, then by package, then by id — stable across runs.
  findings.sort(
    (a, b) =>
      severityRank(a.severity) - severityRank(b.severity) ||
      a.component.name.localeCompare(b.component.name) ||
      a.id.localeCompare(b.id),
  )
  return findings
}

function describe(vulnerability: OsvVulnerability, component: ResolvedComponent) {
  const { entries, fixedIn } = npmReleases(vulnerability, component)
  const rating = normalizeSeverity({ ...vulnerability, affected: entries })
  return { vulnerability, fixedIn, rating }
}

function toFinding(
  { vulnerability, fixedIn, rating }: ReturnType<typeof describe>,
  component: ResolvedComponent,
  path: readonly string[],
  dependents: readonly string[],
): Finding {
  const { severity, cvss, source } = rating
  const finding: Finding = {
    id: vulnerability.id,
    aliases: vulnerability.aliases ?? [],
    summary: vulnerability.summary ?? vulnerability.details?.split('\n', 1)[0] ?? '',
    severity,
    severitySource: source,
    component: {
      bomRef: component.bomRef,
      name: component.name,
      version: component.version,
      purl: component.purl,
      direct: component.direct,
    },
    path: [...path],
    dependents: [...dependents],
    references: vulnerability.references ?? [],
    osvUrl: `https://osv.dev/vulnerability/${vulnerability.id}`,
  }

  if (cvss !== undefined) finding.cvss = { ...cvss }
  if (fixedIn !== undefined) finding.fixedIn = fixedIn
  if (vulnerability.published !== undefined) finding.published = vulnerability.published
  if (vulnerability.modified !== undefined) finding.modified = vulnerability.modified

  return finding
}

/** Lowest higher fix candidate outside the advisory's affected npm releases. */
export function lowestFix(
  vulnerability: OsvVulnerability,
  component: Pick<ResolvedComponent, 'name' | 'version'>,
): string | undefined {
  return npmReleases(vulnerability, component).fixedIn
}

/**
 * The first parent seen in breadth-first order gives the shortest path. Store
 * one link per node so a deep chain needs linear space, reconstructing full
 * paths only for components with advisories.
 */
function shortestPathParents(graph: DependencyGraph): Map<string, string | undefined> {
  const parents = new Map<string, string | undefined>([[graph.root.bomRef, undefined]])
  const queue = [graph.root.bomRef]
  for (const current of queue) {
    for (const next of graph.edges.get(current) ?? []) {
      if (parents.has(next)) continue
      parents.set(next, current)
      queue.push(next)
    }
  }
  return parents
}

function componentNames(graph: DependencyGraph): Map<string, string> {
  const names = new Map<string, string>([[graph.root.bomRef, graph.root.name]])
  for (const component of graph.components) names.set(component.bomRef, component.name)
  return names
}

/** Count findings per severity, worst first, for the console and the report. */
export function countBySeverity(findings: readonly Finding[]): Map<Severity, number> {
  const counts = new Map<Severity, number>()
  for (const finding of findings) {
    counts.set(finding.severity, (counts.get(finding.severity) ?? 0) + 1)
  }
  return counts
}
