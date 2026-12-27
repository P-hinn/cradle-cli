import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import { CradleError } from '../errors.js'
import { record, size } from './adapters/common.js'
import { decide, summarizeBuild } from './decision.js'
import { localPath } from './identity.js'
import { type BuildProvenance, provenanceSummary } from './provenance.js'
import { BUILD_STATES, type BuildAnalysis } from './types.js'

const providers = new Set([
  'sourcemap',
  'artifact',
  'installation',
  'lockfile',
  'manifest',
  'vite',
  'rollup',
  'esbuild',
  'webpack',
])
const signals = new Set([
  'declared',
  'resolved',
  'input',
  'facade',
  'rendered',
  'zero',
  'external',
  'mapped',
  'listed',
  'copied',
  'discarded',
  'unbound',
])
const sha = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)
const strings = (v: unknown) => Array.isArray(v) && v.every((item) => typeof item === 'string')
const canonical = (path: unknown) =>
  typeof path === 'string' &&
  !path.includes('\\') &&
  localPath(path) &&
  posix.normalize(path) === path

/** Decode an untrusted snapshot. Validation is not authentication. */
export function parseBuildAnalysis(raw: string, source = 'analysis.json'): BuildAnalysis {
  const error = new CradleError(
    `Invalid or inconsistent build analysis in ${source}.`,
    'Supply an unmodified schema 1 analysis.json from cradle analyze-build.',
  )
  let document: BuildAnalysis
  try {
    document = JSON.parse(raw) as BuildAnalysis
  } catch {
    throw error
  }
  const d = document
  if (
    d?.schemaVersion !== 1 ||
    d.kind !== 'cradle-build' ||
    !sha(d.graphSha256) ||
    typeof d.project?.name !== 'string' ||
    !d.project.name ||
    typeof d.project.version !== 'string' ||
    !['all', 'production'].includes(d.scope) ||
    !['lockfile', 'metadata', 'sourcemap', 'combined'].includes(d.method) ||
    (d.directory !== '.' && !canonical(d.directory)) ||
    typeof d.completeMetadata !== 'boolean' ||
    !Array.isArray(d.artifacts) ||
    !Array.isArray(d.components) ||
    !Array.isArray(d.issues) ||
    !Array.isArray(d.inputs) ||
    !record(d.summary) ||
    !record(d.summary.states)
  )
    throw error
  if (d.completeMetadata && (d.issues.length || d.components.some((c) => c?.conflicts?.length)))
    throw error
  const paths = new Set<string>()
  for (const item of d.artifacts) {
    if (
      !canonical(item?.path) ||
      paths.has(item.path) ||
      !size(item.bytes) ||
      !sha(item.sha256) ||
      !['code', 'asset', 'map', 'metadata'].includes(item.kind)
    )
      throw error
    paths.add(item.path)
  }
  for (const i of d.inputs)
    if (
      !canonical(i?.path) ||
      !providers.has(i.provider) ||
      (i.sha256 !== undefined && !sha(i.sha256))
    )
      throw error
  for (const issue of d.issues)
    if (
      typeof issue?.code !== 'string' ||
      typeof issue.origin !== 'string' ||
      typeof issue.detail !== 'string'
    )
      throw error
  const refs = new Set<string>()
  for (const c of d.components) {
    if (
      typeof c?.ref !== 'string' ||
      !c.ref ||
      refs.has(c.ref) ||
      typeof c.name !== 'string' ||
      !c.name ||
      !(c.version === null || typeof c.version === 'string') ||
      !(c.location === null || typeof c.location === 'string') ||
      !BUILD_STATES.includes(c.state) ||
      !Array.isArray(c.stages) ||
      !c.stages.every((v) => BUILD_STATES.includes(v)) ||
      !strings(c.uncertainties) ||
      !strings(c.conflicts) ||
      !Array.isArray(c.evidence) ||
      !c.evidence.length
    )
      throw error
    refs.add(c.ref)
    for (const item of c.evidence) {
      if (
        !providers.has(item?.provider) ||
        typeof item.origin !== 'string' ||
        typeof item.detail !== 'string' ||
        !signals.has(item.signal) ||
        (item.disputed !== undefined && item.disputed !== true) ||
        !['strong', 'moderate', 'weak'].includes(item.reliability) ||
        (item.module !== undefined && typeof item.module !== 'string') ||
        (item.sourceSha256 !== undefined && !sha(item.sourceSha256)) ||
        (item.matchedSource !== undefined &&
          (!item.sourceSha256 || !canonical(item.matchedSource))) ||
        (item.sourceModule !== undefined &&
          (!['mapped', 'unbound'].includes(item.signal) ||
            typeof item.sourceModule !== 'string')) ||
        (item.artifact !== undefined && !paths.has(item.artifact)) ||
        (item.bytes !== undefined && !size(item.bytes)) ||
        (item.positions !== undefined && !size(item.positions))
      )
        throw error
      if (
        (item.signal === 'mapped' &&
          (!item.artifact || !item.positions || item.provider !== 'sourcemap')) ||
        (item.signal === 'copied' &&
          (!item.artifact || !item.bytes || item.provider !== 'artifact')) ||
        (item.signal === 'rendered' && !item.artifact)
      )
        throw error
    }
    const recomputed = {
      ...c,
      evidence: c.evidence.map(({ disputed: _, ...e }) => e),
      conflicts: [...c.conflicts],
      uncertainties: [],
    } as typeof c
    decide(recomputed, d.completeMetadata)
    if (
      recomputed.state !== c.state ||
      recomputed.evidence.some((e, i) => e.disputed !== c.evidence[i]?.disputed) ||
      JSON.stringify(recomputed.stages) !== JSON.stringify(c.stages) ||
      recomputed.conflicts.length !== c.conflicts.length
    )
      throw error
    const has = (signal: string) => c.evidence.some((e) => e.signal === signal)
    const expected =
      c.state === 'ARTIFACT_CONFIRMED'
        ? 'confirmed'
        : c.state === 'EXCLUDED'
          ? 'excluded'
          : 'unknown'
    if (
      c.delivery !== expected ||
      (c.state !== 'UNKNOWN' && !c.stages.includes(c.state)) ||
      (c.state === 'ARTIFACT_CONFIRMED' && (!c.version || !(has('mapped') || has('copied')))) ||
      (c.state === 'EXCLUDED' &&
        (!d.completeMetadata ||
          !c.version ||
          !(has('zero') || has('external') || has('discarded')) ||
          has('mapped') ||
          has('copied') ||
          has('rendered'))) ||
      (c.state === 'BUILD_INCLUDED' && !has('rendered')) ||
      (c.state === 'DECLARED' && !has('declared')) ||
      (c.state === 'RESOLVED' && !has('resolved'))
    )
      throw error
  }
  const computed = summarizeBuild(d.components)
  if (
    BUILD_STATES.some((s) => d.summary.states[s] !== computed.states[s]) ||
    d.summary.confirmed !== computed.confirmed ||
    d.summary.unresolved !== computed.unresolved ||
    d.summary.excluded !== computed.excluded ||
    d.summary.conflicts !== computed.conflicts
  )
    throw error
  return d
}

/** Bind a BOM to the entire evidence snapshot, including detached inputs.
 * JSON whitespace and object key order are immaterial. Array order is retained. */
export function analysisDigest(analysis: BuildAnalysis) {
  const serialized = JSON.stringify(analysis, (_key, value: unknown) =>
    record(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, value[key]]),
        )
      : value,
  )
  return createHash('sha256').update(serialized).digest('hex')
}

export function serializeInventory(build: BuildProvenance) {
  return JSON.stringify({
    ...provenanceSummary(build),
    analysisSha256: analysisDigest(build.analysis),
  })
}
