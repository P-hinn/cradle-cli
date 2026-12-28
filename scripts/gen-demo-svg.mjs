/**
 * Renders assets/demo.svg from a recorded cradle session.
 *
 * A static SVG rather than a GIF or an asciinema embed: it is a single file in
 * the repository, it costs no third-party request, it stays sharp at any size,
 * and the text in it is real — captured from an actual run against
 * examples/express-service, not typed out to look good.
 *
 * Spaces become non-breaking ones, because SVG collapses runs of whitespace and
 * xml:space="preserve" is not honoured consistently. In a monospace font the two
 * are the same width, and the column alignment is most of what makes the output
 * legible.
 *
 *   node scripts/gen-demo-svg.mjs
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

/** A dark card reads the same under GitHub's light and dark themes. */
const THEME = {
  background: '#12161b',
  chrome: '#1b2129',
  border: '#2b333d',
  text: '#c9d3de',
  dim: '#7d8b99',
  prompt: '#5aa9e6',
  command: '#e6edf3',
  critical: '#f47c7c',
  high: '#f0a868',
  medium: '#e2c275',
  ok: '#8fce9b',
  accent: '#9ecbff',
}

const FONT =
  'ui-monospace, SFMono-Regular, &#34;SF Mono&#34;, Menlo, Consolas, &#34;Liberation Mono&#34;, monospace'

const LINE_HEIGHT = 19
const CHAR_WIDTH = 8.02
const PADDING_X = 20
const CHROME_HEIGHT = 34

/**
 * An excerpt captured on 2026-12-26. Advisory counts can change. `style` picks a colour; `null` is the
 * ordinary body text.
 */
const SESSION = [
  { text: '$ npx cradle-cli scan --plan --history --sbom-format both', style: 'command' },
  { text: '  Upgrade plan  2 affected package versions (plan.json)', style: 'accent' },
  { text: '  History      1 recent scan in report.html', style: 'dim' },
  { text: '', style: null },
  { text: `cradle ${version} · acme-express-service 2.1.0 · npm · production only`, style: 'dim' },
  { text: '', style: null },
  { text: '  Components   4 (3 direct, 1 transitive)', style: null },
  { text: '  Licences     4 known, 0 unknown', style: null },
  { text: '  Findings     7 (1 critical, 3 high, 3 medium)', style: 'high' },
  { text: '  CRA checks   4 met, 2 partial', style: null },
  { text: '  Report       .cradle/report.html', style: 'accent' },
  { text: '  Output       .cradle/ · CycloneDX 1.6 + SPDX 2.3', style: null },
  { text: '', style: null },
  { text: 'Upgrade plan · acme-express-service@2.1.0', style: 'accent' },
  { text: '2 affected package versions · 2 suggested commands', style: null },
  { text: '', style: null },
  { text: '1. minimist@1.2.0 → 1.2.6 (patch) · critical', style: 'critical' },
  { text: '   npm install --save-exact minimist@1.2.6', style: 'command' },
  { text: '   GHSA-vh95-rmgr-6w4m, GHSA-xvch-5gv4-984h', style: 'dim' },
  { text: '', style: null },
  { text: '2. lodash@4.17.15 → 4.18.1 (minor) · high', style: 'high' },
  { text: '   npm install --save-exact lodash@4.18.1', style: 'command' },
  { text: '   OSV findings · 4.18.0 (1) → 4.18.1 (0)', style: 'ok' },
  { text: '   GHSA-29mw-wpgm-hmr9, GHSA-35jh-r3h4-6jhm, GHSA-p6mc-m468-83gw', style: 'dim' },
  { text: '   GHSA-r5fr-rjxr-66jc, GHSA-xxjr-mmjv-4gpg', style: 'dim' },
  { text: '', style: null },
  { text: '$ npx cradle-cli diff .cradle/sbom.spdx.json --fail-on any', style: 'command' },
  {
    text: 'SBOM comparison · acme-express-service@2.1.0 → acme-express-service@2.1.0',
    style: 'accent',
  },
  { text: '0 added · 0 removed · 0 changed · 4 unchanged', style: 'ok' },
]

const width = Math.round(
  PADDING_X * 2 + CHAR_WIDTH * Math.max(...SESSION.map((line) => line.text.length)),
)
const height = CHROME_HEIGHT + 14 + SESSION.length * LINE_HEIGHT + 14

function escapeXml(value) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/ /g, '&#160;')
}

const rows = SESSION.map((line, index) => {
  const y = CHROME_HEIGHT + 14 + (index + 1) * LINE_HEIGHT - 5
  if (line.text === '') return ''

  if (line.style === 'command') {
    const command = line.text.slice(2)
    return (
      `  <text x="${PADDING_X}" y="${y}" fill="${THEME.prompt}">$</text>` +
      `<text x="${PADDING_X + CHAR_WIDTH * 2}" y="${y}" fill="${THEME.command}">${escapeXml(command)}</text>`
    )
  }
  const fill = line.style === null ? THEME.text : THEME[line.style]
  return `  <text x="${PADDING_X}" y="${y}" fill="${fill}">${escapeXml(line.text)}</text>`
}).filter(Boolean)

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="Recorded scan with two checked upgrade suggestions and matching SPDX and CycloneDX inventories.">
  <rect width="${width}" height="${height}" rx="8" fill="${THEME.background}" stroke="${THEME.border}"/>
  <path d="M0 8 a8 8 0 0 1 8 -8 h${width - 16} a8 8 0 0 1 8 8 v${CHROME_HEIGHT - 8} h-${width} z" fill="${THEME.chrome}"/>
  <line x1="0" y1="${CHROME_HEIGHT}" x2="${width}" y2="${CHROME_HEIGHT}" stroke="${THEME.border}"/>
  <circle cx="20" cy="17" r="5" fill="#e06c62"/>
  <circle cx="38" cy="17" r="5" fill="#e0b562"/>
  <circle cx="56" cy="17" r="5" fill="#7fc08a"/>
  <text x="${width / 2}" y="21" text-anchor="middle" font-family="${FONT}" font-size="11" fill="${THEME.dim}">acme-express-service</text>
  <g font-family="${FONT}" font-size="13">
${rows.join('\n')}
  </g>
</svg>
`

export { svg as demoSvg }

// Node resolves links in the module URL. The entry argument can still
// contain a logical path such as /var instead of /private/var on macOS.
if (
  process.argv[1] &&
  existsSync(process.argv[1]) &&
  pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url
) {
  mkdirSync(new URL('../assets/', import.meta.url), { recursive: true })
  writeFileSync(new URL('../assets/demo.svg', import.meta.url), svg)
  console.log(`wrote assets/demo.svg (${width}x${height})`)
}
