// Check individual generated positions without executing any of the snippets.
// The parsers are already pinned by the lab lockfile through webpack and Vite.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { encode } from '@jridgewell/sourcemap-codec'
import { parse } from 'acorn'
import postcss from 'postcss'
import { analyzeBuild, resolveNpm } from '../../dist/index.js'
import { json, makeFixture } from './fixture.mjs'
import { fingerprints, lab, out } from './protocol.mjs'
import { digest } from './scoring.mjs'

const started = new Date().toISOString()
const cases = []
function trial(tag, code, css = false) {
  cases.push({ tag, code, css })
}
// Pilot cases with known outcomes from the lexical comparison.
const js = {
  plain: [
    'call();',
    'if(1){f()}',
    'let a="/* literal */";',
    "let a='//!literal';",
    'const x="abc\\"//";',
    'const a="https://foo.com";',
    'const y = 2*2;',
    'function x(){};',
    'class A{};',
    'const p=`str /* */`;',
    'const p=`a\n/*\nb`;',
    'const p=`a\\`//!inner`;',
    'const a="abc\\\n/* literal */";',
  ],
  slash: [
    'x / y;',
    'a/b;',
    'a/=2;',
    'const n = 1 / 2;',
    'a/x/z;',
    'const re=/[/*]/;',
    'const re=/[//]/;',
    'const re=/abc/*factor;',
    'const re=/a\\/b/g;',
    'const re=/["`/]/;',
    'function p(){return /x/};',
    'if(x) /[/*]/.test(s);',
    'const u=/https?:\\/\\//i;',
    'const z=1/2;const s=`foo\n/*!bar*/`;',
  ],
  nested: [
    `const a=\`a\${1}b\`;`,
    `const a=\`a\${f("/*! literal */")}b\`;`,
    `const a=\`a\${\`/*! literal */\`}b\`;`,
    `const a=\`a\${/* notice */f()}\`;`,
    `const a=\`a\${(() => { /* inner */return 2})()}\`;`,
    `const a=\`a\${x / y}\`;`,
  ],
}
const css = {
  css: [
    'a{}',
    'p{background:url(https://foo.invalid/)}',
    'p{content:"/*still text*/"}',
    'p{background:url(data:application/*,text)}',
    'p{background:url("x)/* text */")}',
    'p{content:"\\"/*hi*/"}',
    'p{content:"https://x"}',
  ],
}
for (const [kind, cases] of Object.entries(js))
  for (const start of cases)
    for (const line of ['', '\n', '\r\n', '\r', '\u2028', '\u2029'])
      for (const note of [
        '/*! Notice */',
        '/* `Q` */',
        '/*foo\nbar*/',
        '//! license\n',
        '// "label"\r\n',
        '/**/ /* two */',
        '',
      ])
        trial(kind, `${start + line + note}more()`)
for (const [kind, cases] of Object.entries(css))
  for (const start of cases)
    for (const line of ['', '\n', '\r\n'])
      for (const note of [
        '/*! Notice */',
        '/* "tokens" */',
        '/*\n * multi\n */',
        '/**/ /* two */',
        '',
      ])
        trial(kind, `${start + line + note}body{}`, true)

// Additional combinations reserved for a separate follow-up.
const further = {
  operators: [
    'const n=(x+y)/z;',
    'const n=f()/2;',
    'const n=x++/2;',
    'const n=arr[i]/2;',
    'const n=obj.in/3;',
    'const f=2n/1n;',
    'const n=π/2;',
    'const n=3.14/2+f(1/2);',
    'const n = 1_000 / 0.1;',
    'const n=1/2/3/4;',
    'const n=(x/*one*/ / y);',
    'const n=100 / (4+5);',
  ],
  regex: [
    'if (x) /[/*]/.test(s);',
    'function* it(){yield /[/*]+/u};',
    'const ok = s?.match(/[/*]/)?.[0];',
    'const f=()=>/[/]/;',
    'const rx = /[/*][//]/;',
    'const rx = /[a-z]\\/\\*/g;',
    'const set = /\\/[\\]]*/;',
    'const p=/a[//]x/; const q=/[^/]/g;',
    'function foo(x) { return /* tag */ /[/*]/.test(x) }',
  ],
  literals: [
    'tag`https://host/x`;',
    'const s="a\\\\b//c";',
    'const s="abc\\\r\n/* text */";',
    'const s=`🙂\n// name\nok`;',
    `const s=\`a\${x / y}b\${/* note */value}c\`;`,
    `const s=\`a\${\`b\${arg}c\`}d\`;`,
    `const s=\`a\${f({nested:\`b\${x}\`})}c\`;`,
    `tag\`literal\\\${/*! text */}\`;`,
    `const s=\`a\${/[/]/.test(value)}b\`;`,
    `const s=\`a\${(() => {const a={};return a})()}b\`;`,
    'const v = "https://example.test/";const m = x / y;',
  ],
}
for (const [kind, pieces] of Object.entries(further))
  for (const prefix of pieces)
    for (const joiner of ['', ' ', '\n', '\r\n'])
      for (const note of [
        '/*! header */',
        '/* @license \n library */',
        '//! required\n',
        '/*x*/ /* y */',
        '// label\u2029',
        '',
      ])
        trial(kind, `${prefix}${joiner}${note}run()`)

const moreCss = [
  'a{background:URL("https://example.test/a")}',
  'p{background:url(data:image/svg+xml;charset=utf-8,x)}',
  '@supports (display:grid){div{display:grid}}',
  'p{content:"/*name*/";--text:"//"}',
  'p{background:url("x)/* text */")}',
  'p{content:"\\\\\\"/* hi */"}',
  'p{content:"🙂//";color:var(--primary,blue)}',
]
for (const prefix of moreCss)
  for (const joiner of ['', '\n', '\r\n'])
    for (const note of ['/*! A */', '/* url(test) */', '/**/ /* two */', ''])
      trial('styles', `${prefix}${joiner}${note}b{}`, true)

const names = ['probe-payload', 'probe-comment']
async function fixture() {
  await mkdir(out, { recursive: true })
  const projectDir = await realpath(await mkdtemp(join(out, 'comment-positions-')))
  try {
    await makeFixture(projectDir, {
      name: 'probe',
      entry: '',
      packages: names.map((name) => ({ name, version: '1.0.0' })),
    })
    // The synchronous API only needs the recorded graph from this point on.
    return await resolveNpm({ projectDir, includeDev: true })
  } finally {
    await rm(projectDir, { recursive: true, force: true })
  }
}

function positions({ css, code }) {
  const comments = []
  if (css) {
    postcss
      .parse(code)
      .walkComments((c) => comments.push([c.source.start.offset, c.source.end.offset]))
  } else {
    parse(code, {
      ecmaVersion: 2025,
      sourceType: 'module',
      onComment: (_, _text, start, end) => comments.push([start, end]),
    })
  }
  // Give every non-whitespace UTF-16 position a segment. Expected module
  // identities depend only on the parser's comment ranges.
  const mappings = [[]]
  const totals = [0, 0]
  let column = 0
  for (let i = 0; i < code.length; i++) {
    const c = code[i]
    if (/[\r\n\u2028\u2029]/.test(c)) {
      if (c === '\r' && code[i + 1] === '\n') i++
      mappings.push([])
      column = 0
      continue
    }
    if (!/\s/.test(c)) {
      const source = Number(comments.some(([a, b]) => i >= a && i < b))
      mappings.at(-1).push([column, source, 0, 0])
      totals[source]++
    }
    column++
  }
  return { mappings: encode(mappings), totals }
}

const graph = await fixture()
const counts = {}
const differences = []
for (const [id, row] of cases.entries()) {
  const { tag, code, css } = row
  const {
    mappings,
    totals: [payload, comment],
  } = positions(row)
  const file = css ? 'app.css' : 'app.js'
  const map = {
    version: 3,
    file,
    sources: names.map((n) => `../node_modules/${n}/index.js`),
    names: [],
    mappings,
  }
  const analysis = analyzeBuild({
    method: 'sourcemap',
    graph,
    lockfile: 'package-lock.json',
    directory: 'dist',
    artifacts: [
      { path: file, content: code },
      { path: `${file}.map`, content: JSON.stringify(map) },
    ],
  })
  assert(!analysis.issues.some((i) => i.code === 'invalid-map'))
  const [delivered, credited] = names.map((n) =>
    analysis.components
      .find((c) => c.name === n)
      .evidence.filter((e) => e.signal === 'mapped')
      .reduce((sum, e) => sum + e.positions, 0),
  )
  counts[tag] ??= {
    cases: 0,
    payload: 0,
    comment: 0,
    missed: 0,
    credited: 0,
    errors: 0,
  }
  const stats = counts[tag]
  stats.cases++
  stats.payload += payload
  stats.comment += comment
  stats.credited += credited
  stats.missed += payload - delivered
  if (delivered !== payload || credited) {
    stats.errors++
    differences.push({ id, missed: payload - delivered, credited })
  }
}
const inputs = {}
for (const path of ['comment-positions.mjs', 'fixture.mjs', 'package-lock.json'])
  inputs[path] = digest(await readFile(join(lab, path)))
await json(join(out, 'comment-positions.json'), {
  started,
  node: process.version,
  platform: process.platform,
  arch: process.arch,
  engine: (await fingerprints()).engine,
  inputs,
  caseHash: digest(JSON.stringify(cases)),
  counts,
  differences,
})
console.log(JSON.stringify({ cases: cases.length, counts }))
if (process.argv.includes('--check')) assert.equal(differences.length, 0)
