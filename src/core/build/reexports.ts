// Identifiers accepted in a local binding are narrower than export names.
const reserved = new Set(
  (
    'arguments await break case catch class const continue debugger default delete do else enum eval ' +
    'export extends false finally for function if implements import in instanceof interface let new ' +
    'null package private protected public return static super switch this throw true try typeof var ' +
    'void while with yield'
  ).split(' '),
)

/**
 * Recognize a narrow, complete sequence of ESM re-exports. No evaluation,
 * import resolution or function inspection. An unrecognized token anywhere
 * leaves the original map observation unchanged.
 */
export function onlyReexports(source: string): boolean {
  if (source.length > 65536 || !source.includes('export') || !source.includes('from')) return false

  // Sticky matching never skips over an unsupported expression. Strings
  // intentionally exclude escape sequences and line terminators.
  const token =
    /\s+|\/\/[^\r\n\u2028\u2029]*|\/\*[\s\S]*?\*\/|[a-zA-Z_$][\w$]*|"[^"\\\r\n\u2028\u2029]+"|'[^'\\\r\n\u2028\u2029]+'|[{}*,;]/y
  let word = ''
  let lineBreak = false
  function advance() {
    lineBreak = false
    while (token.lastIndex < source.length) {
      const next = token.exec(source)
      if (!next) {
        word = '?' // an unsupported token, distinct from the end of input
        return
      }
      word = next[0]
      if (!/^[\s/]/.test(word)) return
      if (/[\r\n\u2028\u2029]/.test(word)) lineBreak = true
    }
    word = ''
  }
  function take(expected: string) {
    if (word !== expected) return false
    advance()
    return true
  }
  function identifier() {
    if (!/^[a-zA-Z_$]/.test(word)) return
    const name = word
    advance()
    return name
  }
  function origin() {
    if (!take('from') || !/^['"]/.test(word)) return false
    advance()
    return true
  }

  // A local export is a forwarding clause only when every referenced
  // name was imported and every imported binding was forwarded. Defer the
  // comparison because imports can occur after exports in ESM.
  const imported = new Set<string>()
  const forwarded = new Set<string>()
  const publicNames = new Set<string>()
  function register(names: Set<string>, name: string | undefined) {
    if (!name || names.has(name) || (names === imported && reserved.has(name))) return false
    names.add(name)
    return true
  }
  function named(names: Set<string>) {
    if (!take('{')) return
    const inputs: string[] = []
    do {
      const input = identifier()
      if (!input || !register(names, take('as') ? identifier() : input)) return
      inputs.push(input)
    } while (take(',') && word !== '}')
    return take('}') ? inputs : undefined
  }
  function importClause() {
    if (word !== '{' && word !== '*') {
      if (!register(imported, identifier())) return false
      if (!take(',')) return origin()
    }
    if (take('*')) return take('as') && register(imported, identifier()) && origin()
    return !!named(imported) && origin()
  }
  function exportClause() {
    if (take('*')) {
      if (take('as') && !register(publicNames, identifier())) return false
      return origin()
    }
    const inputs = named(publicNames)
    if (!inputs) return false
    if (word === 'from') return origin()
    for (const name of inputs) forwarded.add(name)
    return true
  }

  advance()
  do {
    if (take('export')) {
      if (!exportClause()) return false
    } else if (!take('import') || !importClause()) return false
    if (!take(';') && word && !lineBreak) return false
  } while (word)
  if (imported.size !== forwarded.size) return false
  for (const name of forwarded) if (!imported.has(name)) return false
  return true
}
