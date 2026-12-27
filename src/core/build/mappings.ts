import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import { record, size } from './adapters/common.js'
import { normalizeId, slash } from './identity.js'

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
interface Offset {
  line: number
  column: number
}
interface MappedSource {
  module: string
  positions: number
  sourceSha256?: string
}
interface MapContext {
  lines: string[]
  base: string
  projectDir: string
  sources: MappedSource[]
  segments: number
  hashSources: boolean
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

/**
 * ECMA-426. Count source-bearing segments that address the emitted text.
 * Coordinates are UTF-16 code units, not bytes. Never count source-list
 * entries, whole generated lines or names as delivered modules.
 */
export function mappedSources(
  map: unknown,
  code: string,
  base: string,
  projectDir: string,
  hashSources = false,
) {
  const context: MapContext = {
    lines: code.split(/\r\n|[\r\n\u2028\u2029]/),
    base,
    projectDir,
    sources: [],
    segments: 0,
    hashSources,
  }
  readMap(map, context, { line: 0, column: 0 }, undefined, 0)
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
      const text = context.lines[section.start.line]
      if (
        text === undefined ||
        section.start.column > text.length ||
        (boundary && order(section.start, boundary) >= 0)
      )
        malformed('Unordered or out-of-range section offsets.')
      readMap(section.map, context, section.start, boundary, depth + 1)
    }
    return
  }
  if (!Array.isArray(map.sources) || typeof map.mappings !== 'string')
    malformed('Expected sources and VLQ mappings.')
  if (map.names !== undefined && !Array.isArray(map.names)) malformed('Expected a names array.')
  if (map.sourceRoot != null && typeof map.sourceRoot !== 'string')
    malformed('Expected a string sourceRoot.')
  const root = typeof map.sourceRoot === 'string' ? slash(map.sourceRoot) : ''
  const content = context.hashSources && Array.isArray(map.sourcesContent) ? map.sourcesContent : []
  const entries = map.sources.map((file: unknown, i: number) => {
    if (file === null) return null
    if (typeof file !== 'string') malformed('Invalid source path.')
    const path =
      root && !/^(?:[a-zA-Z][\w+.-]*:|\/)/.test(file) ? `${root.replace(/\/$/, '')}/${file}` : file
    const module = normalizeId(path, context.projectDir, context.base)
    const raw = content[i]
    const entry: MappedSource = { module, positions: 0 }
    if (typeof raw === 'string' && raw.length)
      entry.sourceSha256 = createHash('sha256').update(raw).digest('hex')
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
      const d = BASE64.indexOf(raw.charAt(i++))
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
    const generated = context.lines[position.line]
    if (
      column < 0 ||
      generated === undefined ||
      position.column > generated.length ||
      (end && order(position, end) >= 0)
    )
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
      // A final column at the line boundary is a valid sentinel, not a byte.
      if (
        entry &&
        position.column < generated.length &&
        !/\s/.test(generated.charAt(position.column)) &&
        !/^\s*(?:\/\/[#@]|\/\*[#@])\s*sourceMappingURL=/.test(generated.slice(0, 128))
      )
        active = entry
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
  return posix.normalize(posix.join(base, decoded))
}
