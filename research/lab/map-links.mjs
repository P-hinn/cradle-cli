// Compare the selected map with parsed comment ranges. Neither the application
// nor the example strings it contains are executed.
import assert from 'node:assert/strict'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parse } from 'acorn'
import postcss from 'postcss'
import { analyzeBuild, buildGraph } from '../../dist/index.js'
import { json } from './fixture.mjs'
import { fingerprints, lab, out, repo } from './protocol.mjs'
import { digest } from './scoring.mjs'

const started = new Date().toISOString()
const names = ['left', 'right']
const graph = buildGraph({
  projectDir: repo,
  packageManager: 'npm',
  includeDev: false,
  manifest: { name: 'probe', version: '1.0.0' },
  packages: new Map(
    names.map((name) => [
      name,
      {
        name,
        key: name,
        location: `node_modules/${name}`,
        version: '1.0.0',
        dependencies: new Map(),
      },
    ]),
  ),
  rootProd: new Map(names.map((name) => [name, name])),
  rootDev: new Map(),
})

const directive = (name, block) =>
  block ? `/*# sourceMappingURL=${name}.map */` : `//# sourceMappingURL=${name}.map`
const cases = []
const js = ['a();', 'a("https://x/");', 'a(/[/]/);', 'a/b;', 'a(/* note */1);', 'a(`//`);']
const css = ['a{}', 'a{content:"/*"}', 'a{background:url(//x)}', 'a{color:red}/*! license */']
for (const [language, prefixes] of [
  ['js', js],
  ['css', css],
]) {
  const script = language === 'js'
  for (const prefix of prefixes)
    for (const eol of script ? ['\n', '\r\n', '\r', '\u2028', '\u2029'] : ['\n', '\r\n'])
      for (const gap of ['', eol])
        for (const initial of script
          ? ['', directive('left', false), directive('left', true)]
          : ['', directive('left', true)]) {
          const head = prefix + gap + (initial ? initial + eol : '')
          const block = directive('right', true)
          const line = directive('right', false)
          const endings = [
            block,
            '/* license */',
            `/*! example ${block}`,
            `/* note${eol} * ${block}`,
            `${block} /* license */`,
            `${block + eol}/* license /* topic */`,
            `${block + eol}b{}`,
            `/*# sourceMappingURL=right.map */ /* comment: ${block}`,
          ]
          if (script)
            endings.push(
              line,
              `// example: ${line}`,
              `// ${block}`,
              '///# sourceMappingURL=right.map',
              `${line} /* license */`,
              `${line + eol}// sourceURL=x`,
              `${line + eol}// other */`,
              `b();// docs ${line}`,
              `b(${JSON.stringify(block)});`,
              `b();${line}`,
              `const s=\`${eol}${line}${eol}// \``,
              `const s=\`${eol}${block}${eol}// \``,
              `${line + eol}/* example ${directive('left', true)}`,
              `${line + eol}// ${directive('left', true)}`,
            )
          for (const tail of endings)
            cases.push({ language, code: head + (script ? tail.replace('b{}', 'b();') : tail) })
        }
}

function expected({ language, code }) {
  const ranges = []
  if (language === 'js') {
    parse(code, {
      ecmaVersion: 2025,
      sourceType: 'module',
      onComment: (_, _text, start, end) => ranges.push([start, end]),
    })
  } else {
    postcss
      .parse(code)
      .walkComments((c) => ranges.push([c.source.start.offset, c.source.end.offset]))
  }
  let rest = code.length
  for (const [start, end] of ranges.reverse()) {
    if (code.slice(end, rest).trim()) break
    const comment = code.slice(start, end)
    for (const name of names) {
      if (comment === directive(name, true) || comment === directive(name, false)) return name
    }
    rest = start
  }
  return null
}

const counts = {}
const differences = []
const rows = []
for (const [id, input] of cases.entries()) {
  const { language, code } = input
  const path = `app.${language}`
  const want = expected(input)
  const analysis = analyzeBuild({
    graph,
    lockfile: 'package-lock.json',
    method: 'sourcemap',
    directory: 'dist',
    artifacts: [
      { path, content: code },
      ...names.map((name) => ({
        path: `${name}.map`,
        content: JSON.stringify({
          version: 3,
          file: path,
          sources: [`../node_modules/${name}/lib.js`],
          mappings: 'AAAA',
        }),
      })),
    ],
  })
  const hits = analysis.components.filter((c) => c.delivery === 'confirmed')
  assert.ok(hits.length <= 1)
  const got = hits[0]?.name ?? null
  counts[language] ??= {
    cases: 0,
    expected: 0,
    correct: 0,
    extra: 0,
    missing: 0,
    wrong: 0,
  }
  const stats = counts[language]
  stats.cases++
  if (want) stats.expected++
  if (want === got) stats.correct++
  else {
    differences.push({ id, want, got })
    stats[want === null ? 'extra' : got === null ? 'missing' : 'wrong']++
  }
  rows.push([want, got])
}
const inputs = {}
for (const file of ['map-links.mjs', 'package-lock.json'])
  inputs[file] = digest(await readFile(join(lab, file)))
await mkdir(out, { recursive: true })
await json(join(out, 'map-links.json'), {
  started,
  node: process.version,
  platform: process.platform,
  arch: process.arch,
  engine: (await fingerprints()).engine,
  inputs,
  caseHash: digest(JSON.stringify(cases)),
  expectedHash: digest(JSON.stringify(rows.map(([want]) => want))),
  resultHash: digest(JSON.stringify(rows)),
  counts,
  examples: differences.slice(0, 12),
})
console.log(JSON.stringify({ cases: cases.length, counts }))
if (process.argv.includes('--check')) assert.equal(differences.length, 0)
