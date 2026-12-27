import { posix } from 'node:path'
import semver from 'semver'
import type { ResolvedComponent } from '../../types/index.js'
import { corroborate } from './corroborate.js'
import { decide } from './decision.js'
import { declaredName, type Match, normalizeId, packageIndex } from './identity.js'
import type {
  BuildComponent,
  BuildEvidence,
  BuildInput,
  BuildIssue,
  ModuleObservation,
} from './types.js'

function empty(
  ref: string,
  name: string,
  version: string | null,
  location: string | null,
): BuildComponent {
  return {
    ref,
    name,
    version,
    location,
    state: 'UNKNOWN',
    stages: [],
    delivery: 'unknown',
    evidence: [],
    conflicts: [],
    uncertainties: [],
  }
}

export function attribute(
  input: BuildInput,
  modules: ModuleObservation[],
  issues: BuildIssue[],
  closed: boolean,
) {
  const { graph } = input
  const index = packageIndex(graph)
  const rows = new Map<string, BuildComponent>()
  const aliases = new Map<string, string>()
  const add = (c: ResolvedComponent, e: BuildEvidence) => {
    const row = rows.get(c.bomRef)
    if (row) row.evidence.push(e)
  }
  const unresolved = (name: string) => {
    const ref = `unresolved:${name}`
    const row = rows.get(ref) ?? empty(ref, name, null, null)
    rows.set(ref, row)
    return row
  }
  for (const item of graph.components) {
    const row = empty(item.bomRef, item.name, item.version, item.location)
    rows.set(item.bomRef, row)
    row.evidence.push({
      provider: 'lockfile',
      origin: input.lockfile ?? 'lockfile',
      signal: 'resolved',
      module: item.location,
      reliability: 'strong',
      detail: 'Resolved installation in the dependency graph.',
    })
  }
  // A manifest edge must resolve in its own workspace before considering a
  // hoisted root. A name match alone never chooses among versions.
  const owners = new Map(
    graph.components.filter((c) => c.workspace).map((c) => [c.location, c.bomRef]),
  )
  for (const { path, manifest } of input.manifests ?? []) {
    const owner = posix.dirname(path)
    const ownerRef = owners.get(owner) ?? graph.root.bomRef
    const direct = new Set(graph.edges.get(ownerRef) ?? [])
    for (const field of [
      'dependencies',
      'devDependencies',
      'peerDependencies',
      'optionalDependencies',
    ] as const) {
      if (field === 'devDependencies' && !graph.includeDev) continue
      for (const [alias, range] of Object.entries(manifest[field] ?? {})) {
        if (typeof range !== 'string') continue
        const name = declaredName(alias, range)
        if (name !== alias) aliases.set(alias, name)
        const evidence: BuildEvidence = {
          provider: 'manifest',
          origin: path,
          signal: 'declared',
          reliability: 'strong',
          module: alias,
          detail: `${field}: ${range}`,
        }
        const target =
          index.byLocation.get(posix.join(owner, 'node_modules', alias)) ??
          index.byLocation.get(`node_modules/${alias}`)
        const candidates = index.named(name).candidates.filter((c) => direct.has(c.bomRef))
        const explicit =
          target?.name === name ? target : candidates.length === 1 ? candidates[0] : undefined
        if (explicit) {
          add(explicit, evidence)
          const requested = range.startsWith('npm:')
            ? range.slice(4 + name.length).replace(/^@/, '')
            : range
          if (
            requested &&
            semver.valid(explicit.version) &&
            semver.validRange(requested) &&
            !semver.satisfies(explicit.version, requested)
          ) {
            const detail = `${alias} declares ${range} but the graph resolves ${name}@${explicit.version}.`
            issues.push({ code: 'declaration-mismatch', origin: path, detail })
            rows.get(explicit.bomRef)?.conflicts.push(detail)
          }
        } else unresolved(name).evidence.push(evidence)
      }
    }
  }

  function noteMatch(match: Match, evidence: BuildEvidence) {
    const { name, candidates, reason } = match
    if (!candidates.length) {
      const row = unresolved(name)
      row.evidence.push(evidence)
      if (evidence.signal !== 'declared')
        row.uncertainties.push('This module has no matching resolved installation.')
      return
    }
    if (reason || candidates.length !== 1) {
      const detail =
        reason === 'version-mismatch'
          ? `Observed ${name}@${match.version} conflicts with the resolved versions.`
          : `Cannot select an installation for ${name} from ${evidence.module}.`
      issues.push({ code: reason ?? 'ambiguous-installation', origin: evidence.origin, detail })
      for (const candidate of candidates) {
        const row = rows.get(candidate.bomRef)
        if (!row) continue
        if (reason === 'version-mismatch' || reason === 'name-mismatch') row.conflicts.push(detail)
        else row.uncertainties.push(detail)
        row.evidence.push({
          ...evidence,
          signal: 'unbound',
          reliability: 'weak',
          detail: `${evidence.signal}: ${detail}`,
        })
      }
      return
    }
    const candidate = candidates[0]
    if (!candidate) return
    if (match.nameOnly && evidence.signal !== 'copied') {
      const detail = 'The installation is inferred from a single candidate of this name.'
      rows.get(candidate.bomRef)?.uncertainties.push(detail)
      add(candidate, {
        ...evidence,
        reliability: evidence.reliability === 'strong' ? 'moderate' : evidence.reliability,
        detail: `${evidence.detail} ${detail}`,
      })
    } else add(candidate, evidence)
  }

  const observations = []
  for (const { specifier, identity, sourceConflict, ...evidence } of modules) {
    const id =
      evidence.provider === 'sourcemap' || identity
        ? evidence.module
        : normalizeId(evidence.module, graph.projectDir)
    const match = index.matchNormalized(id, specifier)
    if (!match) continue
    const name = aliases.get(match.name)
    let resolved = name && !match.candidates.length ? index.named(name) : match
    if (sourceConflict) {
      for (const candidate of resolved.candidates)
        rows.get(candidate.bomRef)?.conflicts.push(sourceConflict)
      observations.push({
        match: resolved,
        evidence: {
          ...evidence,
          module: id,
          signal: 'unbound' as const,
          reliability: 'weak' as const,
          detail: sourceConflict,
        },
      })
      continue
    }
    if (identity) {
      if (resolved.name !== identity.name) {
        issues.push({
          code: 'copy-name-mismatch',
          origin: evidence.origin,
          detail: 'The copied package name conflicts with its installation.',
        })
        resolved = { ...resolved, reason: 'name-mismatch' }
      } else if (!resolved.candidates.length) {
        // A prebuilt dependency may have arrived after resolution. Preserve its
        // physical identity without manufacturing a lockfile entry or graph edge.
        const location = posix.join(input.directory, posix.dirname(evidence.origin))
        const ref = `artifact:${location}`
        const copy = rows.get(ref) ?? empty(ref, identity.name, identity.version, location)
        copy.evidence.push(evidence)
        copy.uncertainties.push('Distributed package without a matching resolved installation.')
        rows.set(ref, copy)
        continue
      } else {
        const matching = resolved.candidates.filter((c) => c.version === identity.version)
        if (!matching.length)
          resolved = { ...resolved, reason: 'version-mismatch', version: identity.version }
        else if (matching.length === 1 && resolved.reason === 'ambiguous-installation')
          resolved = { name: resolved.name, candidates: matching }
      }
    }
    observations.push({ match: resolved, evidence: { ...evidence, module: id } })
  }
  for (const entry of corroborate(observations)) noteMatch(entry.match, entry.evidence)
  const components = [...rows.values()].sort((a, b) => (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0))
  for (const component of components) {
    component.evidence.sort((a, b) => {
      const left = JSON.stringify(a),
        right = JSON.stringify(b)
      return left < right ? -1 : left > right ? 1 : 0
    })
    decide(component, closed && issues.length === 0)
  }
  return components
}
