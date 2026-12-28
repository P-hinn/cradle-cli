import { describe, expect, it } from 'vitest'
import { analyzeBuild, parseBuildAnalysis, verifyArtifact } from '../../src/index.js'
import { buildInput, lookup, sourceMap } from './support.js'

async function inspect(code: string, mappings: string, css = false, sourcesContent?: string[]) {
  const name = css ? 'app.css' : 'app.js'
  const output =
    code + (css ? '\n/*# sourceMappingURL=app.css.map */' : '\n//# sourceMappingURL=app.js.map')
  const artifacts = [
    { path: name, content: output },
    {
      path: `${name}.map`,
      content: JSON.stringify(sourceMap({ file: name, mappings, sourcesContent })),
    },
  ]
  const analysis = analyzeBuild(await buildInput({ method: 'sourcemap', artifacts, metadata: [] }))
  expect(parseBuildAnalysis(JSON.stringify(analysis))).toEqual(analysis)
  const component = lookup(analysis)
  const requirement = verifyArtifact(analysis, artifacts, {
    requireConfirmed: ['pkg:npm/ms@2.1.3'],
  }).requirements?.[0]
  return {
    component,
    requirement,
    proof: component.evidence.find((e) => e.provider === 'sourcemap'),
  }
}

describe('generated comments in source maps', () => {
  it.each([
    ['/*! @license preserved */', 'AAAA', false],
    ['  // copyright', 'EAAA', false],
    ['#!/usr/bin/env node\nhello()', 'AAAA', false],
    ['a()\n/*! @license preserved */\nb()', ';AAAA', false],
    ['a()\r\n/*! @license\r\n * preserved\r\n */\nb()', ';;CAAA', false],
    ['a()\n/* begin\n * preserved\n */b()', ';;;CAAA', false],
    ['/*! @license styles */\na{}', 'AAAA', true],
    ['a{}\n/* notice */b{}', ';GAAA', true],
    ['a()\n// one\u2028/* two */\u2029b()', ';AAAA;AAAA', false],
    ['/* first */ /** second */ a()', 'AAAA,YAAA', false],
  ] as const)('keeps %j as a weak listing for %s', async (code, mappings, css) => {
    const { component, requirement, proof } = await inspect(code, mappings, css)
    expect(component.state).toBe('UNKNOWN')
    expect(requirement?.status).toBe('unresolved')
    expect(proof).toMatchObject({ signal: 'listed', positions: 0, reliability: 'weak' })
    expect(proof?.detail).toContain('comment')
  })

  it('does not turn a mapped notice into code when original text is embedded', async () => {
    const notice = '/*! @license text */'
    const { component } = await inspect(`a()\n${notice}`, ';AAAA', false, [notice, ''])
    expect(component.state).toBe('UNKNOWN')
  })

  it.each([
    ['/*c*/a()', 'AAAA,KAAA', false],
    ['/*! @license */\na()', 'AAAA;AAAA', false],
    ['a()\n/*x\ny*/b()', ';AAAA;GAAA', false],
    ['  // license\na()', 'EAAA;AAAA', false],
    ['    a()', 'IAAA', false],
    ['const s="/* license */";', 'AAAA', false],
    ['const u="https://test.invalid";', 'AAAA', false],
    ['const pattern = `x\n/*\n`;\nrun()', ';;;AAAA', false],
    ['const pattern = `x\n/* glob`;\nrun()', ';;AAAA', false],
    ['/* first \n * @license `pkg`\n */\nrun()', ';EAAA;;AAAA', false],
    ['/*a*/b{}', 'AAAA,KAAA', true],
    ['/*! license */\na{}', 'AAAA;AAAA', true],
  ] as const)('keeps positions on payload in %j', async (code, mappings, css) => {
    const { component, proof, requirement } = await inspect(code, mappings, css)
    expect(component.state).toBe('ARTIFACT_CONFIRMED')
    expect(requirement?.status).toBe('met')
    expect(proof).toMatchObject({ signal: 'mapped', positions: 1 })
  })
})

// One mapped position marked with ^ in the generated code. Keep the
// expected location independent of the source map decoder.
function position(marked: string) {
  const [before, after] = marked.split('^')
  if (before === undefined || !after) throw new Error('Expected exactly one position')
  const rows = before.split(/\r\n|[\r\n\u2028\u2029]/)
  const digits = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  let value = (rows.at(-1)?.length ?? 0) * 2,
    text = ''
  do {
    const n = value % 32
    value = Math.floor(value / 32)
    text += digits[n + (value ? 32 : 0)]
  } while (value)
  return [before + after, `${';'.repeat(rows.length - 1)}${text}AAA`] as const
}

describe('comments following another module on a generated line', () => {
  it.each([
    ['const n=(x+y)/z;^/*! Notice */more()', false],
    ['const n=f()/2;^/*! Notice */more()', false],
    ['const n=x++/2;^/*! Notice */more()', false],
    ['const n=obj.in/3;^/*! Notice */more()', false],
    ['const n=π/2;^/*! Notice */more()', false],
    ['const n=(x/*one*/ / y);^/*! Notice */more()', false],
    ['const n=(x/*one*/ /*two*/ / y);^/*! Notice */more()', false],
    ['if (ok(a)) /[/*]/.test(b);^/*! Notice */more()', false],
    ['if /*c*/ (ok(a)) /[/*]/.test(b);^/*! Notice */more()', false],
    ['x / y;^/*! Notice */more()', false],
    ['x /= 2;^//! license\nmore()', false],
    ['const n = 1 / 2;/* ^notice */run()', false],
    ['const p=/[//]/;/*! ^notice */run()', false],
    ['const p=/x\\//g;/*! ^notice */run()', false],
    ['function f(){ return /[/*]/; }/*! ^notice */run()', false],
    [`const s=\`foo\${/** ^notice */run()}\``, false],
    [`const s=\`foo\${(()=>{ /* ^inner */ return 1})()}\``, false],
    [`const s=\`foo\${\`a\${a/b}\`}\`;/*! ^notice */`, false],
    ['before();^/*! @license notice */after()', false],
    ['before();/*! ^@license notice */after()', false],
    ['before();/*! @license notice *^/after()', false],
    ['before();/**/ /* ^second */after()', false],
    ['before();^//! @license notice\nafter()', false],
    ['before();//! ^@license notice\r\nafter()', false],
    ['before();/* copyright\n * ^notice */after()', false],
    ['before();/* copyright\n * notice ^*/after()', false],
    ['before();/* `first` */^/*! second */after()', false],
    ['before("https://example.test");/* ^notice */after()', false],
    ['a{color:blue}^/*! notice */b{}', true],
    ['a{background:url(x)}/*! ^notice */b{}', true],
    ['a{}/* first */ /* ^second */b{}', true],
    ['a{}/* first\n * ^more */b{}', true],
    ['a{}/* first\n * more ^*/b{}', true],
  ] as const)('reports only a listing for %j', async (marked, css) => {
    const [code, mappings] = position(marked)
    const { component, proof, requirement } = await inspect(code, mappings, css)
    expect(component.state).toBe('UNKNOWN')
    expect(requirement?.status).toBe('unresolved')
    expect(proof).toMatchObject({ signal: 'listed', positions: 0 })
    expect(proof?.detail).toContain('comment')
  })

  it.each([
    ['if (ok(a)) /[^/*]/.test(b);run()', false],
    ['if /*c*/ (ok(a)) /[^/*]/.test(b);run()', false],
    ['if (ok) /* label */ /[^/*]/.test(s);run()', false],
    ['function f(){ return /* label */ /[^/*]/; }', false],
    ['const z=1/2;const s=`foo\n/*!^bar*/`;', false],
    [`const s=\`a\${\`/*! ^literal */\`}b\`;`, false],
    [`const s=\`a\${foo({value:"/*! ^text */"})}b\`;`, false],
    ['function f(){return /[^/*]/;}', false],
    [`const s=\`x\${\`a\${b}\`} /*! ^text */\`;`, false],
    ['before();/*! notice */^after()', false],
    ['before();/*! notice\n */^after()', false],
    ['before();/* one */ /* two */^after()', false],
    ['before();// notice\u2028^after()', false],
    ['const s="/* ^text */";', false],
    ["const s='a\\'/*! ^text */';", false],
    ['const s="https:^//example.com"', false],
    ['const s=`/*! ^text */`', false],
    ['const s=`first\n^/*! text */\nlast`', false],
    ['const s=`first\\`/*! ^text */`', false],
    ['const s="text\\\n^/*! text */"', false],
    ['const re=/[^/*]/;run()', false],
    ['const re=/[/*]/;^run()', false],
    ['const re=/[//]/;^run()', false],
    ['const re=/abc/^*factor;run()', false],
    ['const r=a^/b*c;', false],
    ['a{}/*! notice */^b{}', true],
    ['a{background:url(https:^//example.test/a)}', true],
    ['a{background:url(data:application/*,^text)}', true],
    ['a{content:"/* ^text */"}', true],
    ["a{content:'/* ^text */'}", true],
    ['a{background:url("x)/* ^text */")}', true],
  ] as const)('retains the mapped payload in %j', async (marked, css) => {
    const [code, mappings] = position(marked)
    const { component, proof, requirement } = await inspect(code, mappings, css)
    expect(component.state).toBe('ARTIFACT_CONFIRMED')
    expect(requirement?.status).toBe('met')
    expect(proof).toMatchObject({ signal: 'mapped', positions: 1 })
  })
})
