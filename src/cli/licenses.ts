import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { CradleError } from '../core/errors.js'
import { sliceWorkspace } from '../core/resolve/workspace.js'
import { evaluateLicenses, parseLicensePolicy } from '../core/sbom/policy.js'
import { licenseTable } from '../report/licenses.js'
import { loadGraph } from './pipeline.js'
import { reviewOptions, reviewOutput } from './review.js'

const HELP = `cradle licenses — inspect dependency licenses offline

Usage:
  cradle licenses [path] [options]

Options:
  --policy <file>     Enforce a JSON policy, e.g. {"allow":["MIT","ISC"],"unknown":"fail"}
  --from-sbom <file>  Read CycloneDX or SPDX 2.3 JSON instead of a lockfile
  --workspace <name>  Only this workspace's dependencies
  --include-dev       Include development dependencies from the lockfile
  --issues-only       Hide allowed rows in text and Markdown
  --format <style>    text (default), markdown or json
  --lang <en|de>      Language of text and Markdown
  -h, --help          Show this help

Exit 1 for policy violations, 2 for input errors. Without a policy this
command only inventories dependencies. No network calls or project writes.
`

export async function readLicensePolicy(path: string | undefined) {
  if (path === undefined) return undefined
  let raw: string
  try {
    raw = await readFile(resolve(path), 'utf8')
  } catch (cause) {
    throw new CradleError(
      `Could not read license policy ${path}`,
      'Check the path to your JSON policy.',
      { cause },
    )
  }
  return parseLicensePolicy(raw, path)
}

export async function runLicenses(argv: string[], stdout: NodeJS.WritableStream): Promise<number> {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      ...reviewOptions,
      'include-dev': { type: 'boolean', default: false },
      'issues-only': { type: 'boolean', default: false },
      'from-sbom': { type: 'string' },
      workspace: { type: 'string' },
      policy: { type: 'string' },
    },
  })
  if (values.help) {
    stdout.write(HELP)
    return 0
  }
  if (positionals.length > 1)
    throw new CradleError('Expected a single project directory.', 'Use cradle licenses [path].')
  const output = reviewOutput(values)
  const policy = await readLicensePolicy(values.policy)
  const graph = await loadGraph({
    projectDir: resolve(positionals[0] ?? process.cwd()),
    includeDev: values['include-dev'],
    ...(values['from-sbom'] === undefined ? {} : { fromSbom: resolve(values['from-sbom']) }),
  })
  const report = evaluateLicenses(
    values.workspace === undefined ? graph : sliceWorkspace(graph, values.workspace),
    policy,
  )
  stdout.write(
    output.render(report, () => licenseTable(report, output.lang, values['issues-only'])),
  )
  return report.counts.blocked ? 1 : 0
}
