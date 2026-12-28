import { describe, expect, it } from 'vitest'
import { mapDirective, mappedSources } from '../../src/core/build/mappings.js'
import { analyzeBuild, parseBuildAnalysis } from '../../src/index.js'
import { buildInput, lookup, sourceMap } from './support.js'

async function inspect(code: string, name = 'app.js', sidecar = 'app.js.map') {
  const result = analyzeBuild(
    await buildInput({
      method: 'sourcemap',
      metadata: [],
      artifacts: [
        { path: name, content: code },
        { path: sidecar, content: JSON.stringify(sourceMap({ file: name })) },
      ],
    }),
  )
  expect(parseBuildAnalysis(JSON.stringify(result))).toEqual(result)
  return result
}

describe('map trailers', () => {
  it.each([
    ['app.js', 'a();// documentation: //# sourceMappingURL=private.map'],
    ['app.js', 'a();///# sourceMappingURL=private.map'],
    ['app.js', 'a();\n// /*# sourceMappingURL=private.map */'],
    ['app.js', 'a(); /* copyright /*# sourceMappingURL=private.map */'],
    ['app.js', 'a();\n//# sourceMappingURL=private.map /* hello */'],
    ['app.js', 'const a=`\n//# sourceMappingURL=private.map\n// `'],
    ['app.js', 'const a=`\n/*# sourceMappingURL=private.map */\n// `'],
    ['app.js', 'const a=`\n//# sourceMappingURL=private.map\n// `\n/* notice */'],
    ['app.js', '#!/usr/bin/env node //# sourceMappingURL=private.map'],
    ['app.js', 'a();\n/*! one\n /*@ sourceMappingURL=private.map */'],
    ['app.css', 'a{}/*! one\n /*# sourceMappingURL=private.map */'],
    ['app.css', 'a{} /* examples /*# sourceMappingURL=private.map */'],
  ])('does not bind a directive inside another token in %s, case %#', async (name, code) => {
    expect(mapDirective(code, name.endsWith('.css'))).toBeUndefined()
    const report = await inspect(code, name, 'private.map')
    expect(report.summary.confirmed).toBe(0)
    expect(report.issues.map((issue) => issue.code)).toContain('orphan-map')
  })

  it.each([
    ['app.js', '// /*# sourceMappingURL=app.js.map */'],
    ['app.js', '/*! license /*# sourceMappingURL=app.js.map */'],
    ['app.js', '/*! notice: /* wildcards */'],
    ['app.js', '// mentions a closing delimiter */'],
    ['app.css', '/* license /*# sourceMappingURL=app.css.map */'],
  ])('preserves the prior remote link before a misleading %s notice %#', async (name, footer) => {
    const css = name.endsWith('.css')
    const url = 'https://example.invalid/build.map'
    const head = css ? `a{}/*# sourceMappingURL=${url} */` : `a();//# sourceMappingURL=${url}`
    const code = `${head}\n${footer}`
    expect(mapDirective(code, css)?.url).toBe(url)
    const report = await inspect(code, name, `${name}.map`)
    expect(report.summary.confirmed).toBe(0)
    expect(report.issues.map((issue) => issue.code)).toContain('missing-map')
  })

  it.each([
    ['app.js', 'call("https://cdn.invalid/");//# sourceMappingURL=private.map'],
    ['app.js', 'a()/b;//@ sourceMappingURL=private.map\n// hello'],
    ['app.js', 'call(/[/]/);/*# sourceMappingURL=private.map */'],
    ['app.js', 'const s=`//# sourceMappingURL=fake.map`;//# sourceMappingURL=private.map'],
    ['app.js', 'a();/* prior */ /*# sourceMappingURL=private.map */ /* last */'],
    ['app.css', 'a{content:"/*"}/*# sourceMappingURL=private.map */'],
    ['app.css', 'a{background:url(//asset/path)}/*# sourceMappingURL=private.map */'],
  ])('keeps a genuine trailer after a slash or literal in %s, case %#', async (name, code) => {
    expect(mapDirective(code, name.endsWith('.css'))?.url).toBe('private.map')
    const result = await inspect(code, name, 'private.map')
    expect(result.summary.confirmed).toBe(1)
  })

  it('counts text inside a template even on a line shaped like a source directive', () => {
    const code = 'const a=`\n//# sourceMappingURL=private.map\n// `;'
    expect(
      mappedSources(sourceMap({ mappings: ';AAAA' }), code, 'dist', '/tmp')[0]?.positions,
    ).toBe(1)
  })

  it.each([
    '\n// license retained\n',
    '\n//# sourceURL=bundle.js',
    '\n/* license */\n// release\n',
    '\r\n/*! Licenses\n * https://example.invalid/terms\n */\r\n',
    '\u2028// note\u2029// last note',
    '\n// Example: //# sourceMappingURL=app.js.map',
  ])('does not replace a remote link with a stale adjacent map before %j', async (footer) => {
    const report = await inspect(
      `a();\n//# sourceMappingURL=https://example.invalid/a.map${footer}`,
    )
    expect(report.summary.confirmed).toBe(0)
    expect(report.issues.map((i) => i.code)).toContain('missing-map')
  })

  it.each([
    ['app.js', 'a();//# sourceMappingURL=private.map\n/*! license */'],
    ['app.js', 'a();\n//@ sourceMappingURL=private.map\n//# sourceURL=main.js'],
    ['app.css', 'a{}/*# sourceMappingURL=private.map */ /*! license */'],
    ['app.css', 'a{}\n/*# sourceMappingURL=private.map */\n/* notice\n * multiline */\n'],
  ])('keeps linked %s evidence before the trailer in %j', async (name, code) => {
    const report = await inspect(code, name, 'private.map')
    expect(report.issues).toEqual([])
    expect(lookup(report).evidence.find((e) => e.signal === 'mapped')).toMatchObject({
      reliability: 'strong',
      origin: 'dist/private.map',
    })
  })

  it('uses the last directive even when a footer follows it', async () => {
    const result = await inspect(
      'a()\n//# sourceMappingURL=app.js.map\n//# sourceMappingURL=missing.map\n// notice',
    )
    expect(result.summary.confirmed).toBe(0)
    expect(result.issues.map((i) => i.code)).toContain('missing-map')
  })

  it.each(['//# sourceMappingURL=   ', '/*# sourceMappingURL= */'])(
    'treats an empty URL in %j as a broken explicit link',
    async (directive) => {
      const result = await inspect(`a()\n${directive}`)
      expect(result.summary.confirmed).toBe(0)
      expect(result.issues.map((i) => i.code)).toContain('invalid-map')
    },
  )

  it('does not interpret a JS line directive as a CSS block comment', async () => {
    const result = await inspect('a{}\n//# sourceMappingURL=private.map', 'app.css', 'private.map')
    expect(result.summary.confirmed).toBe(0)
  })

  it.each([
    'const s="//# sourceMappingURL=not-a-directive";a()',
    'a()\n// Example: //# sourceMappingURL=x.map',
    'a()\n//# sourceMappingURL=old.map\nb()',
    'a()\n/*\n//# sourceMappingURL=sample.map\n */',
    'const s="/*# sourceMappingURL=not-a-directive */";',
  ])('does not promote other markers in %j to a link', (code) => {
    expect(mapDirective(code)).toBeUndefined()
  })

  it('does not count positions on a notice after a recognized trailer', () => {
    const code = 'a();\n//# sourceMappingURL=app.js.map\n/*! license */'
    const result = mappedSources(sourceMap({ mappings: ';AAAA;AAAA' }), code, 'dist', '/tmp')
    expect(result[0]?.positions).toBe(0)
  })
})
