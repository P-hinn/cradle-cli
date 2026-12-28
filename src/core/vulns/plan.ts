import semver from 'semver'
import type { DependencyGraph, Finding, ResolveNote, Severity } from '../../types/index.js'
import { publishedTargets, registryCandidate } from '../readiness/registry.js'
import type { RootManifest } from '../resolve/graph.js'
import { productIdentity } from '../resolve/product.js'
import { type ChangeKind, versionChange } from '../sbom/diff.js'
import { upgradeCandidate } from './affected.js'
import { lowestFix } from './findings.js'
import { type OsvClientOptions, packageKey, queryOsv } from './osv.js'
import { severityRank } from './severity.js'

export interface UpgradeStep {
  name: string
  from: string
  target: string | null
  change: ChangeKind | null
  direct: boolean
  advisories: string[]
  withoutFix: string[]
  checkedTargets: { version: string; advisories: string[] }[]
  targetAdvisories: string[]
  parents: string[]
  via: string[]
  severity: Severity
  knownExploited: boolean
  epss: number | null
  action:
    | 'upgrade'
    | 'review-parent'
    | 'review-target'
    | 'review-manifest'
    | 'no-fix'
    | 'review-supplier'
    | 'review-registry'
  command: string | null
}
export interface UpgradePlan {
  schemaVersion: 1
  project: { name: string; version: string }
  packageManager: DependencyGraph['packageManager']
  steps: UpgradeStep[]
  notes: readonly ResolveNote[]
  priorityUnavailable: readonly string[]
}

function candidate(group: Finding[]) {
  let target: string | null = null
  const withoutFix: string[] = []
  for (const finding of group) {
    const fix = upgradeCandidate(finding.component.version, finding.fixedIn)
    if (!fix) {
      withoutFix.push(finding.id)
      continue
    }
    if (!target || semver.gt(fix, target)) target = fix
  }
  return { target, withoutFix: distinct(withoutFix) }
}

/** Generate only literal, exact registry installs. Skip aliases, local packages,
 * peer and optional dependencies, ambiguous manifests and unusual identifiers.
 * These strings are for human review and never passed to a shell by cradle. */
function installCommand(
  graph: DependencyGraph,
  manifest: RootManifest | undefined,
  step: UpgradeStep,
): string | null {
  const { name, target, from } = step
  if (
    !manifest ||
    !target ||
    !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name) ||
    !/^[0-9]+\.[0-9]+\.[0-9]+$/.test(target) ||
    !semver.valid(target)
  )
    return null
  const prod = manifest.dependencies?.[name]
  const dev = manifest.devDependencies?.[name]
  if (
    (prod !== undefined && dev !== undefined) ||
    manifest.optionalDependencies?.[name] !== undefined ||
    manifest.peerDependencies?.[name] !== undefined
  )
    return null
  const range = prod ?? dev
  if (typeof range !== 'string' || !range.trim() || !semver.satisfies(from, range)) return null
  const spec = `${name}@${target}`
  switch (graph.packageManager) {
    case 'npm':
      return `npm install --save-exact${dev ? ' --save-dev' : ''} ${spec}`
    case 'pnpm':
      return `pnpm add --save-exact${dev ? ' --save-dev' : ''} ${spec}`
    case 'yarn-classic':
    case 'yarn-berry':
      return `yarn add --exact${dev ? ' --dev' : ''} ${spec}`
    case 'bun':
      return null
  }
}

function distinct(values: string[]) {
  return [...new Set(values)].sort()
}

/** Recheck the proposed version. Taking the maximum of individual fixes alone
 * can put a different advisory (or a reintroduced one) into the product. */
export async function planUpgrades(
  graph: DependencyGraph,
  findings: readonly Finding[],
  options: OsvClientOptions & {
    manifest?: RootManifest
    priorityUnavailable?: readonly string[]
  },
): Promise<UpgradePlan> {
  const grouped = new Map<string, Finding[]>()
  for (const finding of findings) {
    if (finding.suppressed) continue
    const key = packageKey(finding.component.name, finding.component.version)
    const group = grouped.get(key) ?? []
    group.push(finding)
    grouped.set(key, group)
  }
  const steps: UpgradeStep[] = []
  const direct = new Set(graph.edges.get(graph.root.bomRef) ?? [])
  // An alias can share a semver range with a healthy installation under
  // the published name. An install by that name would change the wrong edge.
  const manual = new Set<string>()
  for (const component of graph.components) {
    if (component.workspace) manual.add(component.name)
    if (!registryCandidate(component) || component.requests?.some((r) => r.name !== component.name))
      manual.add(packageKey(component.name, component.version))
  }
  for (const note of graph.notes)
    if (
      [
        'aliased-dependency',
        'git-dependency',
        'local-dependency',
        'patched-dependency',
        'bundled-dependency',
      ].includes(note.kind)
    )
      manual.add(note.subject)
  for (const group of grouped.values()) {
    const first = group[0]
    if (!first) continue
    const { name, version: from } = first.component
    const { target, withoutFix } = candidate(group)
    let severity: Severity = 'unknown'
    let epss: number | null = null
    for (const f of group) {
      if (severityRank(f.severity) < severityRank(severity)) severity = f.severity
      if (f.exploit?.epss !== undefined) epss = Math.max(epss ?? 0, f.exploit.epss)
    }
    const step: UpgradeStep = {
      name,
      from,
      target,
      change: target ? versionChange(from, target) : null,
      direct: group.some((f) => direct.has(f.component.bomRef)),
      advisories: distinct(group.map((f) => f.id)),
      withoutFix,
      checkedTargets: [],
      targetAdvisories: [],
      parents: distinct(group.flatMap((f) => f.dependents).filter((p) => p !== graph.root.name)),
      via: distinct(group.flatMap((f) => (f.path.length > 2 && f.path[1] ? [f.path[1]] : []))),
      severity,
      epss,
      knownExploited: group.some((f) => f.exploit?.knownExploited),
      action: 'no-fix',
      command: null,
    }
    steps.push(step)
  }
  // A candidate can itself introduce a different advisory. Follow its fixes
  // in bounded batches, retaining the rejected candidates for review.
  let pending = steps.filter((s) => s.target)
  const maxRounds = 4
  for (let round = 1; round <= maxRounds && pending.length; round++) {
    const checked = await queryOsv(
      pending.map((s) => ({ name: s.name, version: s.target as string })),
      options,
    )
    const retry: UpgradeStep[] = []
    for (const step of pending) {
      const version = step.target
      if (!version) continue
      const residual = checked.byPackage.get(packageKey(step.name, version)) ?? []
      step.targetAdvisories = distinct(residual.map((v) => v.id))
      step.checkedTargets.push({ version, advisories: step.targetAdvisories })
      if (!residual.length || round === maxRounds) continue
      const fixes = residual.map((v) => lowestFix(v, { name: step.name, version }))
      if (fixes.every((fix): fix is string => fix !== undefined)) {
        const next = fixes.sort(semver.rcompare)[0]
        if (next) {
          step.target = next
          step.change = versionChange(step.from, next)
          retry.push(step)
        }
      }
    }
    pending = retry
  }
  const toConfirm = []
  for (const step of steps) {
    if (!step.target) continue
    if (step.targetAdvisories.length || step.withoutFix.length) step.action = 'review-target'
    else if (graph.source) step.action = 'review-supplier'
    else if (!step.direct) step.action = 'review-parent'
    else {
      if (!manual.has(step.name) && !manual.has(packageKey(step.name, step.from)))
        step.command = installCommand(graph, options.manifest, step)
      step.action = step.command ? 'upgrade' : 'review-manifest'
      if (step.command) toConfirm.push({ name: step.name, version: step.target })
    }
  }
  const published = await publishedTargets(toConfirm, options)
  for (const step of steps) {
    if (step.command && step.target && !published.has(packageKey(step.name, step.target))) {
      step.action = 'review-registry'
      step.command = null
    }
  }
  steps.sort(
    (a, b) =>
      Number(b.knownExploited) - Number(a.knownExploited) ||
      severityRank(a.severity) - severityRank(b.severity) ||
      (b.epss ?? -1) - (a.epss ?? -1) ||
      b.advisories.length - a.advisories.length ||
      a.name.localeCompare(b.name) ||
      a.from.localeCompare(b.from),
  )
  return {
    schemaVersion: 1,
    project: productIdentity(graph.root),
    packageManager: graph.packageManager,
    steps,
    notes: graph.notes,
    priorityUnavailable: options.priorityUnavailable ?? [],
  }
}
