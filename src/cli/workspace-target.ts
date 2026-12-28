import { join, resolve } from 'node:path'
import { mapLimited } from '../core/concurrency.js'
import { CradleError } from '../core/errors.js'
import { workspaceNames, workspaceSelector } from '../core/resolve/workspace.js'
import { readTextFile } from '../core/utf8.js'
import { parseDocument } from '../core/vex/document.js'
import { statementKey } from '../core/vex/scope.js'
import type { DependencyGraph, VexDocument } from '../types/index.js'
import { checkLocalDirectory, reportDirectory } from './output.js'

export interface ReportScope {
  graph: DependencyGraph
  outputDir: string
  vex: VexDocument | undefined
}

async function loadVex(dir: string): Promise<VexDocument | undefined> {
  const path = join(dir, 'vex.json')
  let text: string
  try {
    text = await readTextFile(path)
  } catch (error) {
    if (error instanceof CradleError) throw error
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw new CradleError(`Could not read ${path}`, 'Check the VEX file and its permissions.', {
      cause: error,
    })
  }
  return parseDocument(text, path)
}

/** Resolve one lockfile and select the report graphs before contacting OSV.
 * A supplier's location is metadata, never a path for local writes. */
export async function reportScopes(
  repo: DependencyGraph,
  options: {
    workspace: string | undefined
    outputDir: string
    outputOverride: string | undefined
  },
): Promise<ReportScope[]> {
  const { workspace, outputDir, outputOverride } = options
  const root = await loadVex(outputDir)
  if (workspace === undefined) return [{ graph: repo, outputDir, vex: root }]
  if (repo.source && outputOverride === undefined) {
    throw new CradleError(
      'Cannot infer a local output directory for this workspace.',
      'Select a single workspace and set --output-dir explicitly.',
    )
  }
  const names = workspace === 'all' ? workspaceNames(repo) : [workspace]
  const select = workspaceSelector(repo, names.length > 1)
  return mapLimited(names, 16, async (name) => {
    const { graph, member } = select(name)
    if (!repo.source) {
      graph.projectDir = resolve(repo.projectDir, member.location)
      await checkLocalDirectory(repo.projectDir, graph.projectDir)
    }
    if (outputOverride !== undefined) return { graph, outputDir, vex: root }
    const dir = await reportDirectory(graph.projectDir)
    return { graph, outputDir: dir, vex: mergeVex(root, await loadVex(dir)) }
  })
}

/**
 * Merge two VEX documents for the purpose of deciding what one report counts. The
 * result is never written back — it is not a document anybody authored.
 */
function mergeVex(
  root: VexDocument | undefined,
  local: VexDocument | undefined,
): VexDocument | undefined {
  if (root === undefined) return local
  if (!local?.statements.length) return root
  // applyVex takes the first applicable statement, including matches via a
  // CVE alias or a versionless product. A map keyed by literal pairs would
  // lose that precedence and silently select the last duplicate in a file.
  const localKeys = new Set(local.statements.map(statementKey))
  const inherited = root.statements.filter((s) => !localKeys.has(statementKey(s)))
  return { ...local, statements: [...local.statements, ...inherited] }
}
