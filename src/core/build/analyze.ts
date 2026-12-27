import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import { CradleError } from '../errors.js'
import { record } from './adapters/common.js'
import { readMetadata } from './adapters/index.js'
import { decide, summarizeBuild } from './decision.js'
import { localPath, normalizeId, slash } from './identity.js'
import { matchInstalledSources } from './installed.js'
import { attribute } from './inventory.js'
import { contents, readSourceMaps } from './maps.js'
import { graphDigest } from './provenance.js'
import type {
  ArtifactRecord,
  BuildAnalysis,
  BuildInput,
  BuildInputFile,
  BuildIssue,
  ModuleObservation,
} from './types.js'

export const digest = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex')

function checked(path: string) {
  const key = posix.normalize(slash(path))
  if (!localPath(key))
    throw new CradleError(
      `Invalid local artifact path: ${path}`,
      'Use a relative path inside the selected artifact directory.',
    )
  return key
}

export function fingerprint(
  files: readonly BuildInputFile[],
  metadata: ReadonlySet<string> = new Set(),
): ArtifactRecord[] {
  const records: ArtifactRecord[] = []
  const seen = new Set<string>()
  for (const file of files) {
    const path = checked(file.path)
    if (seen.has(path))
      throw new CradleError(`Duplicate artifact path: ${path}`, 'Supply each file once.')
    seen.add(path)
    records.push({
      path,
      bytes: Buffer.byteLength(file.content),
      sha256: digest(file.content),
      kind: metadata.has(path)
        ? 'metadata'
        : path.endsWith('.map')
          ? 'map'
          : /\.(?:[cm]?js|css)$/i.test(path)
            ? 'code'
            : 'asset',
    })
  }
  return records.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}

/** A distributed node_modules tree can provide direct evidence without a map.
 * A package manifest alone is insufficient. Verify its identity and require payload. */
function copiedPackages(
  files: Map<string, BuildInputFile>,
  records: ArtifactRecord[],
  issues: BuildIssue[],
) {
  const modules: ModuleObservation[] = []
  const payload = new Map<string, ArtifactRecord[]>()
  for (const entry of records) {
    if (entry.kind !== 'code' || !entry.bytes) continue
    const root = /^((?:.*\/)?node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(entry.path)?.[1]
    if (root) {
      const records = payload.get(root) ?? []
      records.push(entry)
      payload.set(root, records)
    }
  }
  for (const [path, file] of files) {
    const root = posix.dirname(path)
    const outputs = payload.get(root)
    if (!outputs || posix.basename(path) !== 'package.json') continue
    let data: unknown
    try {
      data = JSON.parse(contents(file))
    } catch {
      data = null
    }
    if (
      !record(data) ||
      typeof data.name !== 'string' ||
      !/^(?:@[\w.-]+\/)?[\w~-][\w.~-]*$/.test(data.name) ||
      typeof data.version !== 'string' ||
      !/^[\w.+~-]+$/.test(data.version)
    ) {
      issues.push({
        code: 'invalid-copy',
        origin: path,
        detail: 'Missing package identity for a copied module.',
      })
      continue
    }
    for (const code of outputs)
      modules.push({
        origin: path,
        provider: 'artifact',
        signal: 'copied',
        reliability: 'strong',
        module: code.path,
        artifact: code.path,
        bytes: code.bytes,
        detail: `Distributed file next to the manifest of ${data.name}@${data.version}.`,
        identity: { name: data.name, version: data.version },
      })
  }
  return modules
}

function observe(input: BuildInput, hashSources: boolean) {
  const { graph } = input
  if (graph.source)
    throw new CradleError(
      'Build analysis requires a project graph.',
      'Use a lockfile or an unresolved manifest. Use sbomQuality to inspect an existing SBOM.',
    )
  const method = input.method ?? 'combined'
  const directory = input.directory === '.' ? '.' : checked(input.directory)
  const useMetadata = method === 'combined' || method === 'metadata'
  const useMaps = method === 'combined' || method === 'sourcemap'
  const documents = useMetadata ? (input.metadata ?? []) : []
  const metadataPaths = new Set(
    (input.metadata ?? []).map((d) => posix.relative(directory, d.path)),
  )
  const files = new Map(input.artifacts.map((file) => [checked(file.path), file]))
  const artifacts = fingerprint(input.artifacts, metadataPaths)
  const byPath = new Map(artifacts.map((file) => [file.path, file]))
  const issues: BuildIssue[] = []
  const modules: ModuleObservation[] = []
  const inputs: BuildAnalysis['inputs'] = []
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
  const outputs = new Set<string>()
  const requestedClosure = input.completeMetadata === true
  let closed = requestedClosure && documents.length === 1
  for (const document of documents) {
    const result = readMetadata(document, {
      origin: document.path,
      find(raw) {
        const path = normalizeId(raw, graph.projectDir)
        const relative = posix.relative(directory, path)
        const a = byPath.get(relative),
          b = byPath.get(path)
        if (a && b && a !== b) return undefined
        return a ?? b
      },
    })
    if (!result.canClose) closed = false
    inputs.push({
      path: document.path,
      provider: result.provider,
      ...(document.sha256 ? { sha256: document.sha256 } : {}),
    })
    for (const entry of result.outputs) outputs.add(entry)
    for (const entry of result.modules) modules.push(entry)
    for (const entry of result.issues) issues.push(entry)
  }
  if (useMaps) {
    const detached = input.maps ?? []
    const result = readSourceMaps({
      files,
      outputs: artifacts,
      directory,
      projectDir: graph.projectDir,
      detached,
      hashSources,
    })
    for (const map of detached)
      inputs.push({ path: map.path, provider: 'sourcemap', sha256: digest(map.content) })
    for (const entry of result.modules) modules.push(entry)
    for (const entry of result.issues) issues.push(entry)
  }
  if (method === 'combined') modules.push(...copiedPackages(files, artifacts, issues))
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
  if (!payload.length || !payload.every((e) => outputs.has(e.path)) || issues.length) closed = false
  return { method, directory, requestedClosure, closed, modules, issues, inputs, artifacts }
}

function finish(input: BuildInput, result: ReturnType<typeof observe>): BuildAnalysis {
  const { graph } = input
  const { method, directory, requestedClosure, modules, issues, inputs, artifacts } = result
  let closed = result.closed
  const components = attribute(input, modules, issues, closed)
  if (issues.length || components.some((c) => c.conflicts.length)) {
    closed = false
    for (const c of components) if (c.state === 'EXCLUDED') decide(c, false)
  }
  if (requestedClosure && !closed)
    issues.push({
      code: 'open-inventory',
      origin: directory,
      detail: 'A single, consistent record of every output is required for exclusions.',
    })
  return {
    schemaVersion: 1,
    kind: 'cradle-build',
    graphSha256: graphDigest(graph),
    project: { name: graph.root.name, version: graph.root.version },
    scope: graph.includeDev ? 'all' : 'production',
    method,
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
  return finish(input, observe(input, false))
}

/** Opt in to a local, byte-for-byte comparison across duplicate npm installations.
 * Unlike analyzeBuild, this reads bounded source and package files from graph.projectDir. */
export async function analyzeBuildWithSources(input: BuildInput): Promise<BuildAnalysis> {
  const result = observe(input, true)
  await matchInstalledSources(input.graph, result.modules, result.inputs, result.issues)
  return finish(input, result)
}
