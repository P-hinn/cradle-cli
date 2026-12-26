import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { CradleError } from '../core/errors.js'
import { CHANGE_KINDS, diffFailures, diffSboms } from '../core/sbom/diff.js'
import { diffTable } from '../report/diff.js'
import { readGraphFromSbom } from './pipeline.js'
import { reviewOptions, reviewOutput } from './review.js'

const HELP = `cradle diff — compare npm dependencies in two CycloneDX or SPDX 2.3 JSON files offline

Usage:
  cradle diff <before> [after] [options]

Options:
  --format <style>  text (default), markdown or json
  --lang <en|de>    Language of text and Markdown
  --fail-on <list>  never (default), any, or comma-separated changes
                    ${CHANGE_KINDS.join(', ')}
  -h, --help        Show this help

The second file defaults to .cradle/sbom.cdx.json. Exit 1 means a selected
change was found. Exit 2 means the comparison could not run.
`

export async function runDiff(argv: string[], stdout: NodeJS.WritableStream): Promise<number> {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      ...reviewOptions,
      'fail-on': { type: 'string', default: 'never' },
    },
  })
  if (values.help) {
    stdout.write(HELP)
    return 0
  }
  const [before, after = '.cradle/sbom.cdx.json'] = positionals
  if (!before || !after || positionals.length > 2)
    throw new CradleError(
      'Expected one or two SBOM paths.',
      'Use cradle diff before.json after.json.',
    )
  const output = reviewOutput(values)
  const diff = diffSboms(
    await readGraphFromSbom(resolve(before), process.cwd()),
    await readGraphFromSbom(resolve(after), process.cwd()),
  )
  const failures = diffFailures(diff, values['fail-on'])
  stdout.write(output.render({ ...diff, failures }, () => diffTable(diff, failures, output.lang)))
  return failures.length ? 1 : 0
}
