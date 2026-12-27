import { createHash } from 'node:crypto'
import { CradleError } from '../../errors.js'
import type { AdapterContext, AdapterOutput, Bundler, ModuleObservation } from '../types.js'

export function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
export function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}
export function size(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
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
  function output(path: string, bytes?: unknown, code?: string) {
    const match = context.find(path)
    if (!match) {
      issue('missing-output', `No matching local output for ${path}.`)
      return undefined
    }
    if (match.kind === 'code' && match.bytes === 0) {
      issue('empty-output', `Cannot attribute code to the empty output ${path}.`)
      return undefined
    }
    if (bytes !== undefined && (!size(bytes) || bytes !== match.bytes)) {
      issue('size-mismatch', `${path} does not match the recorded output size.`)
      return undefined
    }
    if (code !== undefined && createHash('sha256').update(code).digest('hex') !== match.sha256) {
      issue('content-mismatch', `${path} differs from the exported chunk code.`)
      return undefined
    }
    result.outputs.push(match.path)
    return match.path
  }
  function add(observation: Omit<ModuleObservation, 'origin' | 'provider'>) {
    result.modules.push({ ...observation, provider, origin })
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
  return { result, output, issue, add, contribution, external }
}
