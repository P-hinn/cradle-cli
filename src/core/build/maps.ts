import { posix } from 'node:path'
import { record } from './adapters/common.js'
import { mappedSources, mapTarget } from './mappings.js'
import type { ArtifactRecord, BuildInputFile, BuildIssue, ModuleObservation } from './types.js'

export const contents = (file: BuildInputFile) =>
  typeof file.content === 'string' ? file.content : Buffer.from(file.content).toString('utf8')

function sourceUrl(text: string) {
  const end = text.trimEnd()
  const last = end.slice(Math.max(end.lastIndexOf('\n'), end.lastIndexOf('\r')) + 1).trim()
  const line = /^\/\/[#@]\s*sourceMappingURL=([^\s]+)$/.exec(last)
  if (line) return line[1]
  const marker = end.lastIndexOf('/*')
  if (marker >= 0)
    return /^\/\*[#@]\s*sourceMappingURL=([^\s*]+)\s*\*\/$/.exec(end.slice(marker))?.[1]
  return undefined
}

function inlineMap(url: string) {
  const header = /^data:application\/json(?:;charset=[\w.-]+)?(;base64)?,/i.exec(url)
  if (!header) throw new Error('Unsupported inline source map encoding.')
  const data = url.slice(header[0].length)
  if (header[1] && !/^[a-zA-Z0-9+/]*={0,2}$/.test(data)) throw new Error('Invalid base64 map.')
  return JSON.parse(
    header[1] ? Buffer.from(data, 'base64').toString('utf8') : decodeURIComponent(data),
  ) as unknown
}

interface MapInput {
  directory: string
  projectDir: string
  files: Map<string, BuildInputFile>
  outputs: ArtifactRecord[]
  detached: readonly BuildInputFile[]
  hashSources: boolean
}

export function readSourceMaps({
  files,
  outputs,
  directory,
  projectDir,
  detached,
  hashSources,
}: MapInput) {
  const issues: BuildIssue[] = []
  const modules: ModuleObservation[] = []
  const maps = new Map<string, BuildInputFile>()
  const consumed = new Set<string>()
  const codeFiles = outputs.filter((f) => f.kind === 'code')
  for (const entry of outputs) {
    const file = files.get(entry.path)
    if (entry.kind === 'map' && file) maps.set(posix.join(directory, entry.path), file)
  }
  for (const map of detached) maps.set(map.path, map)

  function read(file: BuildInputFile) {
    try {
      return JSON.parse(contents(file)) as unknown
    } catch {
      throw new Error('Invalid source map JSON.')
    }
  }

  function processMap(
    artifact: string,
    origin: string,
    map: unknown,
    base: string,
    linked: boolean,
    code: string,
  ) {
    const relative = posix.join(directory, artifact)
    if (!record(map)) throw new Error('Invalid map document.')
    if (
      map.file !== undefined &&
      (typeof map.file !== 'string' ||
        (map.file !== posix.basename(artifact) &&
          mapTarget(map.file, base) !== relative &&
          map.file !== relative &&
          map.file !== artifact))
    ) {
      issues.push({
        code: 'map-file-mismatch',
        origin,
        detail: `Map does not describe ${artifact}.`,
      })
      return
    }
    const sources = mappedSources(map, code, base, projectDir, hashSources)
    const bound = linked || typeof map.file === 'string'
    if (!bound)
      issues.push({
        code: 'unbound-map',
        origin,
        detail: 'No sourceMappingURL or matching file field.',
      })
    const counts = new Map<string, (typeof sources)[number]>()
    for (const entry of sources) {
      const key = JSON.stringify([entry.module, entry.sourceSha256])
      const prior = counts.get(key)
      if (prior) prior.positions += entry.positions
      else counts.set(key, entry)
    }
    for (const { module, positions, sourceSha256 } of counts.values()) {
      const active = bound && positions > 0
      modules.push({
        origin,
        provider: 'sourcemap',
        module,
        artifact,
        positions,
        ...(sourceSha256 && active ? { sourceSha256 } : {}),
        signal: active ? 'mapped' : 'listed',
        reliability: active ? (linked ? 'strong' : 'moderate') : 'weak',
        detail: active
          ? linked
            ? 'Mapped output positions in a linked source map.'
            : 'Mapped output positions in a file-matched sidecar.'
          : positions === 0
            ? 'Listed without a mapped output position.'
            : 'The map is not bound to the output.',
      })
    }
  }

  // Establish all claims first. A shared, unversioned sidecar cannot be
  // assigned to the first output purely because of directory iteration order.
  const seen = new Set<string>()
  const claims = new Map<string, number>()
  const links = codeFiles.map(({ path }) => {
    const file = files.get(path)
    const relative = posix.join(directory, path)
    const url = file ? sourceUrl(contents(file)) : undefined
    const inline = url?.startsWith('data:')
    const target = url ? mapTarget(url, posix.dirname(relative)) : `${relative}.map`
    if (target && maps.has(target)) claims.set(target, (claims.get(target) ?? 0) + 1)
    return { path, file, relative, url, inline, target }
  })
  for (const { path, file, relative, url, inline, target } of links) {
    if (!file) continue
    const origin = inline ? `${relative}#inline` : (target ?? relative)
    // A broken link must not fall through to a different file with a convenient name.
    if (url) seen.add(path)
    try {
      if (inline && url) {
        processMap(path, origin, inlineMap(url), posix.dirname(relative), true, contents(file))
      } else if (target && maps.has(target)) {
        if ((claims.get(target) ?? 0) > 1) {
          if (consumed.has(target)) continue
          consumed.add(target)
          issues.push({
            code: 'shared-map',
            origin,
            detail: `More than one output claims the same map, including ${path}.`,
          })
          continue
        }
        consumed.add(target)
        seen.add(path)
        const map = maps.get(target)
        if (map) processMap(path, target, read(map), posix.dirname(target), !!url, contents(file))
      } else if (url) {
        issues.push({
          code: 'missing-map',
          origin: relative,
          detail: 'Linked map unavailable. Remote URLs are never fetched.',
        })
      }
    } catch (error) {
      issues.push({
        code: 'invalid-map',
        origin,
        detail:
          error instanceof SyntaxError
            ? 'Invalid source map JSON.'
            : error instanceof Error
              ? error.message
              : 'Invalid map.',
      })
    }
  }
  const matchesByOutput = new Map<string, { file: BuildInputFile; map: unknown }[]>()
  for (const file of detached) {
    if (consumed.has(file.path)) continue
    try {
      const map = read(file)
      if (!record(map) || typeof map.file !== 'string') continue
      const target = mapTarget(map.file, posix.dirname(file.path))
      const matches = codeFiles.filter(
        (f) =>
          !seen.has(f.path) && (f.path === map.file || posix.join(directory, f.path) === target),
      )
      const path = matches.length === 1 ? matches[0]?.path : undefined
      if (path) {
        const matches = matchesByOutput.get(path) ?? []
        matches.push({ file, map })
        matchesByOutput.set(path, matches)
      }
    } catch {
      consumed.add(file.path)
      issues.push({
        code: 'invalid-map',
        origin: file.path,
        detail: 'Invalid detached source map.',
      })
    }
  }
  for (const [path, matches] of matchesByOutput) {
    const output = files.get(path)
    const entry = matches[0]
    if (!output || !entry || matches.length !== 1) continue
    const { file, map } = entry
    consumed.add(file.path)
    try {
      processMap(path, file.path, map, posix.dirname(file.path), false, contents(output))
    } catch {
      issues.push({
        code: 'invalid-map',
        origin: file.path,
        detail: 'Invalid detached source map.',
      })
    }
  }
  for (const path of maps.keys())
    if (!consumed.has(path))
      issues.push({
        code: 'orphan-map',
        origin: path,
        detail: 'No unique matching output in the selected directory.',
      })
  return { issues, modules }
}
