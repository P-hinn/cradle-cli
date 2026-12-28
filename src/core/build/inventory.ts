import { posix } from 'node:path'
import semver from 'semver'
import type { ResolvedComponent } from '../../types/index.js'
import {
  installationPath,
  LOCAL_RANGE,
  portalDirectory,
  registryAlias,
} from '../resolve/installation.js'
import { corroborate } from './corroborate.js'
import { decide } from './decision.js'
import { type Match, normalizeId, type ProjectRoot, packageIndex, slash } from './identity.js'
import type {
  BuildComponent,
  BuildEvidence,
  BuildInput,
  BuildIssue,
  ModuleObservation,
} from './types.js'

/** Compare local declarations to the actual lockfile link. No path is
 * opened. A relative range belongs to its own manifest, not the root. */
function matchesLink(range: string, owner: string, location: string, projectDir: string) {
  const raw = slash(range.replace(LOCAL_RANGE, ''))
  function matches(value: string) {
    const path = value.replace(/^\/+([A-Za-z]:\/)/, '$1')
    if (posix.isAbsolute(path) || /^[A-Za-z]:\//.test(path))
      return posix.normalize(path).replace(/\/$/, '') === posix.join(slash(projectDir), location)
    return posix.join(owner, path).replace(/\/$/, '') === location
  }
  if (matches(raw)) return true
  try {
    return raw.includes('%') && matches(decodeURIComponent(raw))
  } catch {
    return false
  }
}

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
  project: ProjectRoot = input.graph.projectDir,
) {
  const { graph } = input
  const index = packageIndex(graph)
  const rows = new Map<string, BuildComponent>()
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
  // Patch and local-copy notices apply to installation paths. A registry
  // release and a workspace can share their name, version and purl.
  const notices = new Map<string, Set<string>>()
  for (const note of graph.notes) {
    for (const location of note.locations ?? []) {
      const messages = notices.get(location) ?? new Set<string>()
      messages.add(note.message)
      notices.set(location, messages)
    }
  }
  for (const item of graph.components) {
    const row = empty(item.bomRef, item.name, item.version || null, item.location)
    rows.set(item.bomRef, row)
    for (const message of notices.get(item.location) ?? []) row.uncertainties.push(message)
    row.evidence.push({
      provider: 'lockfile',
      origin: input.lockfile ?? 'lockfile',
      signal: 'resolved',
      module: item.location,
      reliability: 'strong',
      detail: item.installationFiles?.length
        ? 'Resolved the local copy with the full Yarn locator and matching source and installed manifests.'
        : 'Resolved installation in the dependency graph.',
    })
  }
  if (notices.size) {
    for (const route of graph.pnpmContexts?.values() ?? []) {
      const row = rows.get(route.ref)
      if (!row || row.location === route.location) continue
      for (const message of notices.get(route.location) ?? []) row.uncertainties.push(message)
    }
  }
  // A manifest edge must resolve in its own workspace before considering a
  // hoisted root. A name match alone never chooses among versions.
  const owners = new Map<string, ResolvedComponent | null>()
  const locals = new Map<string, Map<string, ResolvedComponent | null>>()
  for (const item of graph.components) {
    const source = item.workspace ? item.location : portalDirectory(graph, item)
    if (source) owners.set(source, owners.has(source) ? null : item)
    if (graph.packageManager !== 'yarn-berry' || !item.localDirectory) continue
    for (const { from, name } of item.requests ?? []) {
      const requests = locals.get(from) ?? new Map<string, ResolvedComponent | null>()
      const prior = requests.get(name)
      requests.set(name, prior === undefined || prior === item ? item : null)
      locals.set(from, requests)
    }
  }
  for (const { path, manifest } of input.manifests ?? []) {
    const owner = posix.dirname(path)
    const source = owners.get(owner)
    // A shared portal's manifest is a measured input, but its declarations
    // cannot safely be assigned to any one of the separate bindings.
    if (source === null) continue
    const ownerRef = source?.bomRef ?? graph.root.bomRef
    const local = locals.get(source?.location ?? (owner === '.' ? '' : owner))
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
        const evidence: BuildEvidence = {
          provider: 'manifest',
          origin: path,
          signal: 'declared',
          reliability: 'strong',
          module: alias,
          detail: `${field}: ${range}`,
        }
        const pathToAlias = installationPath(owner, alias, index.byLocation)
        const request = LOCAL_RANGE.test(range) ? local?.get(alias) : undefined
        if (request === null) {
          unresolved(alias).evidence.push(evidence)
          continue
        }
        const target =
          request && direct.has(request.bomRef)
            ? request
            : pathToAlias
              ? index.byLocation.get(pathToAlias)
              : undefined
        const linked =
          target && (target.localLinks || target === request) && LOCAL_RANGE.test(range)
        const directory = target?.localDirectory ?? target?.location
        if (linked && directory && !matchesLink(range, owner, directory, graph.projectDir)) {
          const detail = `${alias} declares ${range} but the lockfile links to ${directory}.`
          issues.push({ code: 'declaration-mismatch', origin: path, detail })
          rows.get(target.bomRef)?.conflicts.push(detail)
          unresolved(alias).evidence.push(evidence)
          continue
        }
        const registry = registryAlias(range)
        const name = linked ? target.name : (registry ?? alias)
        index.registerAlias(alias, name)
        const candidates = index.named(name).candidates.filter((c) => direct.has(c.bomRef))
        const installedAs = candidates.filter((c) =>
          c.requests?.some((r) => r.name === alias && r.from === (owner === '.' ? '' : owner)),
        )
        const explicit =
          target?.name === name
            ? target
            : installedAs.length === 1
              ? installedAs[0]
              : candidates.length === 1
                ? candidates[0]
                : undefined
        if (explicit) {
          add(explicit, evidence)
          const requested = range.startsWith('npm:')
            ? range.slice(4 + (registry?.length ?? 0)).replace(/^@/, '')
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
      if (reason === 'ambiguous-alias')
        issues.push({
          code: reason,
          origin: evidence.origin,
          detail: `Conflicting alias targets for ${name}.`,
        })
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
    if ((match.nameOnly || match.inferredPath) && evidence.signal !== 'copied') {
      const detail = match.inferredPath
        ? 'The checkout is unknown. Only one nested installation matches the path suffix.'
        : 'The installation is inferred from a single candidate of this name.'
      rows.get(candidate.bomRef)?.uncertainties.push(detail)
      add(candidate, {
        ...evidence,
        reliability: evidence.reliability === 'strong' ? 'moderate' : evidence.reliability,
        detail: `${evidence.detail} ${detail}`,
      })
    } else add(candidate, evidence)
  }

  const observations = []
  for (const { specifier, identity, matchedRef, ...evidence } of modules) {
    const id =
      specifier || evidence.provider === 'sourcemap' || identity
        ? evidence.module
        : normalizeId(evidence.module, project)
    // A selected workspace node_modules may have a different release at the
    // same package-relative path as the root. Prefer the actual lockfile slot.
    const physical =
      identity && index.byLocation.get(posix.join(input.directory, posix.dirname(evidence.origin)))
    let resolved: Match | undefined = physical
      ? { name: physical.name, candidates: [physical] }
      : index.matchNormalized(id, specifier, identity?.name)
    if (!resolved) continue
    if (matchedRef && (!resolved.reason || resolved.reason === 'ambiguous-installation')) {
      const candidate = resolved.candidates.find((c) => c.bomRef === matchedRef)
      if (candidate) resolved = { name: candidate.name, candidates: [candidate] }
    }
    // A concrete path that already contradicts the local comparison
    // must not be reinterpreted using another build input.
    if (evidence.sourceConflict) evidence.signal = 'unbound'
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
    // Test the whole installed name, not just the candidate selected by a
    // possibly stale map path. Missing files must not strengthen a claim.
    const needsSupport =
      input.reviewVersions === true &&
      evidence.signal === 'mapped' &&
      !evidence.matchedSource &&
      index.named(resolved.name).candidates.length > 1
    observations.push({ match: resolved, evidence: { ...evidence, module: id }, needsSupport })
  }
  for (const { match, evidence: record, renderedBy, needsSupport } of corroborate(observations)) {
    if (!needsSupport && !record.reexportOnly && !record.matchingRefs && !record.sourceConflict) {
      noteMatch(match, record)
      continue
    }
    const { reexportOnly, matchingRefs, sourceConflict, ...evidence } = record
    let conflict = sourceConflict
    if (matchingRefs && !match.candidates.some((c) => matchingRefs.includes(c.bomRef))) {
      conflict = `The embedded source for ${evidence.sourceModule ?? evidence.module} matches ${matchingRefs.length} other local files. The installation indicated by ${evidence.module} is not among them.`
    }
    if (conflict) {
      issues.push({ code: 'source-version-conflict', origin: evidence.origin, detail: conflict })
      for (const candidate of match.candidates) rows.get(candidate.bomRef)?.conflicts.push(conflict)
      evidence.signal = 'unbound'
      evidence.reliability = 'weak'
      evidence.detail = conflict
    } else if (reexportOnly && evidence.signal === 'mapped') {
      // Keep the installation match without inferring an implementation.
      evidence.signal = 'facade'
      evidence.reliability = 'weak'
      evidence.detail += ' The embedded module consists only of ESM re-exports.'
    } else if (needsSupport && !match.reason) {
      if (!renderedBy) {
        evidence.signal = 'unbound'
        evidence.reliability = 'weak'
        const detail = `Neither installed bytes nor a unique module contribution in ${evidence.artifact} corroborate the mapped installation of ${evidence.module}.`
        evidence.detail += ` ${detail}`
        issues.push({ code: 'uncorroborated-version', origin: evidence.origin, detail })
      } else if (!evidence.sourceModule) {
        evidence.detail += ` The module contribution in ${renderedBy} supports this installation in the same output.`
      }
    }
    noteMatch(match, evidence)
  }
  const components = [...rows.values()].sort((a, b) => (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0))
  for (const component of components) {
    // Keep the original byte order for stored analyses. A large package
    // can have thousands of modules, so compute each sort key just once.
    if (component.evidence.length > 1) {
      component.evidence = component.evidence
        .map((item) => ({ item, key: JSON.stringify(item) }))
        .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
        .map(({ item }) => item)
    }
    decide(component, closed && issues.length === 0)
  }
  return components
}
