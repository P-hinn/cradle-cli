import { resolve } from 'node:path'
import { BUILD_CHANGES, buildFailures, compareBuilds } from '../core/build/compare.js'
import { parseBuildAnalysis } from '../core/build/document.js'
import { comparisonFailures, qualityFailures, sbomQuality } from '../core/build/quality.js'
import { compileRequirements } from '../core/build/requirements.js'
import { verifyMeasurements } from '../core/build/verify.js'
import { CradleError } from '../core/errors.js'
import { reviewHtml } from '../report/build.js'
import { comparisonTable, qualityTable, verificationTable } from '../report/build-review.js'
import type { ReviewTable } from '../report/table.js'
import { parseCommand } from './arguments.js'
import { measureArtifacts, projectPath, readBuildDocument } from './build-files.js'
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
  --require-binding   Require a matching Cradle inventory in --sbom
  --require-confirmed <purl>   Require a confirmed npm release (repeatable)
  --require-excluded <purl>    Require explicit exclusion of every copy (repeatable)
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
  --fail-on-output-loss  Fail when a retained file loses a package confirmation
${COMMON}`
const QUALITY = `cradle sbom-quality — inspect fields and coverage in CycloneDX or SPDX 2.3 JSON

Usage:
  cradle sbom-quality <sbom.json> [options]

Options:
  --analysis <file>   Compare with package versions confirmed in a build
  --require-binding   Require a matching Cradle inventory and --analysis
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
  const { values, positionals } = parseCommand(argv, {
    ...reviewOptions,
    artifact: { type: 'string', default: 'dist' },
    analysis: { type: 'string', default: '.cradle/build/analysis.json' },
    sbom: { type: 'string' },
    'require-confirmed': { type: 'string', multiple: true, default: [] },
    'require-excluded': { type: 'string', multiple: true, default: [] },
    'require-binding': { type: 'boolean', default: false },
    strict: { type: 'boolean' },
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
  if (values['require-binding'] && !values.sbom)
    throw new CradleError('--require-binding needs --sbom.', 'Supply the inventory to verify.')
  const requirements = compileRequirements({
    requireConfirmed: values['require-confirmed'],
    requireExcluded: values['require-excluded'],
  })
  const root = resolve(positionals[0] ?? '.')
  const analysis = await loadAnalysis(resolve(root, values.analysis))
  const files = await measureArtifacts(await projectPath(root, values.artifact))
  const result = verifyMeasurements(analysis, files, requirements)
  const quality =
    values.sbom !== undefined
      ? sbomQuality(await readBuildDocument(resolve(root, values.sbom)), analysis)
      : undefined
  const comparison = quality?.comparison ?? null
  const failures: string[] = []
  if (result.status !== 'match') failures.push(result.status)
  if (result.requirements?.some((r) => r.status !== 'met')) failures.push('component-requirements')
  failures.push(
    ...comparisonFailures(comparison, values.strict === true, values['require-binding']),
  )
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
  const { values, positionals } = parseCommand(argv, {
    ...reviewOptions,
    'fail-on': { type: 'string', default: 'never' },
    'fail-on-output-loss': { type: 'boolean' },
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
  const failures: string[] = [...buildFailures(result, values['fail-on'])]
  if (values['fail-on-output-loss'] && result.outputLosses) failures.push('output-loss')
  return output.finish({ ...result, failures }, () =>
    comparisonTable(result, failures, output.lang),
  )
}

export async function runSbomQuality(argv: string[], stdout: NodeJS.WritableStream) {
  const { values, positionals } = parseCommand(argv, {
    ...reviewOptions,
    analysis: { type: 'string' },
    'require-binding': { type: 'boolean', default: false },
    strict: { type: 'boolean' },
  })
  if (values.help) {
    stdout.write(QUALITY)
    return 0
  }
  const [path] = positionals
  if (!path || positionals.length !== 1)
    throw new CradleError('Expected a single SBOM.', 'Use cradle sbom-quality sbom.json.')
  const output = outputFor(values, stdout)
  const requireBinding = values['require-binding']
  if (requireBinding && !values.analysis)
    throw new CradleError(
      '--require-binding needs --analysis.',
      'Supply the trusted build snapshot.',
    )
  const result = sbomQuality(
    await readBuildDocument(path),
    values.analysis !== undefined ? await loadAnalysis(values.analysis) : undefined,
  )
  const failures = values.strict
    ? qualityFailures(result, { requireBinding })
    : requireBinding
      ? comparisonFailures(result.comparison, false, true)
      : []
  return output.finish({ ...result, failures }, () => qualityTable(result, failures, output.lang))
}
