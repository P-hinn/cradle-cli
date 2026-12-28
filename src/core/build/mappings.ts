import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import { BASE64 } from '../validation.js'
import { record, size } from './adapters/common.js'
import { normalizeId, type ProjectRoot, slash } from './identity.js'
import { commentLookup } from './payload.js'
import { onlyReexports } from './reexports.js'

const digits = new Int8Array(128).fill(-1)
for (let i = 0; i < BASE64.length; i++) digits[BASE64.charCodeAt(i)] = i
interface Offset {
  line: number
  column: number
}
interface MappedSource {
  module: string
  positions: number
  sourceSha256?: string
  reexportOnly?: true
  comment?: true
  mismatch?: Offset
}
interface MapContext {
  generated: ReturnType<typeof generatedLines>
  comment: ReturnType<typeof commentLookup>
  base: string
  projectDir: ProjectRoot
  sources: MappedSource[]
  segments: number
  hashSources: boolean
  reviewReexports: boolean
}

function malformed(detail: string): never {
  throw new Error(detail)
}
function order(a: Offset, b: Offset) {
  return a.line - b.line || a.column - b.column
}
function add(parent: Offset, position: Offset): Offset {
  return {
    line: parent.line + position.line,
    column: position.column + (position.line === 0 ? parent.column : 0),
  }
}

// Generated positions (including section boundaries) must be monotone. Keep
// only the current line, even for an output with millions of blank lines.
function generatedLines(text: string, limit: number) {
  const breaks = /\r\n|[\n\r\u2028\u2029]/g
  let line = -1
  let next = 0
  const current = { text: '', start: 0, limit: 0 }
  return (index: number) => {
    if (index < line || index > text.length) return
    while (line < index) {
      if (next > text.length) return
      const start = next
      const end = breaks.exec(text)
      next = end ? breaks.lastIndex : text.length + 1
      if (++line === index) {
        current.text = text.slice(start, end?.index)
        current.start = start
        current.limit = limit - start
      }
    }
    return current
  }
}

// Original positions may move backwards. Learn each length at most once
// and only as far as a segment actually refers. Columns count UTF-16 units.
function originalBounds(text: string) {
  const breaks = /\r\n|[\n\r\u2028\u2029]/g
  // Sparse pages avoid growing one huge JS array for newline-heavy inputs.
  // Leave the first page dynamic so small sources only pay for visited lines.
  const widths: (number[] | Uint32Array)[] = [[]]
  const pageSize = 4096
  let next = 0
  let count = 0
  return (line: number, column: number) => {
    if (line + column > text.length) return false
    while (line >= count) {
      if (next > text.length) return false
      const end = breaks.exec(text)
      const width = (end?.index ?? text.length) - next
      if (width) {
        const page = Math.floor(count / pageSize)
        const block = widths[page] ?? new Uint32Array(pageSize)
        block[count % pageSize] = width
        widths[page] = block
      }
      next = end ? breaks.lastIndex : text.length + 1
      count++
    }
    return column <= (widths[Math.floor(line / pageSize)]?.[line % pageSize] ?? 0)
  }
}

function lineStart(text: string, line: number) {
  for (let span = 64; line; span *= 2) {
    // Capping the first probe keeps short comment lines cheap. Larger
    // ranges let native search handle minified code and inline data URLs.
    const chunk = text.slice(Math.max(0, line - span), line)
    line -= chunk.length
    if (/[\n\r\u2028\u2029]/.test(chunk)) {
      line +=
        1 +
        Math.max(
          chunk.lastIndexOf('\n'),
          chunk.lastIndexOf('\r'),
          chunk.lastIndexOf('\u2028'),
          chunk.lastIndexOf('\u2029'),
        )
      break
    }
  }
  return line
}

function commentUrl(text: string, start: number, end: number) {
  const block = text.charAt(start + 1) === '*'
  if (block && !text.endsWith('*/', end)) return
  const body = text.slice(start + 2, block ? end - 2 : end)
  const url = /^[#@]\s*sourceMappingURL=([^\s"'`]*)\s*$/.exec(body)?.[1]
  if (url !== undefined && !url.includes('*/')) return url
}

/** Most build outputs end with a single directive on its own line. Check
 * that form without scanning literals in the whole file. For a footer,
 * earlier delimiters or example text, use actual lexical comment ranges. */
export function mapDirective(text: string, css = false) {
  const marker = text.indexOf('sourceMappingURL=')
  if (marker < 0) return
  let start = marker
  while (start && /\s/.test(text.charAt(start - 1))) start--
  start -= 3
  const block = text.startsWith('/*', start)
  if (start >= 0 && (block || (!css && text.startsWith('//', start)))) {
    const prefix = text.slice(lineStart(text, start), start)
    if (
      (!block || text.indexOf('/*') === start) &&
      (block || !/[\n\r\u2028\u2029]/.test(text.slice(start, marker))) &&
      (css || (!prefix.includes('/') && !prefix.startsWith('#!')))
    ) {
      const url = commentUrl(text, start, text.trimEnd().length)
      if (url !== undefined) return { url, start }
    }
  }

  let link: { url: string; start: number } | undefined
  let end = 0
  const scan = commentLookup(text, css, text.length, (from, to) => {
    if (link && /\S/.test(text.slice(end, from))) link = undefined
    const url = commentUrl(text, from, to)
    if (url !== undefined) link = { url, start: from }
    end = to
  })
  scan?.(text.length)
  return link && !/\S/.test(text.slice(end)) ? link : undefined
}

/**
 * ECMA-426. Count source-bearing segments that address the emitted text.
 * Coordinates are UTF-16 code units, not bytes. Never count source-list
 * entries, whole generated lines or names as delivered modules.
 */
export function mappedSources(
  map: unknown,
  code: string,
  base: string,
  projectDir: ProjectRoot,
  hashSources = false,
  reviewReexports = false,
  { css = false, limit = mapDirective(code, css)?.start ?? code.length } = {},
) {
  const context: MapContext = {
    generated: generatedLines(code, limit),
    comment: commentLookup(code, css, limit),
    base,
    projectDir,
    sources: [],
    segments: 0,
    hashSources,
    reviewReexports,
  }
  readMap(map, context, { line: 0, column: 0 }, undefined, 0)
  for (const entry of context.sources) if (entry.mismatch) entry.positions = 0
  return context.sources
}

function readMap(
  map: unknown,
  context: MapContext,
  offset: Offset,
  end: Offset | undefined,
  depth: number,
): void {
  if (depth > 8 || !record(map) || map.version !== 3)
    malformed('Expected a version 3 map within the nesting limit.')
  if (map.file !== undefined && typeof map.file !== 'string') malformed('Expected a string file.')
  if ('sections' in map) {
    if (!Array.isArray(map.sections) || 'mappings' in map || 'sources' in map)
      malformed('Invalid indexed map.')
    const sections = map.sections.map((entry: unknown) => {
      if (
        !record(entry) ||
        !record(entry.offset) ||
        !size(entry.offset.line) ||
        !size(entry.offset.column) ||
        !('map' in entry) ||
        'url' in entry
      )
        malformed(
          'Expected an embedded section with a non-negative offset. External sections are not loaded.',
        )
      return {
        start: add(offset, { line: entry.offset.line, column: entry.offset.column }),
        map: entry.map,
      }
    })
    for (const [i, section] of sections.entries()) {
      const boundary = sections[i + 1]?.start ?? end
      const generated = context.generated(section.start.line)
      if (
        !generated ||
        section.start.column > generated.text.length ||
        (boundary && order(section.start, boundary) >= 0)
      )
        malformed('Unordered or out-of-range section offsets.')
      readMap(section.map, context, section.start, boundary, depth + 1)
    }
    return
  }
  if (!Array.isArray(map.sources) || typeof map.mappings !== 'string')
    malformed('Expected sources and VLQ mappings.')
  if (
    map.names !== undefined &&
    (!Array.isArray(map.names) || map.names.some((name) => typeof name !== 'string'))
  )
    malformed('Expected strings in the names array.')
  if (map.sourceRoot != null && typeof map.sourceRoot !== 'string')
    malformed('Expected a string sourceRoot.')
  // ECMA-426 DecodeSourceMapSources concatenates a nonempty prefix
  // before URL resolution. Resolving each source independently could
  // rebind a nested dependency to an unrelated top-level installation.
  const root = typeof map.sourceRoot === 'string' ? slash(map.sourceRoot) : ''
  const prefix = root && !root.endsWith('/') ? `${root}/` : root
  if (map.sourcesContent != null && !Array.isArray(map.sourcesContent))
    malformed('Expected a sourcesContent array.')
  const content: unknown[] = Array.isArray(map.sourcesContent) ? map.sourcesContent : []
  // A sparse list is legitimate. Surplus strings have no corresponding
  // source, but the field must still contain only strings and nulls.
  if (content.some((value) => value !== null && typeof value !== 'string'))
    malformed('Invalid embedded source content.')
  const bounds: ReturnType<typeof originalBounds>[] = []
  const entries = map.sources.map((file: unknown, i: number) => {
    const raw = content[i]
    if (file === null) return null
    if (typeof file !== 'string') malformed('Invalid source path.')
    const module = normalizeId(prefix + file, context.projectDir, context.base)
    const entry: MappedSource = { module, positions: 0 }
    if (typeof raw === 'string' && raw.length) {
      if (context.reviewReexports && onlyReexports(raw)) entry.reexportOnly = true
      if (context.hashSources || entry.reexportOnly)
        entry.sourceSha256 = createHash('sha256').update(raw).digest('hex')
    }
    context.sources.push(entry)
    return entry
  })
  const names = Array.isArray(map.names) ? map.names.length : 0
  const raw = map.mappings
  let i = 0,
    line = 0,
    column = 0,
    source = 0,
    originalLine = 0,
    originalColumn = 0,
    name = 0
  function vlq() {
    let n = 0,
      factor = 1
    while (i < raw.length) {
      const d = digits[raw.charCodeAt(i++)] ?? -1
      if (d < 0 || factor > 2 ** 30) malformed('Invalid VLQ digit or width.')
      n += (d & 31) * factor
      if (n > 0xffffffff) malformed('VLQ exceeds 32 bits.')
      if (d < 32) return n % 2 === 0 ? n / 2 : n === 1 ? -(2 ** 31) : -Math.floor(n / 2)
      factor *= 32
    }
    return malformed('Truncated VLQ value.')
  }
  const more = () => i < raw.length && raw[i] !== ',' && raw[i] !== ';'
  let previousColumn = -1
  let previousEntry: MappedSource | undefined
  let generatedLine = -1
  let generated = ''
  let generatedStart = 0
  let payloadEnd = 0
  while (i < raw.length) {
    if (raw[i] === ';') {
      line++
      column = 0
      previousColumn = -1
      previousEntry = undefined
      i++
      continue
    }
    if (++context.segments > 5_000_000) malformed('Too many mapping segments.')
    const delta = vlq()
    if (delta < 0) malformed('Out-of-order generated columns.')
    column += delta
    const position = add(offset, { line, column })
    if (generatedLine !== position.line) {
      const current = context.generated(position.line)
      if (current === undefined) malformed('Generated position outside its output or section.')
      generated = current.text
      generatedLine = position.line
      generatedStart = current.start
      payloadEnd = Math.min(current.limit, generated.length)
    }
    if (position.column > generated.length || (end && order(position, end) >= 0))
      malformed('Generated position outside its output or section.')
    let active: MappedSource | undefined
    if (more()) {
      source += vlq()
      originalLine += vlq()
      originalColumn += vlq()
      if (originalLine < 0 || originalColumn < 0 || source < 0 || source >= entries.length)
        malformed('Invalid original position or source index.')
      if (more()) {
        name += vlq()
        if (name < 0 || name >= names || more()) malformed('Invalid name or segment length.')
      }
      const entry = entries[source]
      const embedded = content[source]
      if (
        entry &&
        (originalLine || originalColumn) &&
        typeof embedded === 'string' &&
        !entry.mismatch
      ) {
        let contains = bounds[source]
        if (!contains) {
          contains = originalBounds(embedded)
          bounds[source] = contains
        }
        if (!contains(originalLine, originalColumn))
          entry.mismatch = { line: originalLine, column: originalColumn }
      }
      // A final column at the line boundary is a valid sentinel, not a byte.
      if (entry && position.column < payloadEnd && !/\s/.test(generated.charAt(position.column))) {
        if (context.comment?.(generatedStart + position.column)) entry.comment = true
        else active = entry
      }
    }
    // A zero-width segment cannot substantiate a second attribution. Drop
    // ambiguous ties, count duplicate positions from one source only once.
    if (column === previousColumn) {
      if (previousEntry && active !== previousEntry) {
        previousEntry.positions--
        previousEntry = undefined
      }
    } else {
      if (active) active.positions++
      previousColumn = column
      previousEntry = active
    }
    if (raw[i] === ',') {
      i++
      if (!more()) malformed('Empty mapping segment.')
    }
  }
}

export function mapTarget(raw: string, base: string) {
  const path = slash(raw)
  if (!path || /^(?:[a-zA-Z][\w+.-]*:|\/)/.test(path)) return undefined
  let decoded: string
  try {
    decoded = decodeURIComponent(path.split(/[?#]/)[0] ?? '')
  } catch {
    return undefined
  }
  // Check again after decoding. posix.join('dist', '/a.map') would
  // otherwise reinterpret an encoded absolute URL as a local sibling.
  if (!decoded || /^(?:[a-zA-Z][\w+.-]*:|[\\/])/.test(decoded) || decoded.includes('\0'))
    return undefined
  return posix.join(base, decoded)
}
