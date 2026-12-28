import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import { CradleError } from '../errors.js'
import { parseJson } from '../json.js'
import { record, size } from './adapters/common.js'
import { copyAsset, possibleDataEntry } from './copies.js'
import { decide, summarizeBuild } from './decision.js'
import { artifactKind, conflictingDigest, copiedTree, localPath } from './identity.js'
import { copyLocation, MAX_SOURCE_BYTES } from './installed.js'
import { type BuildProvenance, provenanceSummary } from './provenance.js'
import { BUILD_STATES, type BuildAnalysis, type BuildEvidence, type BuildSignal } from './types.js'

const channels: Record<BuildEvidence['provider'], readonly BuildSignal[]> = {
  lockfile: ['resolved'],
  manifest: ['declared'],
  artifact: ['copied', 'unbound'],
  sourcemap: ['mapped', 'listed', 'facade', 'unbound'],
  installation: [], // A local file may corroborate a mapping, never prove delivery on its own.
  esbuild: ['input', 'rendered', 'zero', 'external', 'unbound', 'copied'],
  rollup: ['input', 'rendered', 'zero', 'external', 'facade', 'unbound', 'copied'],
  webpack: ['input', 'rendered', 'discarded', 'external', 'facade', 'unbound', 'copied'],
  vite: ['facade', 'unbound', 'copied'],
}
const providers = new Set(Object.keys(channels))
const bundlers = new Set(['esbuild', 'rollup', 'webpack', 'vite'])

/** Match a stored loader copy to the export record on the same component.
 * The manifest has no sizes. A metafile must account for the entire file. */
function loaderKey(item: BuildEvidence) {
  return JSON.stringify([
    item.provider,
    item.origin,
    item.module,
    item.artifact,
    item.provider === 'esbuild' ? item.bytes : undefined,
  ])
}
const sha = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)
const strings = (v: unknown) => Array.isArray(v) && v.every((item) => typeof item === 'string')
const canonical = (path: unknown, directory = false) =>
  typeof path === 'string' &&
  !path.includes('\\') &&
  (directory || !path.endsWith('/')) &&
  localPath(path) &&
  posix.normalize(path) === path

/** One physical input per provider. Repeated identical records in older
 * snapshots are harmless, differing bytes or logical destinations are not. */
export function indexInputs(inputs: BuildAnalysis['inputs']) {
  const result = new Map<string, BuildAnalysis['inputs'][number]>()
  for (const input of inputs) {
    const key = JSON.stringify([input.path, input.provider])
    const prior = result.get(key)
    if (prior && (prior.sha256 !== input.sha256 || prior.artifactPath !== input.artifactPath))
      throw new CradleError(
        'Conflicting records for one evidence file.',
        'Supply each input once per provider.',
      )
    result.set(key, input)
  }
  return result
}

/** Decode an untrusted snapshot. Validation is not authentication. */
export function parseBuildAnalysis(raw: string, source = 'analysis.json'): BuildAnalysis {
  const error = new CradleError(
    `Invalid or inconsistent build analysis in ${source}.`,
    'Supply an unmodified schema 1 analysis.json from cradle analyze-build.',
  )
  let document: BuildAnalysis
  try {
    document = parseJson(raw, source) as BuildAnalysis
  } catch (cause) {
    if (cause instanceof CradleError) throw cause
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
    (d.reviewReexports !== undefined && d.reviewReexports !== true) ||
    (d.reviewVersions !== undefined && d.reviewVersions !== true) ||
    (d.directory !== '.' && !canonical(d.directory, true)) ||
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
  const paths = new Map<string, BuildAnalysis['artifacts'][number]>()
  for (const item of d.artifacts) {
    if (
      !canonical(item?.path) ||
      paths.has(item.path) ||
      !size(item.bytes) ||
      !sha(item.sha256) ||
      (item.kind !== 'metadata' && item.kind !== artifactKind(item.path))
    )
      throw error
    paths.set(item.path, item)
  }
  for (const i of d.inputs)
    if (
      !canonical(i?.path) ||
      !providers.has(i.provider) ||
      (i.artifactPath !== undefined &&
        (i.provider !== 'sourcemap' || !canonical(i.artifactPath))) ||
      (i.sha256 !== undefined && !sha(i.sha256))
    )
      throw error
  const inputs = indexInputs(d.inputs)
  const metadata = [...inputs.values()].filter((i) => bundlers.has(i.provider))
  const available = new Set(metadata.map((i) => i.provider))
  const withMaps = d.method === 'combined' || d.method === 'sourcemap'
  if (metadata.length && d.method !== 'combined' && d.method !== 'metadata') throw error
  if (
    d.completeMetadata &&
    (metadata.length !== 1 ||
      available.has('vite') ||
      !d.artifacts.some((f) => f.kind === 'code' || f.kind === 'asset'))
  )
    throw error

  if (conflictingDigest(d.inputs, d.directory, paths)) throw error
  const installations = new Map<string, string>()
  for (const input of inputs.values()) {
    if (input.provider === 'installation' && input.sha256)
      installations.set(input.path, input.sha256)
  }
  for (const issue of d.issues)
    if (
      typeof issue?.code !== 'string' ||
      typeof issue.origin !== 'string' ||
      typeof issue.detail !== 'string'
    )
      throw error
  const tree = copiedTree(d.directory)
  const hasFile = (path: string) => paths.has(path)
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
    let loaders: Set<string> | undefined
    for (const item of c.evidence) {
      const forwarder = item?.signal === 'facade' && item.provider === 'sourcemap'
      if (
        !providers.has(item?.provider) ||
        typeof item.origin !== 'string' ||
        !item.origin ||
        typeof item.detail !== 'string' ||
        !channels[item.provider].includes(item.signal) ||
        (bundlers.has(item.provider) && !available.has(item.provider)) ||
        (item.provider === 'sourcemap' && !withMaps) ||
        (item.provider === 'artifact' && d.method !== 'combined') ||
        (item.signal === 'resolved' && (!c.location || item.module !== c.location)) ||
        (item.disputed !== undefined && item.disputed !== true) ||
        !['strong', 'moderate', 'weak'].includes(item.reliability) ||
        (item.module !== undefined && typeof item.module !== 'string') ||
        (['mapped', 'zero', 'rendered', 'copied', 'discarded', 'external'].includes(item.signal) &&
          !item.module) ||
        (item.sourceSha256 !== undefined && !sha(item.sourceSha256)) ||
        (item.matchedSource !== undefined &&
          (!item.sourceSha256 ||
            !canonical(item.matchedSource) ||
            installations.get(item.matchedSource) !== item.sourceSha256)) ||
        (item.sourceModule !== undefined &&
          ((!forwarder && !['mapped', 'unbound'].includes(item.signal)) ||
            typeof item.sourceModule !== 'string')) ||
        (item.artifact !== undefined && !paths.has(item.artifact)) ||
        (item.bytes !== undefined && !size(item.bytes)) ||
        (item.positions !== undefined && !size(item.positions))
      )
        throw error
      const candidates = item.candidateArtifacts
      if (
        candidates !== undefined &&
        (item.provider !== 'webpack' ||
          !['rendered', 'input', 'unbound'].includes(item.signal) ||
          item.artifact !== undefined ||
          item.bytes !== undefined ||
          item.positions !== undefined ||
          !strings(candidates) ||
          candidates.length < 2 ||
          new Set(candidates).size !== candidates.length ||
          candidates.some((path) => {
            const candidate = paths.get(path)
            return (
              !candidate ||
              (candidate.kind !== 'asset' && (candidate.kind !== 'code' || !candidate.bytes))
            )
          }))
      )
        throw error
      const file = item.artifact ? paths.get(item.artifact) : undefined
      if (
        item.dataEntry !== undefined &&
        (item.provider !== 'artifact' ||
          !file ||
          file.kind !== 'asset' ||
          tree.manifest(file.path) !== item.origin ||
          !paths.get(item.origin)?.bytes ||
          copyAsset(file.path, file.bytes) !== 'json' ||
          !possibleDataEntry(item.origin, file.path, item.dataEntry, hasFile))
      )
        throw error
      if (item.signal === 'copied') {
        if (
          !file?.bytes ||
          item.bytes !== file.bytes ||
          !item.module ||
          item.reliability !== 'strong' ||
          item.positions !== undefined
        )
          throw error
        if (item.provider === 'artifact') {
          const asset = file.kind === 'asset' ? copyAsset(file.path, file.bytes) : undefined
          if (
            (file.kind !== 'code' && !asset) ||
            (asset === 'json' && !item.dataEntry) ||
            // Earlier snapshots always used artifact-relative module paths.
            (item.module !== tree.module(file.path) && item.module !== file.path) ||
            !paths.get(item.origin)?.bytes ||
            tree.manifest(file.path) !== item.origin
          )
            throw error
        } else {
          const location = copyLocation(item.module, file.path)
          if (
            (file.kind !== 'code' && file.kind !== 'asset') ||
            file.bytes > MAX_SOURCE_BYTES ||
            (/\.wasm$/i.test(item.module) && file.bytes <= 8) ||
            ((item.provider === 'esbuild' || item.provider === 'vite') &&
              (file.kind !== 'asset' || !/\.wasm$/i.test(item.module))) ||
            d.method !== 'combined' ||
            (d.completeMetadata && item.provider !== 'esbuild') ||
            !inputs.has(JSON.stringify([item.origin, item.provider])) ||
            item.matchedSource !== item.module ||
            item.sourceSha256 !== file.sha256 ||
            !location ||
            !installations.has(`${location}/package.json`)
          )
            throw error
          if (item.provider === 'esbuild' || item.provider === 'vite') {
            loaders ??= new Set()
            loaders.add(loaderKey(item))
          }
        }
      }
      if (
        (forwarder && (!d.reviewReexports || !item.sourceSha256 || item.reliability !== 'weak')) ||
        ((item.signal === 'mapped' || forwarder) &&
          (file?.kind !== 'code' || !file.bytes || !item.positions)) ||
        (!candidates &&
          (item.signal === 'rendered' || item.signal === 'zero') &&
          (!file ||
            file.kind === 'metadata' ||
            file.kind === 'map' ||
            (file.kind === 'code' && !file.bytes) ||
            (item.provider === 'esbuild' && item.bytes === undefined) ||
            (item.bytes !== undefined &&
              (item.bytes > file.bytes || (item.bytes === 0) !== (item.signal === 'zero')))))
      )
        throw error
    }
    if (loaders) {
      for (const item of c.evidence) {
        // An ambiguous lockfile match can initially leave a loader
        // record unbound. The manifest check can resolve the copy.
        if (
          item.signal === 'unbound' ||
          (item.provider === 'vite' && item.signal === 'facade') ||
          (item.provider === 'esbuild' && item.signal === 'rendered')
        )
          loaders.delete(loaderKey(item))
      }
      if (loaders.size) throw error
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
      recomputed.delivery !== c.delivery ||
      recomputed.evidence.some((e, i) => e.disputed !== c.evidence[i]?.disputed) ||
      JSON.stringify(recomputed.stages) !== JSON.stringify(c.stages) ||
      JSON.stringify(recomputed.conflicts) !== JSON.stringify(c.conflicts)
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
export function evidenceDigest(data: object) {
  const serialized = JSON.stringify(data, (_key, value: unknown) =>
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
    analysisSha256: evidenceDigest(build.analysis),
  })
}
