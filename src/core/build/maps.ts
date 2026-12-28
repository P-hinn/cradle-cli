import { posix } from 'node:path'
import { CradleError } from '../errors.js'
import { parseJson } from '../json.js'
import { readUtf8 } from '../utf8.js'
import { decodeBase64 } from '../validation.js'
import { record } from './adapters/common.js'
import type { ProjectRoot } from './identity.js'
import { mapDirective, mappedSources, mapTarget } from './mappings.js'
import { parseInputJson } from './read-file.js'
import type {
  ArtifactRecord,
  BuildInputFile,
  BuildIssue,
  DetachedSourceMap,
  ModuleObservation,
} from './types.js'

export const contents = ({ content }: BuildInputFile) =>
  typeof content === 'string'
    ? content
    : Buffer.from(content.buffer, content.byteOffset, content.byteLength).toString('utf8')

function inlineMap(url: string) {
  const header = /^data:application\/json(?:;charset=[\w.-]+)?(;base64)?,/i.exec(url)
  if (!header) throw new Error('Unsupported inline source map encoding.')
  const data = url.slice(header[0].length)
  if (!header[1]) return parseJson(decodeURIComponent(data))
  const bytes = decodeBase64(data)
  if (!bytes) throw new Error('Invalid base64 map.')
  return parseJson(readUtf8(bytes, 'inline source map'))
}

interface MapInput {
  directory: string
  projectDir: ProjectRoot
  files: Map<string, BuildInputFile>
  outputs: ArtifactRecord[]
  detached: readonly DetachedSourceMap[]
  hashSources: boolean
  reviewReexports: boolean
}

export function readSourceMaps({
  files,
  outputs,
  directory,
  projectDir,
  detached,
  hashSources,
  reviewReexports,
}: MapInput) {
  const issues: BuildIssue[] = []
  const modules: ModuleObservation[] = []
  // Key by the path the emitted code sees. Preserve the actual file as the origin.
  const maps = new Map<string, { file: BuildInputFile; origin: string }>()
  const consumed = new Set<string>()
  const codeFiles = outputs.filter((f) => f.kind === 'code')
  for (const entry of outputs) {
    const file = files.get(entry.path)
    if (entry.kind === 'map' && file) {
      const origin = posix.join(directory, entry.path)
      maps.set(origin, { file, origin })
    }
  }
  for (const file of detached) {
    const target = file.artifactPath ? posix.join(directory, file.artifactPath) : file.path
    if (maps.has(target))
      throw new CradleError(
        `Conflicting source maps for ${target}.`,
        'Supply one map per output path.',
      )
    maps.set(target, { file, origin: file.path })
  }

  function read(file: BuildInputFile) {
    try {
      return parseInputJson(file)
    } catch (error) {
      if (error instanceof CradleError) throw error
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
    limit = code.length,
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
    const sources = mappedSources(map, code, base, projectDir, hashSources, reviewReexports, {
      limit,
      css: /\.css$/i.test(artifact),
    })
    const bound = linked || typeof map.file === 'string'
    if (!bound)
      issues.push({
        code: 'unbound-map',
        origin,
        detail: 'No sourceMappingURL or matching file field.',
      })
    const counts = new Map<string, (typeof sources)[number]>()
    for (const entry of sources) {
      // A stale embedded source makes this record unreliable, including
      // any in-bounds positions it happens to contain. Independent entries
      // in the same file remain useful.
      if (entry.mismatch) {
        const { line, column } = entry.mismatch
        issues.push({
          code: 'source-position-mismatch',
          origin,
          detail: `Original position ${line}:${column} is outside the embedded source for ${entry.module} (zero-based).`,
        })
      }
      const key = JSON.stringify([entry.module, entry.sourceSha256, !!entry.mismatch])
      const prior = counts.get(key)
      if (prior) {
        prior.positions += entry.positions
        if (entry.comment) prior.comment = true
      } else counts.set(key, entry)
    }
    for (const {
      module,
      positions,
      sourceSha256,
      reexportOnly,
      mismatch,
      comment,
    } of counts.values()) {
      const active = bound && positions > 0
      modules.push({
        origin,
        provider: 'sourcemap',
        module,
        artifact,
        positions,
        ...(sourceSha256 && active ? { sourceSha256 } : {}),
        ...(reexportOnly && active ? { reexportOnly } : {}),
        signal: active ? 'mapped' : 'listed',
        reliability: active ? (linked ? 'strong' : 'moderate') : 'weak',
        detail: active
          ? linked
            ? 'Mapped output positions in a linked source map.'
            : 'Mapped output positions in a file-matched sidecar.'
          : mismatch
            ? 'An original position contradicts the embedded source content.'
            : positions === 0
              ? comment
                ? 'Mapped to comments or a shebang without a usable code position.'
                : 'Listed without a mapped output position.'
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
    const directive = file ? mapDirective(contents(file), /\.css$/i.test(path)) : undefined
    const url = directive?.url
    const inline = url && /^data:/i.test(url)
    const target = url !== undefined ? mapTarget(url, posix.dirname(relative)) : `${relative}.map`
    if (target && maps.has(target)) claims.set(target, (claims.get(target) ?? 0) + 1)
    return { path, file, relative, url, inline, target, limit: directive?.start }
  })
  for (const { path, file, relative, url, inline, target, limit } of links) {
    if (!file) continue
    const map = target ? maps.get(target) : undefined
    const origin = inline ? `${relative}#inline` : (map?.origin ?? relative)
    // A broken link must not fall through to a different file with a convenient name.
    if (url !== undefined) seen.add(path)
    try {
      if (url === '') throw new Error('Empty sourceMappingURL.')
      if (inline && url) {
        processMap(
          path,
          origin,
          inlineMap(url),
          posix.dirname(relative),
          true,
          contents(file),
          limit,
        )
      } else if (target && map) {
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
        processMap(
          path,
          origin,
          read(map.file),
          posix.dirname(target),
          !!url,
          contents(file),
          limit,
        )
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
  // Each interpretation must agree. Check ambiguity against all files, even
  // outputs already claimed by another map. Never guess from a basename.
  const paths = new Set<string>()
  const projectPaths = new Map<string, string>()
  if (detached.length)
    for (const { path } of codeFiles) {
      paths.add(path)
      projectPaths.set(posix.join(directory, path), path)
    }
  for (const file of detached) {
    if (file.artifactPath || consumed.has(file.path)) continue
    try {
      const map = read(file)
      if (!record(map) || typeof map.file !== 'string') continue
      const relative = mapTarget(map.file, posix.dirname(file.path))
      const direct = mapTarget(map.file, '.')
      const candidates = new Set<string>()
      if (paths.has(map.file)) candidates.add(map.file)
      for (const key of [direct, relative]) {
        const path = key && projectPaths.get(key)
        if (path) candidates.add(path)
      }
      const path = candidates.size === 1 ? candidates.values().next().value : undefined
      if (path && !seen.has(path)) {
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
  for (const [path, { origin }] of maps)
    if (!consumed.has(path))
      issues.push({
        code: 'orphan-map',
        origin,
        detail: 'No unique matching output in the selected directory.',
      })
  return { issues, modules }
}
