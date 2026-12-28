import { parseJson } from '../json.js'
import { productIdentity } from '../resolve/product.js'
import { inspectSbom } from '../sbom/read.js'
import { isText } from '../validation.js'
import { list, record, size } from './adapters/common.js'
import { sortedUnique } from './decision.js'
import { evidenceDigest } from './document.js'
import { componentProvenance } from './provenance.js'
import type { BuildAnalysis, BuildComponent } from './types.js'

export interface QualityRow {
  ref: string
  name: string
  version: string
  license: boolean
  checksum: boolean
  linked: boolean
  /** Supplier-provided trace, not independently verified. */
  documented: boolean
  match: 'confirmed' | 'excluded' | 'unresolved' | 'outside' | 'not-checked'
}
export interface SbomQuality {
  schemaVersion: 1
  project: BuildAnalysis['project']
  format: 'cyclonedx' | 'spdx'
  components: QualityRow[]
  counts: {
    identified: number
    unidentified: number
    licenses: number
    checksums: number
    linked: number
    documented: number
  }
  comparison: {
    projectMatches: boolean
    /** Artifact, graph and evidence digests recorded by a Cradle inventory, if present. */
    binding: 'match' | 'different' | 'invalid' | 'unreported'
    /** When the header matches, do all installations carry the expected evidence? */
    inventoryMatches?: boolean
    confirmed: number
    covered: number
    missing: string[]
    excluded: string[]
    differentVersions: string[]
    unverified: string[]
  } | null
  notes: string[]
}

function inventoryBinding(
  doc: Record<string, unknown>,
  root: string,
  analysis: BuildAnalysis,
): 'resolved' | 'confirmed' | 'different' | 'invalid' | 'unreported' {
  const values: unknown[] = []
  const name = 'cradle:build:inventory'
  if (doc.spdxVersion) {
    for (const pkg of list(doc.packages)) {
      if (!record(pkg) || pkg.SPDXID !== root || typeof pkg.comment !== 'string') continue
      for (const line of pkg.comment.split('\n'))
        if (line.startsWith(`${name}=`)) values.push(line.slice(name.length + 1))
    }
  } else if (record(doc.metadata)) {
    for (const prop of list(doc.metadata.properties))
      if (record(prop) && prop.name === name) values.push(prop.value)
  }
  if (!values.length) return 'unreported'
  if (values.length !== 1 || typeof values[0] !== 'string') return 'invalid'
  try {
    const value: unknown = parseJson(values[0])
    if (
      !record(value) ||
      !Array.isArray(value.artifacts) ||
      (value.inventory !== 'confirmed' && value.inventory !== 'resolved') ||
      typeof value.directory !== 'string' ||
      typeof value.method !== 'string' ||
      (value.reviewReexports !== undefined && value.reviewReexports !== true) ||
      (value.reviewVersions !== undefined && value.reviewVersions !== true) ||
      !size(value.unresolved) ||
      !size(value.conflicts) ||
      !size(value.issues) ||
      typeof value.analysisSha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(value.analysisSha256) ||
      typeof value.graphSha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(value.graphSha256)
    )
      return 'invalid'
    const files = new Map<string, string>()
    for (const entry of value.artifacts) {
      if (
        !record(entry) ||
        typeof entry.path !== 'string' ||
        !entry.path ||
        files.has(entry.path) ||
        typeof entry.sha256 !== 'string' ||
        !/^[a-f0-9]{64}$/.test(entry.sha256)
      )
        return 'invalid'
      files.set(entry.path, entry.sha256)
    }
    return value.graphSha256 === analysis.graphSha256 &&
      value.directory === analysis.directory &&
      value.method === analysis.method &&
      value.reviewReexports === analysis.reviewReexports &&
      value.reviewVersions === analysis.reviewVersions &&
      value.unresolved === analysis.summary.unresolved &&
      value.conflicts === analysis.summary.conflicts &&
      value.issues === analysis.issues.length &&
      files.size === analysis.artifacts.length &&
      analysis.artifacts.every((f) => files.get(f.path) === f.sha256) &&
      value.analysisSha256 === evidenceDigest(analysis)
      ? value.inventory
      : 'different'
  } catch {
    return 'invalid'
  }
}

function suppliedTrace(doc: Record<string, unknown>, bind: boolean) {
  const refs = new Set<string>()
  const claims = new Map<string, string>()
  const spdx = 'spdxVersion' in doc
  const rows = [...list(spdx ? doc.packages : doc.components)]
  if (!spdx && record(doc.metadata) && record(doc.metadata.component))
    for (const child of list(doc.metadata.component.components)) rows.push(child)
  for (const item of rows) {
    if (!record(item)) continue
    if (!spdx) for (const child of list(item.components)) rows.push(child)
    const ref = spdx ? item.SPDXID : (item['bom-ref'] ?? item.purl)
    if (typeof ref !== 'string') continue
    const evidence = spdx ? undefined : item.evidence
    const declared = record(evidence) ? evidence.occurrences : undefined
    // A row without output evidence can legitimately omit both fields.
    // A malformed claim cannot stand in for an empty list in a bound SBOM.
    const validOccurrences =
      evidence === undefined ||
      (record(evidence) && (declared === undefined || Array.isArray(declared)))
    const occurrences = list(declared).map((entry) => (record(entry) ? entry.location : undefined))
    if (occurrences.some(isText)) refs.add(ref)
    const properties = list(item.properties).filter(record)
    const values = (name: string) => properties.filter((p) => p.name === name).map((p) => p.value)
    const prefix = 'cradle:build:provenance='
    const entries = spdx
      ? typeof item.comment === 'string'
        ? item.comment
            .split('\n')
            .filter((line) => line.startsWith(prefix))
            .map((line) => line.slice(prefix.length))
        : []
      : values('cradle:build:provenance')
    if (entries.length !== 1 || typeof entries[0] !== 'string') continue
    try {
      const trace: unknown = parseJson(entries[0])
      if (
        !record(trace) ||
        !list(trace.evidence).some((e) => record(e) && isText(e.origin) && isText(e.signal))
      )
        continue
      refs.add(ref)
      if (bind && validOccurrences) {
        const claim = spdx
          ? [trace]
          : [trace, values('cradle:build:state'), values('cradle:location'), occurrences.sort()]
        claims.set(ref, evidenceDigest(claim))
      }
    } catch {
      /* A free-text comment with this prefix is not a trace. */
    }
  }
  return { refs, claims }
}

/** Package/version coverage collapses duplicates. A bound inventory also has
 * to account for every installation, independent of generator-local ref IDs. */
function inventoryMatches(
  { doc, inventory, graph }: ReturnType<typeof inspectSbom>,
  claims: ReadonlyMap<string, string>,
  analysis: BuildAnalysis,
  scope: 'resolved' | 'confirmed',
) {
  // The graph defaults to production for supplier documents with no scope.
  // A bound Cradle inventory must carry the actual, unambiguous assertion.
  const scopes = inventory.metadata?.properties?.filter((p) => p.name === 'cradle:scope')
  if (scopes?.length !== 1 || scopes[0]?.value !== analysis.scope) return false
  const spdx = 'spdxVersion' in doc
  const rows = analysis.components.filter((row) =>
    scope === 'confirmed' ? row.delivery === 'confirmed' : row.stages.includes('RESOLVED'),
  )
  if (rows.length !== graph.components.length) return false
  // An unversioned workspace remains a graph node, with one note of its
  // own. A note from the source inventory still matters for quality,
  // but only new reader diagnostics indicate unaccounted-for rows.
  if (
    graph.notes.filter((note) => !note.reported).length !==
    rows.filter((row) => !row.version).length
  )
    return false
  const counts = new Map<string, number>()
  for (const row of rows) {
    const trace = componentProvenance(row)
    const claim = spdx ? [trace] : [trace, [row.state], [row.location], trace.locations]
    const key = JSON.stringify([row.name, row.version, evidenceDigest(claim)])
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  for (const c of graph.components) {
    const key = JSON.stringify([c.name, c.version || null, claims.get(c.bomRef)])
    const count = counts.get(key)
    if (!count) return false
    counts.set(key, count - 1)
  }
  return true
}

/** Field completeness is separate from coverage of independently supplied evidence.
 * Package/version sets are used for coverage. A supplier's bom-ref is local to that document. */
export function sbomQuality(raw: string, analysis?: BuildAnalysis): SbomQuality {
  const inspected = inspectSbom(raw, { projectDir: '.', path: 'SBOM' })
  const { graph, doc } = inspected
  const header = analysis ? inventoryBinding(doc, graph.root.bomRef, analysis) : 'unreported'
  const bound = header === 'confirmed' || header === 'resolved'
  const { refs: traced, claims } = suppliedTrace(doc, bound)
  const reachable = new Set<string>()
  const queue = [graph.root.bomRef]
  for (const id of queue) {
    if (reachable.has(id)) continue
    reachable.add(id)
    for (const child of graph.edges.get(id) ?? []) queue.push(child)
  }
  const installed = new Map<string, BuildComponent[]>()
  const confirmed = new Set<string>()
  const claimed = new Set<string>()
  const names = new Set<string>()
  for (const row of analysis?.components ?? []) {
    if (!row.version) continue
    const key = `${row.name}@${row.version}`
    const copies = installed.get(key) ?? []
    copies.push(row)
    installed.set(key, copies)
    if (row.delivery === 'confirmed') confirmed.add(key)
  }
  const components: QualityRow[] = graph.components
    .filter((c) => c.version)
    .map((c) => {
      const key = `${c.name}@${c.version}`
      claimed.add(key)
      names.add(c.name)
      const rows = installed.get(key)
      const match = !analysis
        ? 'not-checked'
        : !rows
          ? 'outside'
          : confirmed.has(key)
            ? 'confirmed'
            : rows.every((r) => r.delivery === 'excluded')
              ? 'excluded'
              : 'unresolved'
      return {
        ref: c.bomRef,
        name: c.name,
        version: c.version,
        license: !c.licenseUnknown,
        checksum: c.hashes.length > 0,
        linked: reachable.has(c.bomRef),
        documented: traced.has(c.bomRef),
        match,
      }
    })
  const project = productIdentity(graph.root)
  const missing = [...confirmed].filter((id) => !claimed.has(id)).sort()
  const count = (key: 'license' | 'checksum' | 'linked' | 'documented') =>
    components.filter((c) => c[key]).length
  const comparison: SbomQuality['comparison'] = analysis
    ? {
        binding: bound ? 'match' : header,
        ...(bound
          ? { inventoryMatches: inventoryMatches(inspected, claims, analysis, header) }
          : {}),
        projectMatches:
          analysis.project.name === project.name && analysis.project.version === project.version,
        confirmed: confirmed.size,
        covered: confirmed.size - missing.length,
        missing,
        excluded: sortedUnique(
          components.flatMap((c) => (c.match === 'excluded' ? [`${c.name}@${c.version}`] : [])),
        ),
        differentVersions: missing.filter((k) => names.has(k.slice(0, k.lastIndexOf('@')))),
        unverified: sortedUnique(
          components.flatMap((c) =>
            c.match === 'unresolved' || c.match === 'outside' ? [`${c.name}@${c.version}`] : [],
          ),
        ),
      }
    : null
  return {
    schemaVersion: 1,
    project,
    format: doc.spdxVersion ? 'spdx' : 'cyclonedx',
    components,
    counts: {
      identified: components.length,
      unidentified: graph.notes.filter(
        (n) => n.kind === 'unidentified-component' || n.kind === 'non-npm-component',
      ).length,
      licenses: count('license'),
      checksums: count('checksum'),
      linked: count('linked'),
      documented: count('documented'),
    },
    comparison,
    notes: graph.notes.map((n) => n.message),
  }
}

/** Shared release checks for verify-artifact and sbom-quality. */
export function comparisonFailures(
  match: SbomQuality['comparison'],
  strict: boolean,
  requireBinding: boolean,
) {
  const reasons: string[] = []
  if (
    requireBinding
      ? match?.binding !== 'match'
      : match?.binding === 'invalid' || match?.binding === 'different'
  )
    reasons.push('build-binding')
  if (match) {
    if ((requireBinding || strict) && match.inventoryMatches === false)
      reasons.push('component-provenance')
    if (!match.projectMatches) reasons.push('project-mismatch')
    if (match.missing.length) reasons.push('missing-confirmed')
    if (match.excluded.length) reasons.push('excluded')
    if (strict && match.unverified.length) reasons.push('unverified')
  }
  return reasons
}

export function qualityFailures(q: SbomQuality, options: { requireBinding?: boolean }): string[]
export function qualityFailures(q: SbomQuality): string[]
export function qualityFailures(q: SbomQuality, options: { requireBinding?: boolean } = {}) {
  const reasons: string[] = []
  const { counts: c, comparison: match } = q
  if (!c.identified) reasons.push('empty-inventory')
  if (q.notes.length) reasons.push('resolution-notes')
  if (c.licenses < c.identified) reasons.push('missing-license')
  if (c.checksums < c.identified) reasons.push('missing-checksum')
  if (c.linked < c.identified) reasons.push('unlinked')
  if (c.documented < c.identified) reasons.push('missing-trace')
  return [...reasons, ...comparisonFailures(match, true, options.requireBinding === true)]
}
