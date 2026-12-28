import { resolve } from 'node:path'
import { CradleError } from '../core/errors.js'
import { readManifest } from '../core/resolve/manifest.js'
import type { VulnCache } from '../core/vulns/cache.js'
import { planUpgrades } from '../core/vulns/plan.js'
import { planTable } from '../report/plan.js'
import type { DependencyGraph, Finding } from '../types/index.js'
import { TOOL_NAME, TOOL_VERSION } from '../version.generated.js'
import { parseCommand } from './arguments.js'
import { reportDirectory } from './output.js'
import { type PipelineOptions, runPipeline } from './pipeline.js'
import { reviewOptions, reviewOutput } from './review.js'

const HELP = `cradle plan — group active findings and check proposed upgrades against OSV

Usage:
  cradle plan [path] [options]

Options:
  --include-dev        Include development dependencies
  --workspace <name>   Plan for one workspace
  --from-sbom <file>   Review a supplier's CycloneDX or SPDX 2.3 JSON
  --output-dir <dir>   Location of VEX statements (default: .cradle)
  --no-cache           Do not use the advisory cache
  --no-priority        Skip EPSS and CISA KEV enrichment
  --format <style>     text (default), markdown or json
  --lang <en|de>       Language of text and Markdown
  -h, --help           Show this help

Runs a fresh lookup. Commands are suggestions only and pin exact versions.
Review compatibility before running one in the package directory.
`

interface PlanDependencies {
  fetch?: PipelineOptions['fetch']
  cache?: PipelineOptions['cache']
  now?: () => Date
}

export async function makePlan(
  graph: DependencyGraph,
  findings: Finding[],
  options: {
    dependencies: PlanDependencies
    cache: VulnCache
    priorityUnavailable: string[]
  },
) {
  const { dependencies, cache, priorityUnavailable } = options
  return planUpgrades(graph, findings, {
    fetch: dependencies.fetch ?? globalThis.fetch,
    cache,
    userAgent: `${TOOL_NAME}/${TOOL_VERSION}`,
    priorityUnavailable,
    ...(graph.source ? {} : { manifest: await readManifest(graph.projectDir) }),
  })
}

export async function runPlan(
  argv: string[],
  stdout: NodeJS.WritableStream,
  dependencies: PlanDependencies,
): Promise<number> {
  const { values, positionals } = parseCommand(argv, {
    ...reviewOptions,
    'include-dev': { type: 'boolean', default: false },
    'no-priority': { type: 'boolean', default: false },
    'no-cache': { type: 'boolean', default: false },
    'output-dir': { type: 'string' },
    workspace: { type: 'string' },
    'from-sbom': { type: 'string' },
  })
  if (values.help) {
    stdout.write(HELP)
    return 0
  }
  if (positionals.length > 1 || values.workspace === 'all')
    throw new CradleError(
      'Expected a single project or workspace.',
      'Use cradle plan [path] [--workspace <name>].',
    )
  const output = reviewOutput(values)
  const projectDir = resolve(positionals[0] ?? process.cwd())
  const outputDir = await reportDirectory(projectDir, values['output-dir'])
  const now = dependencies.now?.() ?? new Date()
  const useCache = !values['no-cache']
  const repo = await runPipeline({
    projectDir,
    outputDir,
    workspace: values.workspace,
    outputOverride: values['output-dir'],
    now,
    useCache,
    includeDev: values['include-dev'],
    offline: false,
    noPriority: values['no-priority'],
    ...(values['from-sbom'] === undefined ? {} : { fromSbom: resolve(values['from-sbom']) }),
    ...(dependencies.fetch ? { fetch: dependencies.fetch } : {}),
    ...(dependencies.cache ? { cache: dependencies.cache } : {}),
  })
  const target = repo.targets[0]
  const report = await makePlan(target.graph, target.findings, {
    dependencies,
    cache: repo.cache,
    priorityUnavailable: repo.priorityUnavailable,
  })
  stdout.write(output.render(report, () => planTable(report, output.lang)))
  return 0
}
