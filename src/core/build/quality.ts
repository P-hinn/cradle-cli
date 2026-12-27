import { readSbom } from '../sbom/read.js'
import { list, record } from './adapters/common.js'
import { sortedUnique } from './decision.js'
import { analysisDigest } from './document.js'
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
): NonNullable<SbomQuality['comparison']>['binding'] {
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
    const value: unknown = JSON.parse(values[0])
    if (
      !record(value) ||
      !Array.isArray(value.artifacts) ||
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
      value.analysisSha256 === analysisDigest(analysis) &&
      files.size === analysis.artifacts.length &&
      analysis.artifacts.every((f) => files.get(f.path) === f.sha256)
      ? 'match'
      : 'different'
  } catch {
    return 'invalid'
  }
}

function suppliedTrace(doc: Record<string, unknown>) {
  const refs = new Set<string>()
  const rows = [...list(doc.components), ...list(doc.packages)]
  for (const item of rows) {
    if (!record(item)) continue
    for (const child of list(item.components)) rows.push(child)
    const ref = item['bom-ref'] ?? item.SPDXID ?? item.purl
    if (typeof ref !== 'string') continue
    if (
      record(item.evidence) &&
      list(item.evidence.occurrences).some(
        (e) => record(e) && typeof e.location === 'string' && e.location.trim(),
      )
    ) {
      refs.add(ref)
    }
    const property = list(item.properties).find(
      (p) => record(p) && p.name === 'cradle:build:provenance',
    )
    const prefix = 'cradle:build:provenance='
    const serialized = record(property)
      ? property.value
      : typeof item.comment === 'string'
        ? item.comment
            .split('\n')
            .find((line) => line.startsWith(prefix))
            ?.slice(prefix.length)
        : undefined
    if (typeof serialized !== 'string') continue
    try {
      const trace: unknown = JSON.parse(serialized)
      if (
        record(trace) &&
        list(trace.evidence).some(
          (e) => record(e) && typeof e.origin === 'string' && typeof e.signal === 'string',
        )
      )
        refs.add(ref)
    } catch {
      /* A free-text comment with this prefix is not a trace. */
    }
  }
  return refs
}

/** Field completeness is separate from coverage of independently supplied evidence.
 * Package/version sets are used for coverage. A supplier's bom-ref is local to that document. */
export function sbomQuality(raw: string, analysis?: BuildAnalysis): SbomQuality {
  const graph = readSbom(raw, { projectDir: '.', path: 'SBOM' })
  const doc = JSON.parse(raw) as Record<string, unknown>
  const traced = suppliedTrace(doc)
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
  const components: QualityRow[] = graph.components.map((c) => {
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
  const project = { name: graph.root.name, version: graph.root.version }
  const missing = [...confirmed].filter((id) => !claimed.has(id)).sort()
  const count = (key: 'license' | 'checksum' | 'linked' | 'documented') =>
    components.filter((c) => c[key]).length
  const comparison = analysis
    ? {
        binding: inventoryBinding(doc, graph.root.bomRef, analysis),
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

export function qualityFailures(q: SbomQuality) {
  const reasons: string[] = []
  const { counts: c, comparison: match } = q
  if (!c.identified) reasons.push('empty-inventory')
  if (q.notes.length) reasons.push('resolution-notes')
  if (c.licenses < c.identified) reasons.push('missing-license')
  if (c.checksums < c.identified) reasons.push('missing-checksum')
  if (c.linked < c.identified) reasons.push('unlinked')
  if (c.documented < c.identified) reasons.push('missing-trace')
  if (match) {
    if (match.binding === 'invalid' || match.binding === 'different') reasons.push('build-binding')
    if (!match.projectMatches) reasons.push('project-mismatch')
    if (match.missing.length) reasons.push('missing-confirmed')
    if (match.excluded.length) reasons.push('excluded')
    if (match.unverified.length) reasons.push('unverified')
  }
  return reasons
}
