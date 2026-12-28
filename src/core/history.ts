import type { DependencyGraph, FindingsDocument, ReadinessReport } from '../types/index.js'
import { CradleError } from './errors.js'
import { parseJson } from './json.js'
import { isoTimestamp } from './validation.js'

/** History is opt-in. Keep aggregate counts only, without advisory details,
 * package lists, paths, policy contents or contact data. */
export interface ScanSnapshot {
  schemaVersion: 1
  timestamp: string
  project: { name: string; version: string }
  scope: 'all' | 'production'
  source: 'lockfile' | 'sbom'
  components: number
  missingLicenses: number
  openChecks: number
  vulnerabilities: {
    active: number
    critical: number
    high: number
    fixable: number
    suppressed: number
  } | null
}

export interface HistoryPoint extends ScanSnapshot {
  /** Compared to the preceding online scan of the same product, scope and source. */
  activeDelta: number | null
}

export function scanSnapshot(
  graph: DependencyGraph,
  document: FindingsDocument,
  readiness: ReadinessReport,
): ScanSnapshot {
  const { timestamp, project, scope, findings, suppressed } = document
  return {
    schemaVersion: 1,
    timestamp,
    project: { name: project.name, version: project.version },
    scope,
    source: graph.source ? 'sbom' : 'lockfile',
    components: graph.components.length,
    missingLicenses: graph.components.filter((c) => c.licenseUnknown).length,
    openChecks: readiness.counts.open,
    vulnerabilities: document.offline
      ? null
      : {
          active: findings.length,
          critical: findings.filter((f) => f.severity === 'critical').length,
          high: findings.filter((f) => f.severity === 'high').length,
          fixable: findings.filter((f) => f.fixedIn !== undefined).length,
          suppressed: suppressed.length,
        },
  }
}

function count(n: unknown) {
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
}

export function parseSnapshot(raw: string, path: string): ScanSnapshot {
  const error = new CradleError(
    `Invalid history entry in ${path}`,
    'Check the file or move it out of the history directory.',
  )
  let row: ScanSnapshot
  try {
    row = parseJson(raw, path) as ScanSnapshot
  } catch (cause) {
    if (cause instanceof CradleError) throw cause
    throw error
  }
  if (
    row?.schemaVersion !== 1 ||
    !Number.isFinite(isoTimestamp(row.timestamp)) ||
    typeof row.project?.name !== 'string' ||
    typeof row.project.version !== 'string' ||
    !['production', 'all'].includes(row.scope) ||
    !['lockfile', 'sbom'].includes(row.source) ||
    ![row.components, row.missingLicenses, row.openChecks].every(count) ||
    row.missingLicenses > row.components
  )
    throw error
  const v = row.vulnerabilities
  if (
    v !== null &&
    (!v ||
      ![v.active, v.high, v.critical, v.fixable, v.suppressed].every(count) ||
      v.critical + v.high > v.active ||
      v.fixable > v.active)
  )
    throw error
  // Keep private extensions out of exports and the report's embedded data.
  return {
    schemaVersion: 1,
    timestamp: row.timestamp,
    project: { name: row.project.name, version: row.project.version },
    scope: row.scope,
    source: row.source,
    components: row.components,
    missingLicenses: row.missingLicenses,
    openChecks: row.openChecks,
    vulnerabilities:
      v === null
        ? null
        : {
            active: v.active,
            critical: v.critical,
            high: v.high,
            fixable: v.fixable,
            suppressed: v.suppressed,
          },
  }
}

export function sameSeries(a: ScanSnapshot, b: ScanSnapshot): boolean {
  return a.project.name === b.project.name && a.source === b.source && a.scope === b.scope
}

export function buildHistory(snapshots: readonly ScanSnapshot[]): HistoryPoint[] {
  const last = new Map<string, number>()
  return snapshots
    .map((row) => ({ row, at: Date.parse(row.timestamp) }))
    .sort((a, b) => a.at - b.at)
    .map(({ row }) => {
      const key = JSON.stringify([row.project.name, row.scope, row.source])
      const previous = last.get(key)
      const active = row.vulnerabilities?.active
      if (active !== undefined) last.set(key, active)
      return {
        ...row,
        activeDelta: active === undefined || previous === undefined ? null : active - previous,
      }
    })
}
