import assert from 'node:assert/strict'
import { describe, expect, it } from 'vitest'
import { parseJson } from '../src/core/json.js'

describe('unique JSON object names', () => {
  it('only ignores one initial byte order mark and retains the original offsets', () => {
    expect(parseJson('\ufeff{"v":"\ufefftext"}')).toEqual({ v: '\ufefftext' })
    expect(() => parseJson('\ufeff\ufeff{}')).toThrow(SyntaxError)
    expect(() => parseJson(' \ufeff{}')).toThrow(SyntaxError)
    expect(() => parseJson('\ufeff{"v":1,"v":2}')).toThrow('UTF-16 offset 8')
  })

  it.each([
    '{"a":1,"a":2}',
    '{"x":{"a":1,"a":2},"y":3}',
    '{"":1,"":null}',
    '{"__proto__":{},"__proto__":[]}',
    '{"constructor":"x","constructor":false}',
    '{"a":1,"A":2,"\\u0061":null}',
    '{"@id":"one","\\u0040id":null}',
    '{"scope/name":1,"scope\\/name":2}',
    '{"a\\"b":1,"a\\u0022b":2}',
    '{"a\\\\":1,"a\\u005C":2}',
    '{"a\\n":1,"a\\u000a":2}',
    '{"💻":{"a":[]},"\\ud83d\\udcbb":"overwritten"}',
    '{"x":1,"s":[{},[{"x":3}]],"x":true}',
    '[{}, {"x" \n\t:0, "x" :1}]',
    '{"a":1,"b":2,"c":3,"d":4,"e":5,"f":6,"g":7,"h":8,"i":9,"j":10,"k":11,"l":12,"m":13,"i":14}',
  ])('does not silently keep the last value %#', (raw) => {
    expect(() => parseJson(raw)).toThrow(/Duplicate JSON property/)
  })

  it('uses the second key offset and keeps untrusted names out of diagnostics', () => {
    const prefix = '{"💻":1,"secret\\nkey":2,'
    expect(() => parseJson(`${prefix}"secret\\nkey":3}`, 'test.json')).toThrow(
      `Duplicate JSON property in test.json at UTF-16 offset ${prefix.length}.`,
    )
  })

  it.each([
    '0',
    'false',
    'null',
    '"literal"',
    '{}',
    '[]',
    '{"a":1,"A":2}',
    '{"é":1,"e\\u0301":2}',
    '{"a":1,"nested":{"a":2},"items":[{"a":3},{"a":4}]}',
    '{"a":"\\\\","b":"ends with escaped quote\\"","__proto__":2,"constructor":["key"]}',
    '["{","}",":", "}{",{"x":"x"}]',
    JSON.stringify({
      source: 'const t="{}"; // "key": {"key": "x"}',
      map: '{"names":1,"names":2}',
    }),
    JSON.stringify(Object.fromEntries(Array.from({ length: 100 }, (_, i) => [String(i), i]))),
  ])('preserves ordinary JSON %#', (raw) => {
    // A JSON field named "constructor" is ordinary data, including an array.
    assert.deepEqual(parseJson(raw), JSON.parse(raw))
  })

  it('handles arbitrary runs of backslashes before quotes in keys and values', () => {
    for (let n = 0; n < 128; n++) {
      const name = `field${'\\'.repeat(n)}"end`
      const value = `${'\\'.repeat(n)}"key":"value"${'\\'.repeat(n)}`
      const valid = JSON.stringify({ name, value, [name]: value })
      expect(parseJson(valid)).toStrictEqual(JSON.parse(valid))
      const duplicate = `${valid.slice(0, -1)},${JSON.stringify(name)}:false}`
      expect(() => parseJson(duplicate)).toThrow(/Duplicate JSON/)
    }
  })
  it('uses no recursive traversal for many levels of unknown fields', () => {
    const raw = `${'{"key":['.repeat(15000)}0${']}'.repeat(15000)}`
    expect(() => parseJson(raw)).not.toThrow()
    expect(() => parseJson(raw.replace('0', '{"key":0,"key":0}'))).toThrow(/Duplicate JSON/)
  })
  it.each(['{', '{"k":true,}', String.raw`{"unfinished\":\"}`, '/* not JSON */ {}'])(
    'retains the native syntax check %#',
    (raw) => {
      expect(() => parseJson(raw)).toThrow(SyntaxError)
    },
  )
})
