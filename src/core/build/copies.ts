import { record } from './adapters/common.js'
import type { FileMeasurement } from './analyze.js'
import { copiedTree } from './identity.js'
import { MAX_SOURCE_BYTES } from './installed.js'
import { contents } from './maps.js'
import { hasWasmCode, payloadStart } from './payload.js'
import { parseInputJson } from './read-file.js'
import type { ArtifactRecord, BuildInputFile, BuildIssue, ModuleObservation } from './types.js'

/** A placeholder, license banner or map trailer does not show
 * that any code was delivered. Stop at the first non-comment token. */
export function hasCopiedPayload(file: BuildInputFile) {
  const text = contents(file)
  return payloadStart(text, /\.css$/i.test(file.path)) < text.length
}

function json(file: BuildInputFile) {
  try {
    return parseInputJson(file)
  } catch {
    return undefined
  }
}

/** Recognize literal npm data entries, never resolve or open a manifest path.
 * Ignore configuration, locks and package metadata even if named as an entry. */
function dataPath(path: string) {
  return (
    path.endsWith('.json') &&
    !/(?:^|\/)(?:package|\.?package-lock|npm-shrinkwrap|(?:ts|js)config(?:\.[^/]*)?)\.json$/i.test(
      path,
    )
  )
}

/** A saved claim has no manifest text. Require at least a possible
 * literal entry and the same structural checks as the initial observation. */
export function possibleDataEntry(
  manifest: string,
  path: string,
  selection: string,
  hasFile: (path: string) => boolean,
) {
  const prefix = manifest.slice(0, -'package.json'.length)
  if (!path.startsWith(prefix) || path.length - prefix.length > 8192) return false
  const entry = path.slice(prefix.length)
  if (selection === 'index') return entry === 'index.json' && !hasFile(`${prefix}index.js`)
  return (
    (selection === 'main' || selection === 'exports') &&
    dataPath(entry) &&
    entry
      .split('/')
      .every((part) => part !== 'node_modules' && /^[a-zA-Z0-9_~-][\w.~-]*$/.test(part))
  )
}

function dataEntry(manifest: string, data: unknown, hasFile: (path: string) => boolean) {
  if (!record(data) || data.module !== undefined || data.browser !== undefined) return
  const prefix = manifest.slice(0, -'package.json'.length)
  let entry = 'index.json'
  if (data.main !== undefined) {
    if (typeof data.main !== 'string' || data.main.length > 8194) return
    entry = data.main.replace(/^\.\//, '')
  }
  if (data.exports !== undefined) {
    if (
      record(data.exports) &&
      Object.keys(data.exports).some((key) => key !== '.' && !key.startsWith('./'))
    )
      return
    const target = record(data.exports) ? data.exports['.'] : data.exports
    if (typeof target !== 'string' || target.length > 8194 || !target.startsWith('./')) return
    if (data.main !== undefined && target.slice(2) !== entry) return
    entry = target.slice(2)
  }
  const field = data.exports !== undefined ? 'exports' : data.main !== undefined ? 'main' : 'index'
  const path = prefix + entry
  if (possibleDataEntry(manifest, path, field, hasFile)) return { path, field } as const
}

/** The CLI may preselect an output by comparing manifest data to an
 * already enumerated path. Only the artifact tree controls filesystem reads. */
export function selectedDataFile(file: BuildInputFile, hasFile: (path: string) => boolean) {
  return dataEntry(file.path, json(file), hasFile)?.path
}

export function validData(file: BuildInputFile) {
  const value = json(file)
  return Array.isArray(value) ? value.length > 0 : record(value) && Object.keys(value).length > 0
}

export function copyAsset(path: string, size: number) {
  if (size > MAX_SOURCE_BYTES) return
  if (/\.wasm$/i.test(path) && size > 8) return 'wasm'
  if (dataPath(path) && size >= 3) return 'json'
}

function hasAsset(file: BuildInputFile, kind: 'json' | 'wasm') {
  if (kind === 'json') return validData(file)
  const bytes = file.content
  return hasWasmCode(typeof bytes === 'string' ? Buffer.from(bytes) : bytes)
}

/** A distributed installation can provide direct evidence without a map.
 * A package manifest alone is insufficient. Verify its identity and payload. */
export function copiedPackages(
  directory: string,
  files: Map<string, BuildInputFile>,
  records: Map<string, ArtifactRecord>,
  issues: BuildIssue[],
  assets: readonly FileMeasurement[],
) {
  const modules: ModuleObservation[] = []
  const tree = copiedTree(directory)
  const verified = new Set<string>()
  for (const asset of assets) if (asset.payload) verified.add(asset.path)
  const payload = new Map<string, ArtifactRecord[]>()
  for (const entry of records.values()) {
    if (
      entry.kind !== 'code' &&
      !(entry.kind === 'asset' && (/\.wasm$/i.test(entry.path) || dataPath(entry.path)))
    )
      continue
    const manifest = tree.manifest(entry.path)
    if (manifest && files.has(manifest)) {
      const members = payload.get(manifest) ?? []
      members.push(entry)
      payload.set(manifest, members)
    }
  }
  const hasFile = (path: string) => records.has(path)
  for (const [path, outputs] of payload) {
    const file = files.get(path)
    if (!file) continue
    const data = json(file)
    const target = dataEntry(path, data, hasFile)
    if (
      !record(data) ||
      typeof data.name !== 'string' ||
      !/^(?:@[\w.-]+\/)?[\w~-][\w.~-]*$/.test(data.name) ||
      typeof data.version !== 'string' ||
      !/^[\w.+~-]+$/.test(data.version)
    ) {
      const index = `${path.slice(0, -'package.json'.length)}index.json`
      if (
        outputs.some(
          (f) => !f.path.endsWith('.json') || f.path === target?.path || f.path === index,
        )
      )
        issues.push({
          code: 'invalid-copy',
          origin: path,
          detail: 'Missing package identity for a copied module.',
        })
      continue
    }
    const identity = { name: data.name, version: data.version }
    let delivered = false
    let considered = false
    for (const entry of outputs) {
      const isData = entry.kind === 'asset' && entry.path.endsWith('.json')
      if (isData && entry.path !== target?.path) continue
      considered = true
      const candidate = files.get(entry.path)
      if (entry.kind === 'asset') {
        const kind = copyAsset(entry.path, entry.bytes)
        if (!kind || !(candidate ? hasAsset(candidate, kind) : verified.has(entry.path))) continue
      } else if (!candidate || !hasCopiedPayload(candidate)) continue
      delivered = true
      modules.push({
        origin: path,
        provider: 'artifact',
        signal: 'copied',
        reliability: 'strong',
        module: tree.module(entry.path),
        artifact: entry.path,
        bytes: entry.bytes,
        detail: `Distributed ${isData ? 'JSON data entry' : 'file'} next to the manifest of ${data.name}@${data.version}.`,
        ...(isData && target ? { dataEntry: target.field } : {}),
        identity,
      })
    }
    if (considered && !delivered)
      issues.push({
        code: 'empty-copy',
        origin: path,
        detail:
          'No script, stylesheet, verified Wasm functions or non-empty JSON data entry in the copied package.',
      })
  }
  return modules
}
