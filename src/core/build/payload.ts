/** A valid Wasm module can consist of just a header and custom sections.
 * Require a non-empty code section. Never instantiate or execute a module.
 * The native validator checks the binary before we traverse its section table. */
export function hasWasmCode(bytes: Uint8Array) {
  // Node can disable the Wasm global. Keep the public types independent
  // of browser libraries and abstain if validation is unavailable.
  const { WebAssembly } = globalThis as { WebAssembly?: { validate(bytes: Uint8Array): boolean } }
  if (
    bytes.length <= 8 ||
    typeof WebAssembly?.validate !== 'function' ||
    !WebAssembly.validate(bytes)
  )
    return false
  let offset = 8
  function u32() {
    let value = 0
    for (let shift = 0; shift < 35; shift += 7) {
      const byte = bytes[offset++]
      if (byte === undefined) break
      value |= (byte & 127) << shift
      if (byte < 128) return value >>> 0
    }
    return Number.NaN
  }
  while (offset < bytes.length) {
    const id = bytes[offset++]
    const length = u32()
    if (id === 10) return length > 0 && u32() > 0
    offset += length
  }
  return false
}

// Copied files only need the first possible payload offset.
const scriptTrivia = /\s+|\/\*[\s\S]*?(?:\*\/|$)|(?:\/\/|^#!)[^\r\n\u2028\u2029]*/y
const styleTrivia = /\s+|\/\*[\s\S]*?(?:\*\/|$)/y

export function payloadStart(text: string, css: boolean): number {
  const trivia = css ? styleTrivia : scriptTrivia
  let start = 0
  while (start < text.length) {
    trivia.lastIndex = start
    if (!trivia.test(text)) break
    start = trivia.lastIndex
  }
  return start
}

// JavaScript uses slash both as an operator and as a literal delimiter.
// Recognize common expression starts without evaluating the program.
const beforePattern = new Set([
  'await',
  'case',
  'delete',
  'do',
  'else',
  'in',
  'instanceof',
  'new',
  'of',
  'return',
  'throw',
  'typeof',
  'void',
  'yield',
])
const control = new Set(['if', 'for', 'while', 'with', 'catch'])
const wordPart = /[\w$\u0080-\uffff]/

function keywordBefore(text: string, i: number, words: Set<string>) {
  const end = i + 1
  // The longest keyword in either set is "instanceof".
  while (i >= 0 && wordPart.test(text.charAt(i))) {
    if (end - i > 10) return false
    i--
  }
  const word = text.slice(i + 1, end)
  if (!words.has(word)) return false
  while (i >= 0 && /\s/.test(text.charAt(i))) i--
  return text.charAt(i) !== '.'
}

function possiblePattern(text: string, previous: number, lastControl: number) {
  if (previous < 0) return true
  const last = text.charAt(previous)
  if (last === ')') return previous === lastControl
  if (/["'`\]]/.test(last)) return false
  if ((last === '+' || last === '-') && text.charAt(previous - 1) === last) return false
  return !wordPart.test(last) || keywordBefore(text, previous, beforePattern)
}

/** Mappings arrive in generated order. Keep a single comment range, even
 * for a minified output with many notices. Skip strings and CSS URLs so
 * that comment-like text inside a literal remains ordinary payload. */
export function commentLookup(
  text: string,
  css: boolean,
  limit: number,
  visit?: (start: number, end: number) => void,
) {
  const shebang = !css && text.startsWith('#!')
  const lineEnd = /[\r\n\u2028\u2029]/g
  // Only inspect literals if a mapping reaches a possible delimiter.
  // Advancing the two cursors never revisits earlier input.
  const markers = css ? /\/\*/g : /\/[*/]/g
  function nextMarker(start: number) {
    markers.lastIndex = start
    const next = markers.exec(text)
    return next && next.index < limit ? next.index : Infinity
  }
  let until = shebang ? endOfLine(2) : 0
  let marker = nextMarker(until)
  if (!shebang && marker === Infinity) return
  const tokens = css ? /["'\\)]|\/\*|\burl\(/gi : /["'`\\/{}()]/g
  tokens.lastIndex = until
  const double = /["\\\r\n]/g
  const single = /['\\\r\n]/g
  const template = /[`\\]|\$\{/g
  const pattern = /[\\[\]/\r\n\u2028\u2029]/g
  const substitutions: number[] = []
  let depth = 0
  function endOfLine(start: number) {
    lineEnd.lastIndex = start
    return lineEnd.exec(text)?.index ?? text.length
  }
  function skipString(quote: RegExp, start: number) {
    quote.lastIndex = start
    for (let at = quote.exec(text); at; at = quote.exec(text)) {
      if (at[0] !== '\\') return quote.lastIndex
      quote.lastIndex += text.startsWith('\r\n', quote.lastIndex) ? 2 : 1
    }
    return text.length
  }

  function skipTemplate(start: number) {
    template.lastIndex = start
    for (let at = template.exec(text); at; at = template.exec(text)) {
      if (at[0] === '\\') template.lastIndex++
      else if (at[0] === '`') return template.lastIndex
      else {
        // Resume literal text only after the matching interpolation brace.
        if (substitutions.length >= 128) return text.length
        substitutions.push(depth)
        return template.lastIndex
      }
    }
    return text.length
  }
  function skipPattern(start: number) {
    let inClass = false
    pattern.lastIndex = start
    for (let at = pattern.exec(text); at; at = pattern.exec(text)) {
      const c = at[0]
      if (c === '\\') pattern.lastIndex++
      else if (c === '[') inClass = true
      else if (c === ']') inClass = false
      else if (c !== '/' || !inClass) return pattern.lastIndex
    }
    return text.length
  }

  let url = false
  let parentheses = 0
  let lastControl = -1
  const conditions: number[] = []
  let beforeComment = -1
  // Consecutive comments act like whitespace between tokens.
  function previous(start: number) {
    let i = start - 1
    while (i >= until && /\s/.test(text.charAt(i))) i--
    return i < until ? beforeComment : i
  }
  function advance() {
    while (tokens.lastIndex <= marker) {
      const at = tokens.exec(text)
      if (!at) {
        marker = Infinity
        return
      }
      const token = at[0]
      if (token === '"' || token === "'") {
        tokens.lastIndex = skipString(token === '"' ? double : single, tokens.lastIndex)
      } else if (token === '`') {
        tokens.lastIndex = skipTemplate(tokens.lastIndex)
      } else if (token === '{') {
        depth++
      } else if (token === '}') {
        if (substitutions.at(-1) === depth) {
          substitutions.pop()
          tokens.lastIndex = skipTemplate(tokens.lastIndex)
        } else if (depth) depth--
      } else if (token === '\\') {
        tokens.lastIndex++
      } else if (token === '(') {
        parentheses++
        if (conditions.length < 128 && keywordBefore(text, previous(at.index), control))
          conditions.push(parentheses)
      } else if (token === ')') {
        if (css) url = false
        else {
          if (conditions.at(-1) === parentheses) {
            conditions.pop()
            lastControl = at.index
          }
          if (parentheses) parentheses--
        }
      } else if (css && token.endsWith('(')) {
        url = true
      } else if (!url && at.index === marker) {
        beforeComment = previous(marker)
        if (text[marker + 1] === '*') {
          const end = text.indexOf('*/', marker + 2)
          until = end < 0 ? text.length : end + 2
        } else until = endOfLine(marker + 2)
        visit?.(marker, until)
        tokens.lastIndex = until
      } else if (!css && possiblePattern(text, previous(at.index), lastControl)) {
        tokens.lastIndex = skipPattern(tokens.lastIndex)
      }
    }
    marker = nextMarker(tokens.lastIndex)
  }
  return (position: number) => {
    while (position >= marker) advance()
    return position < until
  }
}
