import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { analyzeBuild, analyzeBuildWithSources } from '../core/build/analyze.js'
import { CradleError } from '../core/errors.js'
import { buildBom } from '../core/sbom/cyclonedx.js'
import { buildSpdx } from '../core/sbom/spdx.js'
import { buildTable, outputsTable } from '../report/build.js'
import { buildReport } from '../report/html.js'
import { TOOL_NAME, TOOL_VERSION } from '../version.generated.js'
import { loadBuildInput, saveBuild } from './build-files.js'
import { reviewOptions, reviewOutput } from './review.js'
import {
  isSpecVersion,
  parseFormats,
  parseSerialNumber,
  parseTimestamp,
  type ScanDependencies,
} from './scan.js'

const HELP = `cradle analyze-build — reconstruct a local build without running project code

Usage:
  cradle analyze-build [project] [options]

Options:
  --artifact <dir>       Directory of emitted files (default: dist)
  --metadata <file>      Bundler JSON, repeatable. Auto-discovered if omitted
  --bundler <name>       auto (default), vite, esbuild, rollup or webpack
  --map <file>           Additional detached source map, repeatable
  --match-sources        Check embedded source hashes against duplicate local npm installs
  --complete-metadata    Assert one export covers all outputs. Enables explicit exclusions
  --workspace <name>     Limit candidates to one workspace and its dependencies
  --production           Exclude development-only candidates (default: include all)
  --sbom-format <type>   cyclonedx (default), spdx or both
  --spec-version <v>     CycloneDX 1.6 (default) or 1.7
  --output-dir <dir>     Default: .cradle/build
  --timestamp <iso>      Override the report and SBOM timestamp
  --serial-number <urn>  Fixed UUID URN for the resolved SBOM
  --format <style>       text (default), json, markdown or html
  --lang <en|de>         Report language
  -h, --help             Show this help

Paths are relative to the project. Writes analysis.json, report.html, the
resolved SBOM and a separate confirmed-only artifact SBOM. No network access.
`
export async function runAnalyzeBuild(
  argv: string[],
  stdout: NodeJS.WritableStream,
  dependencies: ScanDependencies = {},
) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      ...reviewOptions,
      artifact: { type: 'string', default: 'dist' },
      metadata: { type: 'string', multiple: true },
      map: { type: 'string', multiple: true },
      bundler: { type: 'string', default: 'auto' },
      workspace: { type: 'string' },
      production: { type: 'boolean' },
      'match-sources': { type: 'boolean' },
      'complete-metadata': { type: 'boolean' },
      'output-dir': { type: 'string', default: '.cradle/build' },
      'sbom-format': { type: 'string', default: 'cyclonedx' },
      'spec-version': { type: 'string', default: '1.6' },
      timestamp: { type: 'string' },
      'serial-number': { type: 'string' },
    },
  })
  if (values.help) {
    stdout.write(HELP)
    return 0
  }
  if (positionals.length > 1)
    throw new CradleError(
      'Expected a single project directory.',
      'Use cradle analyze-build [project] [options].',
    )
  const html = values.format === 'html'
  const out = reviewOutput(values, true)
  const projectDir = resolve(positionals[0] ?? '.')
  const formats = parseFormats(values['sbom-format'], 'sbom-format', ['cyclonedx', 'spdx'])
  const specVersion = values['spec-version']
  if (!isSpecVersion(specVersion))
    throw new CradleError('Invalid CycloneDX version.', 'Use 1.6 or 1.7.')
  const timestamp =
    parseTimestamp(values.timestamp) ?? (dependencies.now?.() ?? new Date()).toISOString()
  const serialNumber =
    parseSerialNumber(values['serial-number']) ??
    dependencies.serialNumber?.() ??
    `urn:uuid:${randomUUID()}`
  const input = await loadBuildInput(projectDir, {
    ...values,
    complete: values['complete-metadata'],
  })
  const { graph } = input
  const analysis = values['match-sources']
    ? await analyzeBuildWithSources(input)
    : analyzeBuild(input)
  const report = buildReport({
    graph,
    toolName: TOOL_NAME,
    toolVersion: TOOL_VERSION,
    timestamp,
    serialNumber,
    specVersion,
    sbomFormat: values['sbom-format'] as 'cyclonedx' | 'spdx' | 'both',
    lang: out.lang,
    offline: true,
    findings: [],
    build: analysis,
  })
  const json = (data: unknown) => `${JSON.stringify(data, null, 2)}\n`
  const files = new Map([
    ['analysis.json', json(analysis)],
    ['report.html', report],
  ])
  for (const confirmedOnly of [false, true]) {
    const base = confirmedOnly ? 'artifact' : 'sbom'
    // Distinct document identities, including under a reproducible serial override.
    const serial = confirmedOnly ? siblingSerial(serialNumber) : serialNumber
    const options = {
      specVersion,
      timestamp,
      serialNumber: serial,
      build: { analysis, confirmedOnly },
    }
    if (formats.has('cyclonedx')) files.set(`${base}.cdx.json`, json(buildBom(graph, options)))
    if (formats.has('spdx')) files.set(`${base}.spdx.json`, json(buildSpdx(graph, options)))
  }
  await saveBuild(projectDir, input, values['output-dir'], files)
  stdout.write(html ? report : out.render(analysis, () => buildTable(analysis, out.lang)))
  if (!html && values.format !== 'json')
    stdout.write(`\n${out.render(analysis, () => outputsTable(analysis, out.lang))}`)
  return 0
}

function siblingSerial(serial: string) {
  const digit = Number.parseInt(serial.slice(-1), 16)
  return serial.slice(0, -1) + (digit ^ 1).toString(16)
}
