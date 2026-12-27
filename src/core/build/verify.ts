import { fingerprint } from './analyze.js'
import type { ArtifactRecord, BuildAnalysis, BuildInputFile } from './types.js'

export interface FileDelta {
  path: string
  change: 'added' | 'removed' | 'changed'
  before: string | null
  after: string | null
}

export function fileChanges(before: ArtifactRecord[], after: ArtifactRecord[]) {
  const old = new Map(before.map((a) => [a.path, a]))
  const next = new Map(after.map((a) => [a.path, a]))
  const delta: FileDelta[] = []
  for (const path of [...new Set([...old.keys(), ...next.keys()])].sort()) {
    const a = old.get(path)
    const b = next.get(path)
    if (a?.sha256 === b?.sha256 && a?.bytes === b?.bytes) continue
    delta.push({
      path,
      change: a ? (b ? 'changed' : 'removed') : 'added',
      before: a?.sha256 ?? null,
      after: b?.sha256 ?? null,
    })
  }
  return delta
}

export interface FileAttribution {
  path: string
  kind: 'code' | 'asset'
  /** Component references, scoped to this output. No inference about unassigned bytes. */
  confirmed: string[]
  buildOnly: string[]
  unresolved: string[]
}
export interface ArtifactCoverage {
  outputs: FileAttribution[]
  withConfirmations: number
  buildOnly: number
  unattributed: number
}

/** Invert the component evidence without transferring a confirmation to another
 * chunk. Sidecars and metadata remain in the file verification boundary. */
export function artifactCoverage(analysis: BuildAnalysis): ArtifactCoverage {
  const outputs: FileAttribution[] = []
  for (const file of analysis.artifacts) {
    if (file.kind !== 'code' && file.kind !== 'asset') continue
    outputs.push({ path: file.path, kind: file.kind, confirmed: [], buildOnly: [], unresolved: [] })
  }
  const byPath = new Map(outputs.map((row) => [row.path, row]))
  for (const c of analysis.components) {
    const rank = new Map<string, number>()
    for (const e of c.evidence) {
      if (!e.artifact || !byPath.has(e.artifact) || e.signal === 'zero' || e.signal === 'external')
        continue
      const strength =
        e.disputed || !c.version
          ? 0
          : c.delivery === 'confirmed' && (e.signal === 'copied' || e.signal === 'mapped')
            ? 2
            : e.signal === 'rendered' &&
                (c.state === 'BUILD_INCLUDED' || c.delivery === 'confirmed')
              ? 1
              : 0
      rank.set(e.artifact, Math.max(strength, rank.get(e.artifact) ?? 0))
    }
    for (const [path, strength] of rank) {
      const row = byPath.get(path)
      if (row)
        row[strength === 2 ? 'confirmed' : strength === 1 ? 'buildOnly' : 'unresolved'].push(c.ref)
    }
  }
  const withConfirmations = outputs.filter((row) => row.confirmed.length > 0).length
  const buildOnly = outputs.filter(
    (row) => !row.confirmed.length && row.buildOnly.length > 0,
  ).length
  return {
    outputs,
    withConfirmations,
    buildOnly,
    unattributed: outputs.length - withConfirmations - buildOnly,
  }
}

export interface ArtifactVerification {
  schemaVersion: 1
  project: BuildAnalysis['project']
  status: 'match' | 'different' | 'unverifiable'
  expectedFiles: number
  actualFiles: number
  changes: FileDelta[]
  evidence: BuildAnalysis['summary']
  referenceCoverage: ArtifactCoverage
  issues: BuildAnalysis['issues']
}

/** Compare file sets in both directions. Never follow paths supplied by the snapshot. */
export function verifyArtifact(
  analysis: BuildAnalysis,
  artifacts: readonly BuildInputFile[],
): ArtifactVerification {
  const actual = fingerprint(artifacts)
  const changes = fileChanges(analysis.artifacts, actual)
  const payload = analysis.artifacts.some((a) => a.kind === 'code' || a.kind === 'asset')
  return {
    schemaVersion: 1,
    project: analysis.project,
    status: !payload ? 'unverifiable' : changes.length ? 'different' : 'match',
    expectedFiles: analysis.artifacts.length,
    actualFiles: actual.length,
    changes,
    evidence: analysis.summary,
    referenceCoverage: artifactCoverage(analysis),
    issues: analysis.issues,
  }
}
