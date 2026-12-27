import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { BUILD_CHANGES, buildFailures, compareBuilds } from '../core/build/compare.js'
import { parseBuildAnalysis } from '../core/build/document.js'
import { qualityFailures, sbomQuality } from '../core/build/quality.js'
import { verifyArtifact } from '../core/build/verify.js'
import { CradleError } from '../core/errors.js'
import { reviewHtml } from '../report/build.js'
import { comparisonTable, qualityTable, verificationTable } from '../report/build-review.js'
import type { ReviewTable } from '../report/table.js'
import { projectPath, readArtifacts, readBuildDocument } from './build-files.js'
import { reviewOptions, reviewOutput } from './review.js'

const COMMON = `  --format <style>    text (default), json, markdown or html
  --lang <en|de>      Report language
  -h, --help          Show this help

Output goes to stdout. Exit 0 for success, 1 for a failed rule, 2 for a tool error.
`
const VERIFY = `cradle verify-artifact — compare every emitted file to a trusted local snapshot

Usage:
  cradle verify-artifact [project] [options]

Options:
  --artifact <dir>    Directory of emitted files (default: dist)
  --analysis <file>   Saved analysis (default: .cradle/build/analysis.json)
  --sbom <file>       Check the supplied SBOM against the snapshot
  --strict            Also fail on unresolved evidence, unverified claims or notes
${COMMON}
Paths are relative to the project. Changed, missing, added or unverifiable
files fail by default. Keep the original snapshot in a trusted location.
`
const COMPARE = `cradle compare-builds — compare two saved build analyses offline

Usage:
  cradle compare-builds <before.json> <after.json> [options]

Options:
  --fail-on <list>    never (default), any or a comma-separated selection
                      ${BUILD_CHANGES.join(', ')}
${COMMON}`
const QUALITY = `cradle sbom-quality — inspect fields and coverage in CycloneDX or SPDX 2.3 JSON

Usage:
  cradle sbom-quality <sbom.json> [options]

Options:
  --analysis <file>   Compare with package versions confirmed in a build
  --strict            Require identities, licenses, checksums, paths from the
                      root, provenance and (if compared) a complete match
${COMMON}`

function outputFor(values: { format: string; lang: string }, stdout: NodeJS.WritableStream) {
  const html = values.format === 'html'
  const out = reviewOutput(values, true)
  return {
    lang: out.lang,
    finish: <T extends { failures: readonly string[] }>(data: T, table: () => ReviewTable) => {
      stdout.write(html ? reviewHtml(table(), data, out.lang) : out.render(data, table))
      return data.failures.length ? 1 : 0
    },
  }
}
export async function loadAnalysis(path: string) {
  return parseBuildAnalysis(await readBuildDocument(path), path)
}

export async function runVerifyArtifact(argv: string[], stdout: NodeJS.WritableStream) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      ...reviewOptions,
      artifact: { type: 'string', default: 'dist' },
      analysis: { type: 'string', default: '.cradle/build/analysis.json' },
      sbom: { type: 'string' },
      strict: { type: 'boolean' },
    },
  })
  if (values.help) {
    stdout.write(VERIFY)
    return 0
  }
  if (positionals.length > 1)
    throw new CradleError(
      'Expected a single project directory.',
      'Use cradle verify-artifact [project].',
    )
  const output = outputFor(values, stdout)
  const root = resolve(positionals[0] ?? '.')
  const analysis = await loadAnalysis(resolve(root, values.analysis))
  const files = await readArtifacts(await projectPath(root, values.artifact))
  const result = verifyArtifact(analysis, files)
  const quality =
    values.sbom !== undefined
      ? sbomQuality(await readBuildDocument(resolve(root, values.sbom)), analysis)
      : undefined
  const comparison = quality?.comparison ?? null
  const failures: string[] = []
  if (result.status !== 'match') failures.push(result.status)
  if (comparison) {
    if (comparison.binding === 'invalid' || comparison.binding === 'different')
      failures.push('build-binding')
    if (!comparison.projectMatches) failures.push('project-mismatch')
    if (comparison.missing.length) failures.push('missing-confirmed')
    if (comparison.excluded.length) failures.push('excluded')
    if (values.strict && comparison.unverified.length) failures.push('unverified')
  }
  if (values.strict) {
    if (analysis.summary.conflicts) failures.push('conflicts')
    if (analysis.summary.unresolved) failures.push('unresolved')
    if (analysis.issues.length || quality?.notes.length) failures.push('issues')
  }
  return output.finish({ ...result, comparison, failures }, () =>
    verificationTable(result, comparison, failures, output.lang),
  )
}
export async function runCompareBuilds(argv: string[], stdout: NodeJS.WritableStream) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      ...reviewOptions,
      'fail-on': { type: 'string', default: 'never' },
    },
  })
  if (values.help) {
    stdout.write(COMPARE)
    return 0
  }
  const [before, after] = positionals
  if (!before || !after || positionals.length !== 2)
    throw new CradleError(
      'Expected two analysis files.',
      'Use cradle compare-builds before.json after.json.',
    )
  const output = outputFor(values, stdout)
  const result = compareBuilds(await loadAnalysis(before), await loadAnalysis(after))
  const failures = buildFailures(result, values['fail-on'])
  return output.finish({ ...result, failures }, () =>
    comparisonTable(result, failures, output.lang),
  )
}

export async function runSbomQuality(argv: string[], stdout: NodeJS.WritableStream) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      ...reviewOptions,
      analysis: { type: 'string' },
      strict: { type: 'boolean' },
    },
  })
  if (values.help) {
    stdout.write(QUALITY)
    return 0
  }
  const [path] = positionals
  if (!path || positionals.length !== 1)
    throw new CradleError('Expected a single SBOM.', 'Use cradle sbom-quality sbom.json.')
  const output = outputFor(values, stdout)
  const result = sbomQuality(
    await readBuildDocument(path),
    values.analysis !== undefined ? await loadAnalysis(values.analysis) : undefined,
  )
  const failures = values.strict ? qualityFailures(result) : []
  return output.finish({ ...result, failures }, () => qualityTable(result, failures, output.lang))
}
