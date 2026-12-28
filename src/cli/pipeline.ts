import { join } from 'node:path'
import { CradleError } from '../core/errors.js'
import { type Detection, detectPackageManager } from '../core/resolve/detect.js'
import type { ResolutionFiles } from '../core/resolve/manifest.js'
import { resolveNpmTree } from '../core/resolve/npm.js'
import { resolvePnpmTree } from '../core/resolve/pnpm.js'
import { reportingGraph } from '../core/resolve/product.js'
import { resolveYarnTree } from '../core/resolve/yarn.js'
import { readSbom } from '../core/sbom/read.js'
import { readTextFile } from '../core/utf8.js'
import { applyVex } from '../core/vex/apply.js'
import { NULL_CACHE, type VulnCache } from '../core/vulns/cache.js'
import { resolveFindings } from '../core/vulns/findings.js'
import { type OsvQuery, queryOsv } from '../core/vulns/osv.js'
import type { OsvVulnerability } from '../core/vulns/osv-types.js'
import {
  type ExploitSignals,
  fetchExploitSignals,
  withExploitSignals,
} from '../core/vulns/priority.js'
import type { DependencyGraph, Finding, ScanOptions, VexStatement } from '../types/index.js'
import { TOOL_NAME, TOOL_VERSION } from '../version.generated.js'
import { projectCache } from './cache.js'
import { type ReportScope, reportScopes } from './workspace-target.js'

/**
 * Everything `scan` and `check` do before they diverge.
 *
 * They have to agree on what a finding is, or a green gate would mean something
 * different from a clean report. Sharing the pipeline is what guarantees that.
 */
export interface PipelineOptions extends Omit<ScanOptions, 'specVersion'> {
  workspace: string | undefined
  outputOverride: string | undefined
  useCache: boolean
  now: Date
  /**
   * Read the dependency graph from this CycloneDX or SPDX file instead of resolving a
   * lockfile. For a shipped product whose tree is frozen, or a supplier's SBOM.
   */
  fromSbom?: string
  /**
   * Skip the EPSS and CISA KEV lookup. Off by default; `--offline` implies it,
   * and so does `--no-priority` for a run that wants the advisories without two
   * more network destinations.
   */
  noPriority?: boolean
  fetch?: typeof globalThis.fetch
  cache?: VulnCache
}

interface GraphSource {
  graph: DependencyGraph
  /** Resolved once, before workspace slicing or any network requests. */
  sourcePath: string
}

interface ReportTarget extends ReportScope {
  findings: Finding[]
  suppressed: Finding[]
  unmatchedStatements: VexStatement[]
}

export interface PipelineResult extends GraphSource {
  /** The selected graph, or one graph per member with --workspace all. */
  targets: [ReportTarget, ...ReportTarget[]]
  /** Shared by readiness and upgrade checks, including --no-cache runs. */
  cache: VulnCache
  cacheHits: number
  priorityUnavailable: string[]
}

type GraphOptions = Pick<PipelineOptions, 'projectDir' | 'includeDev' | 'fromSbom'>

export async function loadGraph(options: GraphOptions): Promise<GraphSource> {
  if (options.fromSbom !== undefined)
    return {
      graph: reportingGraph(await readGraphFromSbom(options.fromSbom, options.projectDir)),
      sourcePath: options.fromSbom,
    }
  const detection = await detectPackageManager(options.projectDir)
  return {
    graph: reportingGraph(await resolveTree(detection, options)),
    sourcePath: join(options.projectDir, detection.lockfile),
  }
}

export async function runPipeline(options: PipelineOptions): Promise<PipelineResult> {
  const { graph, sourcePath } = await loadGraph(options)
  const scopes = await reportScopes(graph, options)
  if (!scopes.length) {
    throw new CradleError(
      `${graph.root.name} has no workspace packages`,
      'Run cradle without --workspace to scan the whole project.',
    )
  }
  const cache =
    !options.offline && options.useCache
      ? (options.cache ?? (await projectCache(options.projectDir)))
      : NULL_CACHE
  let cacheHits = 0
  let osvByPackage = new Map<string, OsvVulnerability[]>()
  const client = {
    fetch: options.fetch ?? globalThis.fetch,
    cache,
    userAgent: `${TOOL_NAME}/${TOOL_VERSION}`,
  }
  if (!options.offline) {
    // queryOsv deduplicates all selected releases before batching. Only
    // names and versions are serialized, never paths or workspace roots.
    const queries: OsvQuery[] = []
    for (const scope of scopes) {
      for (const { name, version } of scope.graph.components) {
        if (version) queries.push({ name, version })
      }
    }
    const result = await queryOsv(queries, client)
    cacheHits = result.cacheHits
    osvByPackage = result.byPackage
  }

  // Compute routes and dependents inside each member's graph. Enrich
  // once, before VEX, so suppressed findings retain the same signals.
  const selected = scopes.map((scope) => ({
    scope,
    findings: options.offline ? [] : resolveFindings(scope.graph, osvByPackage),
  }))
  let signals = new Map<string, ExploitSignals>()
  let priorityUnavailable: string[] = []
  if (!options.offline && !options.noPriority) {
    const priority = await fetchExploitSignals(
      selected.flatMap((s) => s.findings),
      {
        ...client,
        today: options.now.toISOString().slice(0, 10),
      },
    )
    priorityUnavailable = priority.unavailable
    signals = priority.byCve
  }

  const targets = selected.map(({ scope, findings }) => {
    const enriched = signals.size ? findings.map((f) => withExploitSignals(f, signals)) : findings
    const applied = applyVex(enriched, scope.vex, options.now)
    return {
      ...scope,
      findings: applied.active,
      suppressed: applied.suppressed,
      unmatchedStatements: applied.unmatched,
    }
  })
  // Each selected scope produces exactly one target. The empty case
  // was rejected before opening the cache or making a request.
  return {
    graph,
    sourcePath,
    targets: targets as PipelineResult['targets'],
    cacheHits,
    cache,
    priorityUnavailable,
  }
}

export async function readGraphFromSbom(
  path: string,
  projectDir: string,
): Promise<DependencyGraph> {
  let raw: string
  try {
    raw = await readTextFile(path)
  } catch (cause) {
    if (cause instanceof CradleError) throw cause
    throw new CradleError(`Could not read ${path}`, 'Check the path to the SBOM.', { cause })
  }
  return readSbom(raw, { projectDir, path })
}

export async function resolveTree(
  { manager, lockfile }: Detection,
  options: GraphOptions,
  files?: ResolutionFiles,
): Promise<DependencyGraph> {
  const shared = { projectDir: options.projectDir, includeDev: options.includeDev }
  switch (manager) {
    case 'npm':
      return resolveNpmTree(shared, files)
    case 'pnpm':
      return resolvePnpmTree(shared, files)
    case 'yarn-classic':
    case 'yarn-berry':
      return resolveYarnTree(manager, shared, files)
    case 'bun':
      throw new CradleError(
        `Bun projects are not supported (found ${lockfile})`,
        'Bun support is deliberately out of scope. If the project also builds with npm, run ' +
          '`npm install --package-lock-only` to produce a package-lock.json and scan that.',
      )
  }
}
