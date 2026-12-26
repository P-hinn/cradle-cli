import semver from 'semver'
import parseSpdx from 'spdx-expression-parse'
import type { DependencyGraph, ResolveNote } from '../../types/index.js'
import { CradleError } from '../errors.js'
import { licenseText } from './license.js'

export const CHANGE_KINDS = [
  'added',
  'removed',
  'major',
  'minor',
  'patch',
  'downgrade',
  'version',
  'license',
  'integrity',
  'copies',
  'relationship',
  'incomplete',
] as const
export type ChangeKind = (typeof CHANGE_KINDS)[number]

export interface PackageSnapshot {
  name: string
  version: string
  copies: number
  direct: boolean
  dev: boolean
  devDependencies: string[]
  licenses: string[]
  hashes: string[]
  /** Package identities, independent of generator-specific reference IDs. */
  dependencies: string[]
}
export interface PackageChange {
  before: PackageSnapshot
  after: PackageSnapshot
  kinds: ChangeKind[]
}
export interface SbomDiff {
  schemaVersion: 1
  before: ReturnType<typeof product>
  after: ReturnType<typeof product>
  added: PackageSnapshot[]
  removed: PackageSnapshot[]
  changed: PackageChange[]
  unchanged: number
  kinds: ChangeKind[]
}

function product(graph: DependencyGraph) {
  return {
    name: graph.root.name,
    version: graph.root.version,
    scope: graph.includeDev ? ('all' as const) : ('production' as const),
    components: graph.components.length,
    notes: graph.notes as readonly ResolveNote[],
  }
}

function unique(values: string[]): string[] {
  return [...new Set(values)].sort()
}

// SPDX represents a list of declared licenses as a single AND expression.
// Split only top-level conjunctions and preserve the grouping of alternatives.
function licenseTerms(text: string): string[] {
  if (!/[()\s]/.test(text)) return [text]
  try {
    return splitTerms(parseSpdx(text))
  } catch {
    // A free-form license name still participates in the comparison.
    return [text]
  }
}

function splitTerms(node: parseSpdx.Info): string[] {
  if ('conjunction' in node && node.conjunction === 'and') {
    return [...splitTerms(node.left), ...splitTerms(node.right)]
  }
  return [renderTerm(node)]
}

function renderTerm(node: parseSpdx.Info): string {
  if ('license' in node) {
    return node.license + (node.plus ? '+' : '') + (node.exception ? ` WITH ${node.exception}` : '')
  }
  return `(${renderTerm(node.left)} ${node.conjunction.toUpperCase()} ${renderTerm(node.right)})`
}

/** Group by package and version. A different installation path or document ID
 * alone is not a release change. Keep the number of copies instead. */
function inventory(graph: DependencyGraph): Map<string, Map<string, PackageSnapshot>> {
  const identities = new Map(graph.components.map((c) => [c.bomRef, c.purl]))
  const groups = new Map<string, Map<string, PackageSnapshot>>()
  for (const component of graph.components) {
    const { name, version } = component
    const versions = groups.get(name) ?? new Map<string, PackageSnapshot>()
    const row = versions.get(version) ?? {
      name,
      version,
      copies: 0,
      direct: false,
      dev: true,
      devDependencies: [],
      licenses: [],
      hashes: [],
      dependencies: [],
    }
    row.copies++
    row.direct ||= component.direct
    row.dev &&= component.dev
    if (!component.licenses.length) row.licenses.push('(unknown)')
    for (const license of component.licenses)
      row.licenses.push(...licenseTerms(licenseText(license)))
    if (!component.hashes.length) row.hashes.push('(unknown)')
    for (const hash of component.hashes)
      row.hashes.push(`${hash.alg}:${hash.content.toLowerCase()}`)
    for (const ref of component.devDependencies ?? []) {
      const identity = identities.get(ref)
      if (identity) row.devDependencies.push(identity)
    }
    for (const ref of graph.edges.get(component.bomRef) ?? []) {
      const identity = identities.get(ref)
      if (identity) row.dependencies.push(identity)
    }
    versions.set(version, row)
    groups.set(name, versions)
  }
  for (const versions of groups.values())
    for (const row of versions.values()) {
      row.licenses = unique(row.licenses)
      row.hashes = unique(row.hashes)
      row.dependencies = unique(row.dependencies)
      row.devDependencies = unique(row.devDependencies)
    }
  return groups
}

export function versionChange(from: string, to: string): ChangeKind {
  const old = semver.parse(from)
  const next = semver.parse(to)
  if (!old || !next || old.compare(next) === 0) return 'version'
  if (old.compare(next) > 0) return 'downgrade'
  if (old.major !== next.major) return 'major'
  if (old.minor !== next.minor) return 'minor'
  return old.patch === next.patch ? 'version' : 'patch'
}

function changedFields(before: PackageSnapshot, after: PackageSnapshot): ChangeKind[] {
  const kinds: ChangeKind[] = []
  if (before.version !== after.version) kinds.push(versionChange(before.version, after.version))
  // Changed tarballs are expected across versions. A new or missing checksum
  // on the same release warrants review, even if it is only a metadata change.
  else if (JSON.stringify(before.hashes) !== JSON.stringify(after.hashes)) kinds.push('integrity')
  if (JSON.stringify(before.licenses) !== JSON.stringify(after.licenses)) kinds.push('license')
  if (before.copies !== after.copies) kinds.push('copies')
  if (
    before.direct !== after.direct ||
    before.dev !== after.dev ||
    JSON.stringify(before.devDependencies) !== JSON.stringify(after.devDependencies) ||
    JSON.stringify(before.dependencies) !== JSON.stringify(after.dependencies)
  )
    kinds.push('relationship')
  return kinds
}

/** Match exact versions first. Only pair remaining versions one-to-one when
 * unambiguous. Never invent a major upgrade from two unrelated ranges. */
export function diffSboms(before: DependencyGraph, after: DependencyGraph): SbomDiff {
  const left = inventory(before)
  const right = inventory(after)
  const diff: SbomDiff = {
    schemaVersion: 1,
    before: product(before),
    after: product(after),
    added: [],
    removed: [],
    changed: [],
    unchanged: 0,
    kinds: [],
  }
  const kinds = new Set<ChangeKind>()
  const compare = (a: PackageSnapshot, b: PackageSnapshot) => {
    const fields = changedFields(a, b)
    if (!fields.length) diff.unchanged++
    else diff.changed.push({ before: a, after: b, kinds: fields })
    for (const field of fields) kinds.add(field)
  }
  for (const name of unique([...left.keys(), ...right.keys()])) {
    const a = left.get(name)
    const b = right.get(name)
    const removed: PackageSnapshot[] = []
    const added: PackageSnapshot[] = []
    for (const version of unique([...(a?.keys() ?? []), ...(b?.keys() ?? [])])) {
      const old = a?.get(version)
      const next = b?.get(version)
      if (old && next) compare(old, next)
      else if (old) removed.push(old)
      else if (next) added.push(next)
    }
    if (removed.length === 1 && added.length === 1 && removed[0] && added[0])
      compare(removed[0], added[0])
    else {
      diff.removed.push(...removed)
      diff.added.push(...added)
    }
  }
  if (diff.added.length) kinds.add('added')
  if (diff.removed.length) kinds.add('removed')
  if (before.notes.length || after.notes.length) kinds.add('incomplete')
  diff.kinds = CHANGE_KINDS.filter((kind) => kinds.has(kind))
  return diff
}

export function diffFailures(diff: SbomDiff, failOn: string): ChangeKind[] {
  if (failOn === 'never') return []
  if (failOn === 'any') return [...diff.kinds]
  const requested = failOn.split(',').map((kind) => kind.trim())
  for (const kind of requested) {
    if (!CHANGE_KINDS.includes(kind as ChangeKind))
      throw new CradleError(
        `Unknown diff --fail-on '${kind}'`,
        `Use never, any, or a comma-separated selection of ${CHANGE_KINDS.join(', ')}.`,
      )
  }
  return diff.kinds.filter((kind) => requested.includes(kind))
}
