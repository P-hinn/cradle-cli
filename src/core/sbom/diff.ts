import semver from 'semver'
import parseSpdx from 'spdx-expression-parse'
import type { DependencyGraph, ResolvedLicense, ResolveNote } from '../../types/index.js'
import { CradleError } from '../errors.js'
import { productIdentity } from '../resolve/product.js'
import { licenseText } from './license.js'
import { optionalParents, standaloneOptionals } from './optional.js'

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

export interface PackageSnapshot extends PackageVariant {
  name: string
  version: string
  /** Present only for releases with non-identical installations. */
  variants?: PackageVariant[]
}

interface PackageVariant {
  copies: number
  direct: boolean
  dev: boolean
  /** Optional for the product or marked optional in an inventory without a parent edge. */
  optional?: true
  /** Optional outgoing edges, using the same identities as dependencies. */
  optionalDependencies?: string[]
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
    ...productIdentity(graph.root),
    scope: graph.includeDev ? ('all' as const) : ('production' as const),
    components: graph.components.length,
    notes: graph.notes as readonly ResolveNote[],
  }
}

function unique(values: string[]): string[] {
  return values.length < 2 ? values : [...new Set(values)].sort()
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

function compareValues(a: readonly string[], b: readonly string[]): number {
  if (a === b) return 0
  if (a.length !== b.length) return a.length - b.length
  for (let i = 0; i < a.length; i++) {
    const left = a[i] as string
    const right = b[i] as string
    if (left !== right) return left < right ? -1 : 1
  }
  return 0
}

const none: readonly string[] = []

function compareRelationships(a: PackageVariant, b: PackageVariant) {
  return (
    Number(a.direct) - Number(b.direct) ||
    Number(a.dev) - Number(b.dev) ||
    Number(!!a.optional) - Number(!!b.optional) ||
    compareValues(a.dependencies, b.dependencies) ||
    compareValues(a.devDependencies, b.devDependencies) ||
    compareValues(a.optionalDependencies ?? none, b.optionalDependencies ?? none)
  )
}

function compareVariant(a: PackageVariant, b: PackageVariant) {
  return (
    compareRelationships(a, b) ||
    compareValues(a.hashes, b.hashes) ||
    compareValues(a.licenses, b.licenses)
  )
}

function summarizeCopies(row: PackageSnapshot, copies: PackageVariant[]) {
  // Compute a multiset of installation records independent of the order in
  // which a supplier listed them. Never use a document-local bom-ref here.
  const variants: PackageVariant[] = []
  for (const copy of copies.sort(compareVariant)) {
    const last = variants.at(-1)
    if (last && !compareVariant(last, copy)) last.copies += copy.copies
    else variants.push(copy)
  }
  row.variants = variants
  row.direct = variants.some((c) => c.direct)
  row.dev = variants.every((c) => c.dev)
  if (variants.some((c) => c.optional)) row.optional = true
  for (const field of [
    'licenses',
    'hashes',
    'dependencies',
    'devDependencies',
    'optionalDependencies',
  ] as const) {
    if (variants.every((variant) => !compareValues(row[field] ?? none, variant[field] ?? none)))
      continue
    const values: string[] = []
    for (const variant of variants) for (const value of variant[field] ?? none) values.push(value)
    row[field] = unique(values)
  }
}

/** Group by package and version. A different installation path or document ID
 * alone is not a release change. Keep distinct combinations of copy metadata. */
function inventory(graph: DependencyGraph): Map<string, Map<string, PackageSnapshot>> {
  const identities = new Map(graph.components.map((c) => [c.bomRef, c.purl]))
  const optional = optionalParents(graph)
  const product = standaloneOptionals(graph, optional)
  const marked = (from: string, target: string) => {
    const parents = optional.get(target)
    return parents === true || parents?.has(from)
  }
  if (optional.size)
    for (const ref of graph.edges.get(graph.root.bomRef) ?? [])
      if (marked(graph.root.bomRef, ref)) product.add(ref)
  const targets = (refs: readonly string[] | undefined, optionalFor?: string) => {
    const values: string[] = []
    if (!refs) return values
    for (const ref of refs) {
      if (optionalFor !== undefined && !marked(optionalFor, ref)) continue
      const identity = identities.get(ref)
      if (identity) values.push(identity)
    }
    return unique(values)
  }
  // The same declared SPDX expression can occur on thousands of copies.
  const parsedLicenses = new Map<string, string[]>()
  function declaredLicenses(
    licenses: readonly ResolvedLicense[],
    observations?: readonly string[],
  ) {
    if (!licenses.length && !observations?.length) return ['(unknown)']
    const values: string[] = observations?.length ? ['(unknown)'] : []
    function add(label: string) {
      let terms = parsedLicenses.get(label)
      if (!terms) {
        terms = licenseTerms(label)
        parsedLicenses.set(label, terms)
      }
      for (const term of terms) values.push(term)
    }
    for (const license of licenses) add(licenseText(license))
    if (observations) for (const term of observations) add(term)
    return unique(values)
  }
  const groups = new Map<string, Map<string, PackageSnapshot>>()
  for (const component of graph.components) {
    const { name, version } = component
    const versions = groups.get(name) ?? new Map<string, PackageSnapshot>()
    const row = versions.get(version)
    const dependencies = graph.edges.get(component.bomRef)
    const copy: PackageVariant = {
      copies: 1,
      direct: component.direct,
      dev: component.dev,
      devDependencies: targets(component.devDependencies),
      licenses: declaredLicenses(component.licenses, component.licenseObservations),
      hashes: component.hashes.length
        ? unique(component.hashes.map((hash) => `${hash.alg}:${hash.content.toLowerCase()}`))
        : ['(unknown)'],
      dependencies: targets(dependencies),
    }
    if (product.has(component.bomRef)) copy.optional = true
    if (optional.size && dependencies?.length) {
      const selected = targets(dependencies, component.bomRef)
      if (selected.length) copy.optionalDependencies = selected
    }
    if (!row) {
      versions.set(version, { name, version, ...copy })
      groups.set(name, versions)
    } else {
      if (!row.variants && compareVariant(row, copy)) {
        const { name: _name, version: _version, ...first } = row
        row.variants = [first]
      }
      row.variants?.push(copy)
      row.copies++
    }
  }
  for (const versions of groups.values())
    for (const row of versions.values()) if (row.variants) summarizeCopies(row, row.variants)
  return groups
}

function equalVariants(a: PackageVariant[], b: PackageVariant[]) {
  return (
    a.length === b.length &&
    a.every((v, i) => {
      const other = b[i]
      return other && v.copies === other.copies && !compareVariant(v, other)
    })
  )
}

// Compare frequencies separately for each category. A copy-count change
// already has its own gate and must not imply a same-version checksum change.
function sameDistribution(
  before: PackageSnapshot,
  after: PackageSnapshot,
  project: (variant: PackageVariant) => unknown,
) {
  if (before.copies !== after.copies || (!before.variants && !after.variants)) return true
  const counts = new Map<string, number>()
  for (const variant of before.variants ?? [before]) {
    const key = JSON.stringify(project(variant))
    counts.set(key, (counts.get(key) ?? 0) + variant.copies)
  }
  for (const variant of after.variants ?? [after]) {
    const key = JSON.stringify(project(variant))
    const n = (counts.get(key) ?? 0) - variant.copies
    if (n < 0) return false
    counts.set(key, n)
  }
  return true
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
  if (before.variants && after.variants && equalVariants(before.variants, after.variants))
    return kinds
  // Changed tarballs are expected across versions. A new or missing checksum
  // on the same release warrants review, even if it is only a metadata change.
  if (
    before.version === after.version &&
    (compareValues(before.hashes, after.hashes) ||
      !sameDistribution(before, after, (c) => c.hashes))
  )
    kinds.push('integrity')
  if (
    compareValues(before.licenses, after.licenses) ||
    !sameDistribution(before, after, (c) => c.licenses)
  )
    kinds.push('license')
  if (before.copies !== after.copies) kinds.push('copies')
  if (
    compareRelationships(before, after) ||
    !sameDistribution(before, after, (c) => [
      c.direct,
      c.dev,
      c.optional,
      c.devDependencies,
      c.optionalDependencies,
      c.dependencies,
    ])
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
      // One name can have more releases than a JS argument list can hold.
      for (const release of removed) diff.removed.push(release)
      for (const release of added) diff.added.push(release)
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
