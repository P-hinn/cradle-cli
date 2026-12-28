import { type FileMeasurement, fingerprint } from './analyze.js'
import {
  type ArtifactRequirementResult,
  type ArtifactRequirements,
  compileRequirements,
  evaluateRequirements,
} from './requirements.js'
import type { BuildAnalysis, BuildComponent, BuildInputFile } from './types.js'

export interface FileDelta {
  path: string
  change: 'added' | 'removed' | 'changed'
  before: string | null
  after: string | null
}

export function fileChanges(before: readonly FileMeasurement[], after: readonly FileMeasurement[]) {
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

const strength = { unresolved: 0, buildOnly: 1, confirmed: 2 }
export type OutputAttribution = keyof typeof strength

/** Keep the strongest observation for each file of this installation.
 * No entry means there is no tied observation, never evidence of exclusion. */
export function componentAttribution(c: BuildComponent) {
  const rank = new Map<string, OutputAttribution>()
  for (const e of c.evidence) {
    for (const candidate of e.candidateArtifacts ?? [])
      if (!rank.has(candidate)) rank.set(candidate, 'unresolved')
    if (!e.artifact || e.signal === 'zero' || e.signal === 'external') continue
    let level: OutputAttribution = 'unresolved'
    if (!e.disputed && c.version) {
      if (c.delivery === 'confirmed' && (e.signal === 'copied' || e.signal === 'mapped'))
        level = 'confirmed'
      else if (
        e.signal === 'rendered' &&
        (c.state === 'BUILD_INCLUDED' || c.delivery === 'confirmed')
      )
        level = 'buildOnly'
    }
    const previous = rank.get(e.artifact)
    if (!previous || strength[level] > strength[previous]) rank.set(e.artifact, level)
  }
  return rank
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
    for (const [path, level] of componentAttribution(c)) byPath.get(path)?.[level].push(c.ref)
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
  /** Optional policy results. status above describes file equality only. */
  requirements?: ArtifactRequirementResult[]
}

/** Compare file sets in both directions. Never follow paths supplied by the snapshot. */
export function verifyArtifact(
  analysis: BuildAnalysis,
  artifacts: readonly BuildInputFile[],
  options: ArtifactRequirements = {},
): ArtifactVerification {
  return verifyMeasurements(analysis, fingerprint(artifacts), compileRequirements(options))
}

export function verifyMeasurements(
  analysis: BuildAnalysis,
  actual: readonly FileMeasurement[],
  requirements: ReturnType<typeof compileRequirements> = [],
): ArtifactVerification {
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
    ...(requirements.length
      ? { requirements: evaluateRequirements(analysis, requirements, payload && !changes.length) }
      : {}),
  }
}
