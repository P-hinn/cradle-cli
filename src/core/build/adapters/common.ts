import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { CradleError } from '../../errors.js'
import type {
  AdapterContext,
  AdapterOutput,
  ArtifactRecord,
  Bundler,
  ModuleObservation,
} from '../types.js'

export function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
export function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}
/** A malformed list cannot establish that an output has no module edges. */
export function emptyList(value: unknown) {
  return value === undefined || (Array.isArray(value) && value.length === 0)
}
export function size(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/** Some plugins strip extensions or turn a module into a binary resource.
 * The filename can keep an inventory open, but cannot confirm a package. */
export function possibleCode(file: ArtifactRecord | undefined, source?: unknown) {
  if (file?.kind === 'code') return true
  if (file?.kind !== 'asset') return false
  const declared = (value: unknown) =>
    typeof value === 'string' && /\.(?:[cm]?js|css|wasm|node)$/i.test(value)
  return (
    !posix.extname(file.path) ||
    /\.(?:wasm|bin|node)$/i.test(file.path) ||
    (Array.isArray(source) ? source.some(declared) : declared(source))
  )
}
export function invalid(origin: string, detail: string): never {
  throw new CradleError(
    `Invalid build metadata in ${origin}: ${detail}`,
    'Supply a JSON export from a supported bundler. Do not pass a build configuration.',
  )
}

/** Verify declared output paths and lengths. Equal length alone cannot bind file contents. */
export function collector(provider: Bundler, context: AdapterContext, canClose: boolean) {
  const result: AdapterOutput = { provider, canClose, modules: [], outputs: [], issues: [] }
  const { origin } = context
  function issue(code: string, detail: string) {
    result.issues.push({ code, origin, detail })
    result.canClose = false
  }
  const malformed = new Set<string>()
  function damaged(field: string) {
    if (malformed.has(field)) return
    malformed.add(field)
    issue('invalid-metadata', `Invalid ${field} in ${provider} metadata.`)
  }
  function entries(value: unknown, field: string): unknown[] {
    if (value !== undefined && !Array.isArray(value)) damaged(field)
    return list(value)
  }
  function paths(value: unknown, field: string) {
    const paths: string[] = []
    for (const path of entries(value, field)) {
      if (typeof path === 'string' && path.trim()) paths.push(path)
      else damaged(field)
    }
    return paths
  }

  // A metadata document can name the same output through several path
  // spellings. A contradictory second record also invalidates the first.
  const descriptions = new Map<string, Record<string, unknown>>()
  const rejected = new Set<string>()
  function output(
    path: string,
    bytes?: unknown,
    code?: unknown,
    description?: Record<string, unknown>,
  ) {
    const match = context.find(path)
    if (!match || match.kind === 'metadata' || match.kind === 'map') {
      issue('missing-output', `No matching local output for ${path}.`)
      return undefined
    }
    if (match.kind === 'code' && match.bytes === 0) {
      issue('empty-output', `Cannot attribute code to the empty output ${path}.`)
      return undefined
    }
    if (description) {
      const prior = descriptions.get(match.path)
      if (prior && !isDeepStrictEqual(prior, description)) {
        rejected.add(match.path)
        issue('duplicate-output', `Conflicting descriptions of ${match.path}.`)
        return
      }
      descriptions.set(match.path, description)
    }
    if (bytes !== undefined && (!size(bytes) || bytes !== match.bytes)) {
      rejected.add(match.path)
      issue('size-mismatch', `${path} does not match the recorded output size.`)
      return undefined
    }
    if (code !== undefined && typeof code !== 'string') {
      rejected.add(match.path)
      damaged(`code for ${path}`)
      return
    }
    if (code !== undefined && createHash('sha256').update(code).digest('hex') !== match.sha256) {
      rejected.add(match.path)
      issue('content-mismatch', `${path} differs from the exported chunk code.`)
      return undefined
    }
    if (rejected.has(match.path)) return
    result.outputs.push(match.path)
    return match
  }
  function add(observation: Omit<ModuleObservation, 'origin' | 'provider'>) {
    result.modules.push({ ...observation, provider, origin })
  }
  function assetSource(file: ArtifactRecord | undefined, source: unknown) {
    if (!context.inspectCopies || !file) return
    result.assetSources ??= []
    result.assetSources.push({
      file,
      provider,
      origin,
      source: typeof source === 'string' && source.trim() ? source : null,
    })
  }
  function contribution(
    module: string,
    artifact: string | undefined,
    bytes: unknown,
    unit: string,
  ) {
    if (!size(bytes)) {
      issue('missing-contribution', `No valid ${unit} for ${module}.`)
      add({ module, signal: 'input', reliability: 'weak', detail: `No valid ${unit}.` })
      return
    }
    if (artifact === undefined) {
      add({
        module,
        signal: 'unbound',
        reliability: 'weak',
        detail: `${unit}=${bytes} without a matching output.`,
      })
      return
    }
    add({
      module,
      artifact,
      signal: bytes > 0 ? 'rendered' : 'zero',
      reliability: 'moderate',
      detail: `${unit}=${bytes}.`,
      ...(unit === 'bytesInOutput' ? { bytes } : {}),
    })
  }
  function external(path: string, artifact?: string) {
    add({
      module: path,
      signal: 'external',
      specifier: true,
      reliability: 'moderate',
      detail: 'External import. This edge contributes no bundled module body.',
      ...(artifact ? { artifact } : {}),
    })
  }
  function finish() {
    if (rejected.size) {
      result.outputs = result.outputs.filter((path) => !rejected.has(path))
      if (result.assetSources)
        result.assetSources = result.assetSources.filter(({ file }) => !rejected.has(file.path))
      for (const entry of result.modules) {
        if (entry.candidateArtifacts?.some((path) => rejected.has(path))) {
          entry.signal = 'unbound'
          entry.reliability = 'weak'
          entry.detail += ' Conflicting descriptions of chunk files.'
          delete entry.candidateArtifacts
          continue
        }
        if (!entry.artifact || !rejected.has(entry.artifact)) continue
        if (entry.signal === 'rendered' || entry.signal === 'zero') {
          entry.signal = 'unbound'
          entry.reliability = 'weak'
          entry.detail += ` Conflicting output records for ${entry.artifact}.`
          delete entry.bytes
        }
        delete entry.artifact
      }
    }
    return result
  }
  return {
    result,
    output,
    issue,
    damaged,
    entries,
    paths,
    add,
    contribution,
    external,
    assetSource,
    finish,
  }
}
