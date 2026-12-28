import { existsSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { parseBaseline } from '../core/baseline/diff.js'
import { evaluateReadiness, type ReadinessInput } from '../core/readiness/checks.js'
import { parseConfig } from '../core/readiness/config.js'
import { fetchPackageFacts } from '../core/readiness/registry.js'
import { readTextFile } from '../core/utf8.js'
import { NULL_CACHE, type VulnCache } from '../core/vulns/cache.js'
import type {
  BaselineDocument,
  CradleConfig,
  DependencyGraph,
  Finding,
  ReadinessReport,
} from '../types/index.js'
import { TOOL_NAME, TOOL_VERSION } from '../version.generated.js'

/** Filenames a project might use for its disclosure policy, in the order we look. */
const SECURITY_FILES = ['SECURITY.md', '.github/SECURITY.md', 'docs/SECURITY.md', 'SECURITY']

type ReadinessSources = Pick<
  ReadinessInput,
  'config' | 'baseline' | 'securityPolicy' | 'lockfileChangedAt'
>

/** Read repository evidence once. A supplier SBOM has no associated lockfile. */
export async function repositoryEvidence(projectDir: string, lockfile: string | undefined) {
  const securityPolicy = await readSecurityPolicy(projectDir)
  const lockfileChangedAt = lockfile && (await modifiedAt(lockfile))
  return {
    ...(securityPolicy === undefined ? {} : { securityPolicy }),
    ...(lockfileChangedAt ? { lockfileChangedAt } : {}),
  }
}

export interface GatherOptions {
  sources: ReadinessSources
  outputDir: string
  sbomFilename?: string
  graph: DependencyGraph
  findings: readonly Finding[]
  suppressed: readonly Finding[]
  now: Date
  offline: boolean
  fetch?: typeof globalThis.fetch
  cache?: VulnCache
}

/**
 * Collect the facts the readiness checks need and evaluate them.
 *
 * All the filesystem and network work lives here; `core/readiness` is given the
 * answers and does nothing but judge them.
 */
export async function gatherReadiness(options: GatherOptions): Promise<ReadinessReport> {
  const input: ReadinessInput = {
    graph: options.graph,
    findings: options.findings,
    suppressed: options.suppressed,
    ...options.sources,
    now: options.now,
    offline: options.offline,
  }

  const sbomWrittenAt = await modifiedAt(
    join(options.outputDir, options.sbomFilename ?? 'sbom.cdx.json'),
  )
  if (sbomWrittenAt !== undefined) input.sbomWrittenAt = sbomWrittenAt

  if (!options.offline) {
    input.packageFacts = await fetchPackageFacts(options.graph.components, {
      today: options.now.toISOString().slice(0, 10),
      fetch: options.fetch ?? globalThis.fetch,
      cache: options.cache ?? NULL_CACHE,
      userAgent: `${TOOL_NAME}/${TOOL_VERSION}`,
    })
  }

  return evaluateReadiness(input)
}

/**
 * Who to name as the SBOM's creator. Only what the project actually configured —
 * a fabricated creator would be worse than an absent one, and BSI TR-03183-2
 * §5.2.1 wants a real contact.
 */
export function creatorFrom(
  config: CradleConfig | undefined,
): { name?: string; email?: string } | undefined {
  if (config === undefined) return undefined
  const creator: { name?: string; email?: string } = {}
  if (config.productName !== undefined) creator.name = config.productName
  if (config.contactEmail !== undefined) creator.email = config.contactEmail
  return creator.name === undefined && creator.email === undefined ? undefined : creator
}

export async function readConfig(outputDir: string): Promise<CradleConfig | undefined> {
  const path = join(outputDir, 'config.json')
  if (!existsSync(path)) return undefined
  return parseConfig(await readTextFile(path), path)
}

export async function readBaseline(path: string): Promise<BaselineDocument | undefined> {
  if (!existsSync(path)) return undefined
  return parseBaseline(await readTextFile(path), path)
}

async function readSecurityPolicy(projectDir: string): Promise<string | undefined> {
  for (const candidate of SECURITY_FILES) {
    try {
      return await readTextFile(join(projectDir, candidate))
    } catch {
      // Try the next location.
    }
  }
  return undefined
}

async function modifiedAt(path: string): Promise<Date | undefined> {
  try {
    return (await stat(path)).mtime
  } catch {
    return undefined
  }
}
