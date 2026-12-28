import { mkdir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { CradleError } from '../core/errors.js'
import {
  ARTICLE_14,
  NOTIFY_STAGES,
  type NotifyStage,
  stageDefinition,
} from '../core/notify/article14.js'
import { countPlaceholders, renderNotification } from '../core/notify/render.js'
import { parseCommand } from './arguments.js'
import { projectFiles, protectInputs, reportDirectory, writeText } from './output.js'
import { readConfig } from './readiness.js'
import { savedFindings, selectFindings } from './saved-findings.js'

const NOTIFY_HELP = `cradle notify — draft an Article 14 report for one advisory

Usage:
  cradle notify <advisory-id> [path] --stage <stage>

Options:
  --stage <stage>       early-warning (24h), notification (72h) or final
                        (14 days after a measure is available)
  --component <purl>    Select a package version when several share an advisory
  --output <file>       Write to this file instead of stdout
  --output-dir <dir>    Where .cradle files live (default: .cradle)
  -h, --help            Show this help

Reads the advisory out of .cradle/findings.json, so run \`cradle scan\` first.
Everything cradle cannot know is left as a clearly marked placeholder.

cradle does not decide that you have to report. Article 14 concerns actively
exploited vulnerabilities; whether that is the case is your determination. And
nothing is ever submitted — this writes a file.
`

export interface NotifyDependencies {
  now?: () => Date
}

export async function runNotify(
  argv: string[],
  stdout: NodeJS.WritableStream,
  dependencies: NotifyDependencies = {},
): Promise<number> {
  const { values, positionals } = parseCommand(argv, {
    stage: { type: 'string' },
    component: { type: 'string' },
    output: { type: 'string' },
    'output-dir': { type: 'string' },
    help: { type: 'boolean', short: 'h', default: false },
  })

  if (values.help === true) {
    stdout.write(NOTIFY_HELP)
    return 0
  }

  if (positionals.length > 2)
    throw new CradleError(
      'Unexpected argument to notify',
      'Pass one advisory ID and at most one project path.',
    )
  const advisoryId = positionals[0]
  if (advisoryId === undefined || advisoryId === '') {
    throw new CradleError(
      'cradle notify needs an advisory id',
      'For example: cradle notify GHSA-xvch-5gv4-984h --stage early-warning',
    )
  }

  const stage = values.stage
  if (!isStage(stage)) {
    throw new CradleError(
      stage === undefined ? 'cradle notify needs --stage' : `Unknown --stage '${stage}'`,
      `Article 14 is three obligations, not one: ${NOTIFY_STAGES.join(', ')}. ` +
        'Which one you owe depends on how long ago you became aware.',
    )
  }

  const projectDir = resolve(positionals[1] ?? process.cwd())
  const outputDir = await reportDirectory(projectDir, values['output-dir'])
  const now = dependencies.now?.() ?? new Date()

  const document = await savedFindings(outputDir, 'notify')
  const matching = selectFindings(document, advisoryId, values.component)
  const finding = matching[0]
  if (!finding) {
    const all = [...document.findings, ...document.suppressed]
    const known = [...new Set(all.map((finding) => finding.id))]
    throw new CradleError(
      `No finding for '${advisoryId}' in this scan`,
      known.length === 0
        ? 'This scan found nothing. If the advisory is real but newer than the scan, re-run `cradle scan`.'
        : `This scan has: ${known.slice(0, 8).join(', ')}${known.length > 8 ? `, +${known.length - 8} more` : ''}.`,
    )
  }
  const products = [...new Set(matching.map((f) => f.component.purl))]
  const config = (await readConfig(outputDir)) ?? {}

  const markdown = renderNotification(stage, {
    finding,
    ...(products.length > 1 ? { matchingProducts: products } : {}),
    config,
    project: document.project,
    timestamp: now.toISOString(),
    packageManager: document.packageManager,
    ...(document.source === undefined ? {} : { source: document.source }),
  })

  const outstanding = countPlaceholders(markdown)

  if (values.output === undefined) {
    stdout.write(markdown)
    return 0
  }

  const target = resolve(projectDir, values.output)
  await protectInputs(
    {
      ...projectFiles(projectDir),
      findings: join(outputDir, 'findings.json'),
      configuration: join(outputDir, 'config.json'),
      baseline: join(outputDir, 'baseline.json'),
      VEX: join(outputDir, 'vex.json'),
    },
    [target],
  )
  await mkdir(dirname(target), { recursive: true })
  await writeText(target, markdown)

  const definition = stageDefinition(stage)
  stdout.write(
    `\n  Wrote ${values.output}\n` +
      `  ${definition.title} (${definition.clause}) — ${definition.deadline}, ${definition.clockStarts.replace(/\*\*/g, '')}\n` +
      `  ${outstanding} ${outstanding === 1 ? 'field needs' : 'fields need'} completing before this is worth sending.\n\n` +
      `  Nothing was submitted. Article 14 applies from ${ARTICLE_14.applies}, and whether it\n` +
      '  applies to this vulnerability is your determination, not cradle’s.\n\n',
  )
  return 0
}

function isStage(value: string | undefined): value is NotifyStage {
  return NOTIFY_STAGES.includes(value as NotifyStage)
}
