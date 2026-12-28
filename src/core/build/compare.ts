import { isDeepStrictEqual } from 'node:util'
import { CradleError } from '../errors.js'
import { sortedUnique } from './decision.js'
import { indexInputs } from './document.js'
import type { BuildAnalysis, BuildComponent } from './types.js'
import {
  componentAttribution,
  type FileDelta,
  fileChanges,
  type OutputAttribution,
} from './verify.js'

export const BUILD_CHANGES = [
  'added',
  'removed',
  'version',
  'state',
  'confirmed',
  'lost',
  'conflict',
  'evidence',
  'artifact',
  'scope',
  'project',
  'issues',
] as const
export type BuildChange = (typeof BUILD_CHANGES)[number]
type Entry = Pick<
  BuildComponent,
  'ref' | 'name' | 'version' | 'location' | 'state' | 'delivery'
> & { outputs: string[]; conflicts: string[] }
export interface BuildInputDelta extends FileDelta {
  provider: BuildAnalysis['inputs'][number]['provider']
  beforeArtifactPath?: string
  afterArtifactPath?: string
}
type Settings = Pick<
  BuildAnalysis,
  'directory' | 'method' | 'scope' | 'completeMetadata' | 'reviewReexports' | 'reviewVersions'
>
export interface BuildOutputChange {
  path: string
  /** Null means no package observation tied to this output. */
  before: OutputAttribution | null
  after: OutputAttribution | null
}

export interface BuildComparison {
  schemaVersion: 1
  before: BuildAnalysis['project']
  after: BuildAnalysis['project']
  kinds: BuildChange[]
  files: FileDelta[]
  /** Evidence files may live outside the measured artifact directory. */
  inputs: BuildInputDelta[]
  settings: { before: Settings; after: Settings }
  graphChanged: boolean
  /** Number of installation/file confirmations lost on retained paths, when nonzero. */
  outputLosses?: number
  components: {
    before: Entry | null
    after: Entry | null
    kinds: BuildChange[]
    outputChanges?: BuildOutputChange[]
  }[]
  unchanged: number
  issues: { before: BuildAnalysis['issues']; after: BuildAnalysis['issues'] }
}

function entry(c: BuildComponent | undefined): Entry | null {
  if (!c) return null
  const { ref, name, version, location, state, delivery, conflicts } = c
  const outputs = sortedUnique(
    c.evidence.flatMap((e) =>
      !e.disputed && e.artifact && ['rendered', 'mapped', 'copied'].includes(e.signal)
        ? [e.artifact]
        : [],
    ),
  )
  return { ref, name, version, location, state, delivery, conflicts, outputs }
}

function settings({
  directory,
  method,
  scope,
  completeMetadata,
  reviewReexports,
  reviewVersions,
}: BuildAnalysis): Settings {
  return {
    directory,
    method,
    scope,
    completeMetadata,
    ...(reviewReexports ? { reviewReexports } : {}),
    ...(reviewVersions ? { reviewVersions } : {}),
  }
}

function inputChanges(before: BuildAnalysis, after: BuildAnalysis) {
  const left = indexInputs(before.inputs)
  const right = indexInputs(after.inputs)
  const changes: BuildInputDelta[] = []
  for (const key of sortedUnique([...left.keys(), ...right.keys()])) {
    const a = left.get(key)
    const b = right.get(key)
    const item = a ?? b
    if (!item || (a && b && a.sha256 === b.sha256 && a.artifactPath === b.artifactPath)) continue
    changes.push({
      provider: item.provider,
      path: item.path,
      change: a ? (b ? 'changed' : 'removed') : 'added',
      before: a?.sha256 ?? null,
      after: b?.sha256 ?? null,
      ...(a?.artifactPath ? { beforeArtifactPath: a.artifactPath } : {}),
      ...(b?.artifactPath ? { afterArtifactPath: b.artifactPath } : {}),
    })
  }
  return changes
}

function payloadPaths(analysis: BuildAnalysis) {
  const paths = new Set<string>()
  for (const { path, kind } of analysis.artifacts)
    if (kind === 'code' || kind === 'asset') paths.add(path)
  return paths
}

function outputChanges(
  a: BuildComponent | undefined,
  b: BuildComponent | undefined,
  retained: Set<string>,
) {
  const before = a && componentAttribution(a)
  const after = b && componentAttribution(b)
  const paths = sortedUnique([...(before?.keys() ?? []), ...(after?.keys() ?? [])])
  const changes: BuildOutputChange[] = []
  for (const path of paths) {
    if (!retained.has(path)) continue
    const from = before?.get(path) ?? null
    const to = after?.get(path) ?? null
    if (from !== to) changes.push({ path, before: from, after: to })
  }
  return changes
}

export function compareBuilds(before: BuildAnalysis, after: BuildAnalysis): BuildComparison {
  const kinds = new Set<BuildChange>()
  const files = fileChanges(before.artifacts, after.artifacts)
  if (files.length) kinds.add('artifact')
  if (
    before.project.name !== after.project.name ||
    before.project.version !== after.project.version
  )
    kinds.add('project')
  const config = { before: settings(before), after: settings(after) }
  if (!isDeepStrictEqual(config.before, config.after)) kinds.add('scope')
  if (!isDeepStrictEqual(before.issues, after.issues)) kinds.add('issues')
  const inputs = inputChanges(before, after)
  const graphChanged = before.graphSha256 !== after.graphSha256
  if (graphChanged || inputs.length) kinds.add('evidence')
  const components: BuildComparison['components'] = []
  // Compare only files that exist as payload in both snapshots. File
  // additions and removals are separate, without guessing chunk renames.
  const previous = payloadPaths(before)
  const retained = payloadPaths(after)
  for (const path of retained) if (!previous.has(path)) retained.delete(path)
  let outputLosses = 0
  let unchanged = 0
  function compare(a: BuildComponent | undefined, b: BuildComponent | undefined) {
    const flags: BuildChange[] = []
    if (!a) flags.push('added')
    else if (!b) flags.push('removed')
    else {
      if (a.version !== b.version) flags.push('version')
      if (a.state !== b.state) flags.push('state')
      if (
        a.location !== b.location ||
        !isDeepStrictEqual(a.evidence, b.evidence) ||
        !isDeepStrictEqual(a.uncertainties, b.uncertainties) ||
        !isDeepStrictEqual(a.conflicts, b.conflicts)
      )
        flags.push('evidence')
    }
    if (b?.delivery === 'confirmed' && a?.delivery !== 'confirmed') flags.push('confirmed')
    if (a?.delivery === 'confirmed' && b?.delivery !== 'confirmed') flags.push('lost')
    if (b?.conflicts.length && !isDeepStrictEqual(a?.conflicts, b.conflicts)) flags.push('conflict')
    if (!flags.length) {
      unchanged++
      return
    }
    for (const flag of flags) kinds.add(flag)
    const changes = outputChanges(a, b, retained)
    for (const change of changes) if (change.before === 'confirmed') outputLosses++
    components.push({
      before: entry(a),
      after: entry(b),
      kinds: flags,
      ...(changes.length ? { outputChanges: changes } : {}),
    })
  }
  // Match by physical installation first. Pair relocations only when a
  // single old and a single new candidate remain, never by list order.
  function group(analysis: BuildAnalysis) {
    const groups = new Map<string, Map<string | null, BuildComponent>>()
    for (const component of analysis.components) {
      const locations = groups.get(component.name) ?? new Map()
      if (locations.has(component.location))
        throw new CradleError(
          'Duplicate build installation.',
          'Use snapshots with unique package locations.',
        )
      locations.set(component.location, component)
      groups.set(component.name, locations)
    }
    return groups
  }
  const left = group(before),
    right = group(after)
  for (const name of sortedUnique([...left.keys(), ...right.keys()])) {
    const a = left.get(name),
      b = right.get(name)
    if (a && b) {
      for (const [location, old] of a) {
        const current = b.get(location)
        if (current) {
          compare(old, current)
          a.delete(location)
          b.delete(location)
        }
      }
      if (a.size === 1 && b.size === 1) {
        compare(a.values().next().value, b.values().next().value)
        continue
      }
    }
    if (a) for (const item of a.values()) compare(item, undefined)
    if (b) for (const item of b.values()) compare(undefined, item)
  }
  return {
    schemaVersion: 1,
    before: before.project,
    after: after.project,
    kinds: BUILD_CHANGES.filter((k) => kinds.has(k)),
    files,
    inputs,
    settings: config,
    graphChanged,
    ...(outputLosses ? { outputLosses } : {}),
    components,
    unchanged,
    issues: { before: before.issues, after: after.issues },
  }
}

export function buildFailures(diff: BuildComparison, gate = 'never') {
  if (gate === 'never') return []
  if (gate === 'any') return diff.kinds
  const requested = gate.split(',').map((kind) => kind.trim())
  if (!requested.every((k) => BUILD_CHANGES.includes(k as BuildChange)))
    throw new CradleError(
      'Unknown build change rule.',
      `Use never, any or ${BUILD_CHANGES.join(', ')}.`,
    )
  return diff.kinds.filter((k) => requested.includes(k))
}
