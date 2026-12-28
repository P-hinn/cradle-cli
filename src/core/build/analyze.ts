import { isUtf8 } from 'node:buffer'
import { createHash } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { posix } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { CradleError } from '../errors.js'
import { productIdentity } from '../resolve/product.js'
import { readMetadata } from './adapters/index.js'
import { copiedPackages, hasCopiedPayload } from './copies.js'
import { decide, summarizeBuild } from './decision.js'
import {
  artifactKind,
  conflictingDigest,
  localPath,
  outputLookup,
  type ProjectRoot,
  relativeToCheckout,
  slash,
} from './identity.js'
import { copyLocation, matchInstalledSources } from './installed.js'
import { attribute } from './inventory.js'
import { readSourceMaps } from './maps.js'
import { graphDigest } from './provenance.js'
import { parseInputJson } from './read-file.js'
import type {
  ArtifactRecord,
  AssetSource,
  BuildAnalysis,
  BuildInput,
  BuildInputFile,
  BuildIssue,
  DetachedSourceMap,
  ModuleObservation,
} from './types.js'

export const digest = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex')

function checked(path: string, directory = false) {
  const key = posix.normalize(slash(path))
  if (directory && (path === '.' || key === './')) return '.'
  if (!localPath(key) || (!directory && key.endsWith('/')))
    throw new CradleError(
      `Invalid local artifact path: ${path}`,
      'Use a relative path inside the selected artifact directory.',
    )
  return directory ? key.replace(/\/$/, '') : key
}

export type FileMeasurement = Pick<ArtifactRecord, 'path' | 'bytes' | 'sha256'> & {
  /** Private CLI observation of the exact bytes hashed during this read. */
  payload?: true
}

/** Keep only text inputs for parsing. The CLI can validate a bounded data
 * entry or Wasm module during the initial read, then discard its bytes. */
export function needsContent(path: string) {
  return artifactKind(path) !== 'asset' || posix.basename(path) === 'package.json'
}

export function fingerprint(
  files: readonly BuildInputFile[],
  metadata: ReadonlySet<string> = new Set(),
  measured: readonly FileMeasurement[] = [],
): ArtifactRecord[] {
  const records: ArtifactRecord[] = []
  const seen = new Set<string>()
  const add = (file: FileMeasurement) => {
    const path = checked(file.path)
    if (seen.has(path))
      throw new CradleError(`Duplicate artifact path: ${path}`, 'Supply each file once.')
    seen.add(path)
    records.push({
      path,
      bytes: file.bytes,
      sha256: file.sha256,
      kind: metadata.has(path) ? 'metadata' : artifactKind(path),
    })
  }
  for (const { path, content } of files)
    add({ path, bytes: Buffer.byteLength(content), sha256: digest(content) })
  for (const asset of measured) add(asset)
  return records.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}

/** A plugin can describe an output more than once. Ignore ambiguous
 * origins and placeholders before doing any installation reads. */
function namedCopies(
  hints: AssetSource[],
  project: ProjectRoot,
  files: Map<string, BuildInputFile>,
): AssetSource[] {
  const origins = new Map<string, AssetSource>()
  for (const hint of hints) {
    const raw = hint.source && hint.source.length <= 8192 && slash(hint.source)
    const source =
      raw && !/(^|\/)\.\.(\/|$)/.test(raw)
        ? relativeToCheckout(raw.replace(/^\.\//, ''), project)
        : null
    const prior = origins.get(hint.file.path)
    if (!prior) origins.set(hint.file.path, { ...hint, source })
    else if (prior.source !== source) prior.source = null
  }
  return [...origins.values()].filter(({ file, source }) => {
    if (!source) return false
    // The CLI has already streamed opaque resources into digests. Check
    // the syntax of the matching local source within the installation budget.
    if (file.kind === 'asset') return !!copyLocation(source, file.path)
    const content = files.get(file.path)
    return !!content && hasCopiedPayload(content)
  })
}

function checkDigest(path: string, value: string | undefined) {
  if (value !== undefined && !/^[a-f0-9]{64}$/.test(value))
    throw new CradleError(`Invalid sha256 for ${path}.`, 'Supply a lowercase SHA-256 hex digest.')
}

function uniqueFiles<T extends { path: string; sha256?: string }>(files: readonly T[] = []) {
  const seen = new Map<string, T>()
  for (const file of files) {
    const path = checked(file.path)
    checkDigest(path, file.sha256)
    const normalized = { ...file, path }
    const previous = seen.get(path)
    if (previous && !isDeepStrictEqual(previous, normalized))
      throw new CradleError(`Conflicting evidence for ${path}.`, 'Supply one record per file.')
    seen.set(path, normalized)
  }
  return [...seen.values()]
}

/** Normalize API inputs before assigning origins so every generated path can
 * be read back by parseBuildAnalysis, including paths supplied on Windows. */
function normalizeInput(input: BuildInput): BuildInput {
  checkDigest(input.lockfile ?? 'lockfile', input.lockfileSha256)
  return {
    ...input,
    directory: checked(input.directory, true),
    ...(input.lockfile !== undefined ? { lockfile: checked(input.lockfile) } : {}),
    manifests: uniqueFiles(input.manifests),
    metadata: uniqueFiles(input.metadata),
    maps: (input.maps ?? []).map((file) => ({
      ...file,
      path: checked(file.path),
      ...(file.artifactPath !== undefined ? { artifactPath: checked(file.artifactPath) } : {}),
    })),
  }
}

function matchesMetadata(file: BuildInputFile, data: unknown) {
  try {
    return isDeepStrictEqual(parseInputJson(file), data)
  } catch {
    return false
  }
}

function observe(
  input: BuildInput,
  hashSources: boolean,
  assets: readonly FileMeasurement[] = [],
  project: ProjectRoot = input.graph.projectDir,
) {
  const { graph } = input
  if (graph.source)
    throw new CradleError(
      'Build analysis requires a project graph.',
      'Use a lockfile or an unresolved manifest. Use sbomQuality to inspect an existing SBOM.',
    )
  const method = input.method ?? 'combined'
  if (input.reviewVersions && !hashSources)
    throw new CradleError(
      'Reviewing competing installations requires analyzeBuildWithSources.',
      'Supply the project checkout for local file comparisons.',
    )
  const directory = input.directory
  const useMetadata = method === 'combined' || method === 'metadata'
  const useMaps = method === 'combined' || method === 'sourcemap'
  const documents = useMetadata ? (input.metadata ?? []) : []
  const metadataPaths = new Set(
    (input.metadata ?? []).map((d) => posix.relative(directory, d.path)),
  )
  const files = new Map(input.artifacts.map((file) => [checked(file.path), file]))
  const artifacts = fingerprint(input.artifacts, metadataPaths, assets)
  const byPath = new Map(artifacts.map((file) => [file.path, file]))
  const find = outputLookup(directory, project, byPath)
  const issues: BuildIssue[] = []
  if (useMaps) {
    for (const { kind, path } of artifacts) {
      if (kind !== 'code') continue
      const bytes = files.get(path)?.content
      if (bytes && typeof bytes !== 'string' && !isUtf8(bytes)) {
        files.delete(path)
        issues.push({
          code: 'invalid-code-encoding',
          origin: path,
          detail: 'Invalid UTF-8. Source positions and copied code cannot be verified.',
        })
      }
    }
  }
  for (const note of graph.notes) {
    if (
      note.kind === 'unresolved-dependency' ||
      note.kind === 'unidentified-component' ||
      (note.kind === 'local-dependency' && note.requiredBy?.length)
    ) {
      issues.push({ code: note.kind, origin: input.lockfile ?? 'lockfile', detail: note.message })
    }
  }
  const modules: ModuleObservation[] = []
  const inputs: BuildAnalysis['inputs'] = []
  const hints: AssetSource[] = []
  if (input.lockfile)
    inputs.push({
      path: input.lockfile,
      provider: 'lockfile',
      ...(input.lockfileSha256 ? { sha256: input.lockfileSha256 } : {}),
    })
  for (const manifest of input.manifests ?? [])
    inputs.push({
      path: manifest.path,
      provider: 'manifest',
      ...(manifest.sha256 ? { sha256: manifest.sha256 } : {}),
    })
  if (graph.packageManager === 'yarn-berry') {
    const files = graph.components.flatMap((c) => c.installationFiles ?? [])
    for (const { path, sha256 } of uniqueFiles(files))
      inputs.push({ path, provider: 'installation', sha256 })
  }
  const outputs = new Set<string>()
  const requestedClosure = input.completeMetadata === true
  const closureNotes = new Set<string>()
  if (requestedClosure && documents.length !== 1)
    closureNotes.add(`Expected one complete metadata export, received ${documents.length}.`)
  let closed = requestedClosure && documents.length === 1
  for (const document of documents) {
    const relativePath = posix.relative(directory, document.path)
    const local = byPath.get(relativePath)
    const { providers, results } = readMetadata(document, {
      origin: document.path,
      inspectCopies: hashSources && method === 'combined',
      find,
    })
    if (providers.length > 1)
      issues.push({
        code: 'ambiguous-metadata',
        origin: document.path,
        detail: `Multiple inventory formats (${providers.join(', ')}). Supply separate exports.`,
      })
    const sha256 = document.sha256 ?? local?.sha256
    for (const result of results) {
      if (!result.canClose) closed = false
      if (result.incompleteReason) closureNotes.add(result.incompleteReason)
      inputs.push({
        path: document.path,
        provider: result.provider,
        ...(sha256 ? { sha256 } : {}),
      })
    }
    // An API caller may supply both raw bytes and a parsed export. The
    // CLI parses its own capture and passes only that file's measurement.
    const file = files.get(relativePath)
    if (file && !matchesMetadata(file, document.data)) {
      issues.push({
        code: 'metadata-content-mismatch',
        origin: document.path,
        detail: 'The parsed export differs from the metadata in the artifact.',
      })
      continue
    }
    for (const result of results) {
      for (const entry of result.outputs) outputs.add(entry)
      for (const entry of result.modules) modules.push(entry)
      for (const entry of result.issues) issues.push(entry)
      for (const hint of result.assetSources ?? []) hints.push(hint)
    }
  }
  if (useMaps) {
    const records = new Map<string, { sha256: string; artifactPath?: string }>()
    const detached: DetachedSourceMap[] = []
    for (const map of input.maps ?? []) {
      const { path, artifactPath } = map
      const sha256 = digest(map.content)
      const prior = records.get(path)
      const local = byPath.get(posix.relative(directory, path))
      if (
        (prior && (prior.sha256 !== sha256 || prior.artifactPath !== artifactPath)) ||
        (local && (local.sha256 !== sha256 || artifactPath !== undefined))
      ) {
        throw new CradleError(`Conflicting source map: ${path}`, 'Supply one copy of each map.')
      }
      if (prior) continue
      const record = { sha256, ...(artifactPath !== undefined ? { artifactPath } : {}) }
      records.set(path, record)
      inputs.push({ path, provider: 'sourcemap', ...record })
      if (local?.kind !== 'map') detached.push(map)
    }
    const result = readSourceMaps({
      files,
      outputs: artifacts,
      directory,
      projectDir: project,
      detached,
      hashSources,
      reviewReexports: input.reviewReexports === true,
    })
    for (const entry of result.modules) modules.push(entry)
    for (const entry of result.issues) issues.push(entry)
  }
  if (method === 'combined')
    for (const entry of copiedPackages(directory, files, byPath, issues, assets))
      modules.push(entry)
  const payload = artifacts.filter((a) => a.kind !== 'map' && a.kind !== 'metadata')
  if (!payload.length && method !== 'lockfile')
    issues.push({
      code: 'no-payload',
      origin: directory,
      detail: 'No local output files to verify.',
    })
  if (!graph.components.length && !input.lockfile)
    issues.push({
      code: 'no-lockfile',
      origin: 'package.json',
      detail: 'No resolved inventory. Version attribution is incomplete.',
    })
  if (requestedClosure && documents.length === 1) {
    const uncovered = payload.filter((e) => !outputs.has(e.path))
    if (uncovered.length) {
      closed = false
      const examples = uncovered
        .slice(0, 3)
        .map((e) => e.path)
        .join(', ')
      closureNotes.add(
        `Unverified outputs (${uncovered.length}): ${examples}${uncovered.length > 3 ? ', …' : ''}.`,
      )
    }
  }
  if (!payload.length || issues.length) closed = false
  return {
    project,
    byPath,
    closureNotes,
    method,
    directory,
    requestedClosure,
    closed,
    modules,
    copies: namedCopies(hints, project, files),
    issues,
    inputs,
    artifacts,
  }
}

function finish(input: BuildInput, result: ReturnType<typeof observe>): BuildAnalysis {
  const { graph } = input
  const { method, directory, requestedClosure, modules, issues, inputs, artifacts } = result
  const conflict = conflictingDigest(inputs, directory, result.byPath)
  if (conflict)
    throw new CradleError(
      `Conflicting digests for ${conflict}.`,
      'Supply one generation of the file across all inputs and artifacts.',
    )
  let closed = result.closed
  const components = attribute(input, modules, issues, closed, result.project)
  if (issues.length || components.some((c) => c.conflicts.length)) {
    closed = false
    for (const c of components) if (c.state === 'EXCLUDED') decide(c, false)
  }
  if (requestedClosure && !closed)
    issues.push({
      code: 'open-inventory',
      origin: directory,
      detail:
        [...result.closureNotes].join(' ') ||
        'A single, consistent record of every output is required for exclusions.',
    })
  return {
    schemaVersion: 1,
    kind: 'cradle-build',
    graphSha256: graphDigest(graph),
    project: productIdentity(graph.root),
    scope: graph.includeDev ? 'all' : 'production',
    method,
    ...(input.reviewReexports ? { reviewReexports: true } : {}),
    ...(input.reviewVersions ? { reviewVersions: true } : {}),
    directory,
    completeMetadata: closed,
    artifacts,
    inputs,
    components,
    issues,
    summary: summarizeBuild(components),
  }
}

export function analyzeBuild(input: BuildInput): BuildAnalysis {
  const normalized = normalizeInput(input)
  return finish(normalized, observe(normalized, false))
}

/** Compare embedded sources or named plugin copies with installed files.
 * Unlike analyzeBuild, this reads bounded source and package files from graph.projectDir. */
export async function analyzeBuildWithSources(input: BuildInput): Promise<BuildAnalysis> {
  return analyzeMeasuredBuild(input, [], true)
}

/** Internal CLI boundary. Only measurements computed from the current file
 * tree enter this function. Public API callers always supply the actual bytes. */
export async function analyzeMeasuredBuild(
  input: BuildInput,
  assets: readonly FileMeasurement[],
  matchSources: boolean,
): Promise<BuildAnalysis> {
  const normalized = normalizeInput(input)
  const logical = input.graph.projectDir
  const physical = await realpath(logical).catch(() => undefined)
  const result = observe(
    normalized,
    matchSources,
    assets,
    !physical || physical === logical ? logical : { logical, physical },
  )
  if (matchSources) await matchInstalledSources(input.graph, physical, result)
  return finish(normalized, result)
}
