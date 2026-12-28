import { CradleError } from './errors.js'
import { withoutBom } from './utf8.js'

type Names = string | string[] | Set<string>

/** JSON.parse has already validated the grammar. Find the first quote
 * preceded by an even number of backslashes, skipping opaque values such
 * as embedded source text without a second decode. */
function closingQuote(text: string, start: number) {
  let quote = text.indexOf('"', start)
  while (text.charAt(quote - 1) === '\\') {
    let escapes = 1
    while (text.charAt(quote - 1 - escapes) === '\\') escapes++
    if (escapes % 2 === 0) break
    quote = text.indexOf('"', quote + 1)
  }
  return quote
}

/** A repeated property can change an inventory, even when one spelling
 * uses Unicode escapes. Reject the ambiguity instead of keeping the last
 * value. Arrays introduce no names, so only object scopes need a stack.
 * https://www.rfc-editor.org/rfc/rfc8259#section-4 */
export function parseJson(text: string, source?: string): unknown {
  const value: unknown = JSON.parse(withoutBom(text))
  if (value === null || typeof value !== 'object') return value
  const scopes: (Names | undefined)[] = []
  const tokens = /[{}"]/g
  while (tokens.test(text)) {
    const start = tokens.lastIndex
    const token = text.charAt(start - 1)
    if (token === '{') {
      scopes.push(undefined)
      continue
    }
    if (token === '}') {
      scopes.pop()
      continue
    }
    const end = closingQuote(text, start)
    tokens.lastIndex = end + 1
    let i = end + 1
    while (text.charCodeAt(i) <= 32) i++
    if (text.charAt(i) !== ':') continue
    const raw = text.slice(start, end)
    const key = raw.includes('\\') ? (JSON.parse(text.slice(start - 1, end + 1)) as string) : raw
    const depth = scopes.length - 1
    const names = scopes[depth]
    // Many bundler records have just one field. Avoid a Set per module
    // while keeping the work bounded for large package and input tables.
    if (names === undefined) {
      scopes[depth] = key
      continue
    }
    if (typeof names === 'string') {
      if (names !== key) {
        scopes[depth] = [names, key]
        continue
      }
    } else if (Array.isArray(names)) {
      if (!names.includes(key)) {
        names.push(key)
        if (names.length === 12) scopes[depth] = new Set(names)
        continue
      }
    } else {
      const prior = names.size
      names.add(key)
      if (prior !== names.size) continue
    }
    throw new CradleError(
      `Duplicate JSON property${source ? ` in ${source}` : ''} at UTF-16 offset ${start - 1}.`,
      'Use each property name only once within an object.',
    )
  }
  return value
}
