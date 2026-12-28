import type {
  DependencyGraph,
  DependencyKind,
  PackageManager,
  ResolvedComponent,
  ResolvedLicense,
  ResolveNote,
  RootComponent,
} from '../../types/index.js'
import { CradleError } from '../errors.js'
import { assignBomRefs } from '../sbom/bomref.js'
import { parseIntegrity } from '../sbom/hash.js'
import { normalizeLicense } from '../sbom/license.js'
import { exactNpmPurl, fitsNpmPurl } from '../sbom/purl.js'

/**
 * What every lockfile parser produces, before the shared machinery turns it into
 * a graph. Keeping this common means prod/dev classification, bom-ref assignment
 * and component construction are written once and behave identically for npm,
 * pnpm and both Yarns.
 */
export interface RawPackage {
  /** Unique within one lockfile. Usually `name@version`. */
  key: string
  name: string
  version: string
  /** Subresource Integrity string, where the lockfile carries a real one. */
  integrity?: string
  resolvedUrl?: string
  /** Dependency name -> the key of the package it resolves to. */
  dependencies: Map<string, string>
  /** Workspace development-only edges, kept separate even for a shared target. */
  devDependencies?: Map<string, string>
  /** Names among `dependencies` that are peer edges. */
  peers?: Set<string>
  /** Names among `dependencies` that are optional edges. */
  optional?: Set<string>
  workspace?: boolean
  /** Validated workspace or local directory manifest. An installed copy takes precedence. */
  memberManifest?: RootManifest
  /** Multiple pnpm snapshots for this release require distinct store entries. */
  peerSnapshot?: true
  /** Path from the project root to this package's directory, for reading its licence. */
  location?: string
  /** Installation links to a file: dependency at its real location. */
  localLinks?: string[]
  /** Directory used to create a local copy or linked by Yarn as a portal. */
  localDirectory?: string
  installationFiles?: NonNullable<ResolvedComponent['installationFiles']>
  /** Resolution problems specific to this node, reported only when it is in scope. */
  notes?: ResolveNote[]
}

export interface RootManifest {
  name?: string
  version?: string
  description?: string
  private?: boolean
  workspaces?: string[] | { packages?: string[] }
  license?: unknown
  licenses?: unknown
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
}

export interface BuildGraphInput {
  packageManager: PackageManager
  projectDir: string
  manifest: RootManifest
  packages: Map<string, RawPackage>
  /** Keep the original declarations until these pnpm snapshots are merged. */
  expandedSnapshots?: ReadonlyMap<string, string>
  /** Keys the root's production dependencies resolve to. */
  rootProd: Map<string, string>
  /** Keys the root's development dependencies resolve to. */
  rootDev: Map<string, string>
  /**
   * Names among `rootProd` that were declared as optional. They belong to the
   * production scope - npm installs them when the platform allows - but calling
   * them plain production edges loses the one thing that distinguishes them, and
   * CycloneDX has a `scope: optional` to carry it.
   */
  rootOptional?: ReadonlySet<string>
  /** Materialized root peer dependencies in the production graph. */
  rootPeers?: ReadonlySet<string>
  includeDev: boolean
  /** Licences read from disk, keyed by package key. Empty when none were found. */
  licenses?: ReadonlyMap<string, ResolvedLicense[]>
  /** Shapes the parser could not represent faithfully; see ResolveNote. */
  notes?: ResolveNote[]
}

/**
 * Turn a parsed lockfile into a dependency graph.
 *
 * The interesting part is prod/dev classification. npm records it in the
 * lockfile; pnpm records it per importer; neither Yarn records it at all. So it
 * is derived the same way for everyone: walk from the root's production
 * dependencies, then from its development ones, and call a package "dev" only
 * when nothing in the production walk reached it.
 */
export function buildGraph(input: BuildGraphInput): DependencyGraph {
  const prodReachable = reachable(input.packages, input.rootProd.values())
  const devRoots = [...input.rootDev.values()]
  for (const pkg of input.packages.values()) {
    if (!pkg.workspace || !pkg.devDependencies) continue
    for (const key of pkg.devDependencies.values()) devRoots.push(key)
  }
  const devReachable = input.includeDev ? reachable(input.packages, devRoots) : new Set<string>()

  const included = new Map<string, RawPackage>()
  let needDeclarations = !!input.rootOptional?.size
  for (const [key, pkg] of input.packages) {
    if (!prodReachable.has(key) && !devReachable.has(key) && pkg.workspace !== true) continue
    if (!fitsNpmPurl(pkg.name, pkg.version))
      throw new CradleError(
        `Invalid npm identity at ${JSON.stringify(pkg.location ?? pkg.key)}.`,
        'Check the package name, scope and version in the lockfile and workspace manifests.',
      )
    if (pkg.workspace || pkg.optional?.size) needDeclarations = true
    included.set(key, pkg)
  }

  const bomRefs = assignBomRefs(
    [...included.values()].map((pkg) => ({
      location: pkg.location ?? pkg.key,
      name: pkg.name,
      version: pkg.version,
    })),
  )
  const root = buildRoot(input.manifest)
  const rootRef = root.bomRef
  // A published copy of the product may itself be installed. Preserve the
  // product ref and disambiguate its dependency just like any duplicate.
  for (const [location, ref] of bomRefs) {
    if (ref === rootRef) bomRefs.set(location, `${ref}#${location}`)
  }
  const refFor = (pkg: RawPackage): string | undefined => bomRefs.get(pkg.location ?? pkg.key)
  const directKeys = new Set<string>([
    ...input.rootProd.values(),
    ...(input.includeDev ? input.rootDev.values() : []),
  ])
  // A workspace package's own dependencies are declared by this product too.
  for (const pkg of included.values()) {
    if (pkg.workspace !== true) continue
    for (const key of pkg.dependencies.values()) directKeys.add(key)
    if (input.includeDev && pkg.devDependencies) {
      for (const key of pkg.devDependencies.values()) directKeys.add(key)
    }
  }

  const kinds = new Map<string, Set<DependencyKind>>()
  const declarations = new Map<string, NonNullable<ResolvedComponent['incomingKinds']>>()
  function recordKind(key: string, from: string, kind: DependencyKind) {
    addKind(kinds, key, kind)
    if (!needDeclarations) return
    const records = declarations.get(key) ?? []
    records.push({ from, kind })
    declarations.set(key, records)
  }
  const edges = new Map<string, string[]>()
  const devEdges = new Map<string, string[]>()
  // npm has physical installation paths. For logical package keys, retain
  // the requesting edge when aliases or multiple direct copies make the
  // target ambiguous. A synthetic workspace root is not a declaration.
  const repeatedNames = new Set<string>()
  if (input.packageManager !== 'npm') {
    const seen = new Set<string>()
    for (const key of directKeys) {
      const pkg = included.get(key)
      if (!pkg) continue
      if (seen.has(pkg.name)) repeatedNames.add(pkg.name)
      seen.add(pkg.name)
    }
  }
  const requests = new Map<string, NonNullable<ResolvedComponent['requests']>>()
  function recordRequest(
    name: string,
    target: RawPackage | undefined,
    owner?: RawPackage,
    dev = false,
  ) {
    if (
      !target ||
      input.packageManager === 'npm' ||
      (name === target.name &&
        !repeatedNames.has(name) &&
        !(input.packageManager === 'yarn-berry' && target.localDirectory)) ||
      !/^(?:@[\w.-]+\/)?[a-zA-Z0-9_~-][\w.~-]*$/.test(name)
    )
      return
    const list = requests.get(target.key) ?? []
    list.push({ from: owner?.location ?? owner?.key ?? '', name, dev })
    requests.set(target.key, list)
  }

  const rootEdges = new Set<string>()
  for (const [name, key] of [...input.rootProd, ...(input.includeDev ? input.rootDev : [])]) {
    const target = included.get(key)
    const ref = target === undefined ? undefined : refFor(target)
    if (ref === undefined) continue
    recordRequest(name, target, undefined, !input.rootProd.has(name))
    rootEdges.add(ref)
    recordKind(
      key,
      rootRef,
      input.rootOptional?.has(name) === true
        ? 'optional'
        : input.rootPeers?.has(name) === true
          ? 'peer'
          : input.rootProd.has(name)
            ? 'prod'
            : 'dev',
    )
  }
  edges.set(rootRef, [...rootEdges].sort())

  for (const [key, pkg] of included) {
    const from = refFor(pkg)
    if (from === undefined) continue

    const targets = new Set<string>()
    for (const [name, targetKey] of pkg.dependencies) {
      const target = included.get(targetKey)
      const ref = target === undefined ? undefined : refFor(target)
      if (ref === undefined) continue
      recordRequest(name, target, pkg)
      targets.add(ref)
      recordKind(
        targetKey,
        from,
        pkg.peers?.has(name) === true
          ? 'peer'
          : pkg.optional?.has(name) === true
            ? 'optional'
            : pkg.workspace === true
              ? 'workspace'
              : 'prod',
      )
    }
    if (input.includeDev && pkg.workspace && pkg.devDependencies) {
      const dev = []
      for (const [name, targetKey] of pkg.devDependencies) {
        const target = included.get(targetKey)
        recordRequest(name, target, pkg, true)
        const ref = target && refFor(target)
        if (!ref || targets.has(ref)) continue
        targets.add(ref)
        dev.push(ref)
        recordKind(targetKey, from, 'dev')
      }
      if (dev.length) devEdges.set(key, dev.sort())
    }
    edges.set(from, [...targets].sort())
    if (!kinds.has(key) && pkg.workspace === true) addKind(kinds, key, 'workspace')
  }

  const components: ResolvedComponent[] = []
  const notes = [...(input.notes ?? [])]
  for (const [key, pkg] of included) {
    const bomRef = refFor(pkg)
    if (bomRef === undefined) continue

    if (pkg.notes) for (const note of pkg.notes) notes.push(note)
    if (pkg.workspace && !pkg.version) notes.push(unversionedWorkspace(pkg.name))
    const licenses = input.licenses?.get(key) ?? []
    const component: ResolvedComponent = {
      bomRef,
      name: pkg.name,
      version: pkg.version,
      purl: exactNpmPurl(pkg.name, pkg.version),
      location: pkg.location ?? pkg.key,
      licenses,
      licenseUnknown: licenses.length === 0,
      hashes: parseIntegrity(pkg.integrity),
      direct: directKeys.has(key),
      dev: !prodReachable.has(key) && devReachable.has(key),
      workspace: pkg.workspace === true,
      kinds: [...(kinds.get(key) ?? new Set<DependencyKind>())].sort(),
    }
    const dev = devEdges.get(key)
    if (dev) component.devDependencies = dev
    // A single role needs no per-owner index. For pnpm an individual
    // snapshot can still have a different role from its siblings.
    const declared = declarations.get(key)
    if (declared && (component.kinds.length > 1 || input.expandedSnapshots?.has(key)))
      component.incomingKinds = declared
    if (pkg.resolvedUrl !== undefined) component.resolvedUrl = pkg.resolvedUrl
    if (pkg.localLinks) component.localLinks = pkg.localLinks
    if (pkg.localDirectory) component.localDirectory = pkg.localDirectory
    if (pkg.installationFiles) component.installationFiles = pkg.installationFiles
    const incoming = requests.get(key)
    if (incoming) {
      component.requests = incoming
      const aliases = aliasNames(component)
      if (aliases.length) notes.push(aliasNote(pkg, aliases))
    }
    components.push(component)
  }
  components.sort((a, b) => a.bomRef.localeCompare(b.bomRef))

  return {
    packageManager: input.packageManager,
    projectDir: input.projectDir,
    root,
    components,
    edges,
    includeDev: input.includeDev,
    workspaces: components
      .filter((component) => component.workspace)
      .map((component) => component.name)
      .sort(),
    notes: sortNotes(notes),
  }
}

/** Only publish package-specific notes if traversal actually reaches the package. */
export function addPackageNote(pkg: RawPackage, note: ResolveNote) {
  pkg.notes ??= []
  pkg.notes.push(note)
}

export function aliasNames(pkg: ResolvedComponent) {
  return [
    ...new Set(pkg.requests?.map((edge) => edge.name).filter((name) => name !== pkg.name)),
  ].sort()
}

export function aliasNote(
  pkg: Pick<RawPackage, 'name' | 'version'>,
  aliases: string[],
): ResolveNote {
  return {
    kind: 'aliased-dependency',
    subject: `${pkg.name}@${pkg.version}`,
    message: `${pkg.name} is installed under the ${aliases.length > 1 ? 'names' : 'name'} ${aliases.join(', ')}.`,
    hint: `The SBOM records the published name ${pkg.name}, because advisories are keyed on the published identity.`,
  }
}

export function unversionedWorkspace(name: string): ResolveNote {
  return {
    kind: 'unidentified-component',
    subject: name,
    message: `Workspace ${name} has no version. Its dependencies are retained, but advisory lookup skips the member itself.`,
    hint: 'Provide a workspace version and refresh the lockfile if this member represents a release.',
  }
}

type Requesters = NonNullable<ResolveNote['requiredBy']>

/** Missing edges belong to their issuers. A different installation with
 * the same name elsewhere in the tree cannot resolve or own the problem. */
type MissingKind = 'unresolved-dependency' | 'local-dependency'

export function unresolvedDependency(
  subject: string,
  owner: RawPackage | undefined,
  dev: boolean,
  kind: MissingKind = 'unresolved-dependency',
) {
  return unresolvedFor(subject, [{ location: owner?.location ?? owner?.key ?? '', dev }], kind)
}

export function unresolvedFor(
  subject: string,
  requests: Requesters,
  kind: MissingKind = 'unresolved-dependency',
): ResolveNote {
  const owners = new Map<string, boolean>()
  for (const { location, dev } of requests)
    owners.set(location, dev && owners.get(location) !== false)
  const requiredBy = [...owners]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([location, dev]) => ({ location, dev }))
  const paths = requiredBy.map((r) => r.location || 'package.json')
  if (kind === 'local-dependency')
    return {
      kind,
      subject,
      requiredBy,
      message: `${paths.join(', ')} ${paths.length === 1 ? 'links' : 'link'} to ${subject} outside this workspace.`,
      hint: 'There is no lockfile entry for this link. The package is absent from the SBOM and vulnerability lookup. Review it separately.',
    }
  return {
    kind: 'unresolved-dependency',
    subject,
    requiredBy,
    message: `${paths.join(', ')} ${paths.length === 1 ? 'requires' : 'require'} ${subject} but the lockfile does not resolve that dependency.`,
    hint: 'This dependency is missing from the SBOM and vulnerability lookup. Update the lockfile and scan again.',
  }
}

/**
 * Deterministic order, and one note per subject and kind. A parser that walks the
 * same package twice would otherwise report it twice, which reads like two
 * problems.
 */
function sortNotes(notes: readonly ResolveNote[]): ResolveNote[] {
  const unique = new Map<string, ResolveNote>()
  const missing = new Map<string, Requesters>()
  const affected = new Map<string, Set<string>>()
  for (const note of notes) {
    const key = `${note.kind}\u0000${note.subject}`
    if (note.requiredBy) {
      const requests = missing.get(key) ?? []
      for (const request of note.requiredBy) requests.push(request)
      missing.set(key, requests)
    }
    // Keep an unlocated warning when a parser could not determine the
    // requester at all, e.g. a missing workspace manifest.
    if (note.locations) {
      const locations = affected.get(key) ?? new Set<string>()
      for (const location of note.locations) locations.add(location)
      affected.set(key, locations)
    }
    if (!unique.has(key) || (!note.requiredBy && !note.locations)) unique.set(key, note)
  }
  for (const [key, locations] of affected) {
    const note = unique.get(key)
    if (note?.locations) unique.set(key, { ...note, locations: [...locations].sort() })
  }
  for (const [key, requests] of missing) {
    const note = unique.get(key)
    if (
      note?.requiredBy &&
      requests.length > 1 &&
      (note.kind === 'unresolved-dependency' || note.kind === 'local-dependency')
    )
      unique.set(key, unresolvedFor(note.subject, requests, note.kind))
  }
  return [...unique.values()].sort(
    (a, b) => a.kind.localeCompare(b.kind) || a.subject.localeCompare(b.subject),
  )
}

function addKind(kinds: Map<string, Set<DependencyKind>>, key: string, kind: DependencyKind): void {
  const set = kinds.get(key)
  if (set === undefined) kinds.set(key, new Set([kind]))
  else set.add(kind)
}

/** Every package reachable from these entry points. */
function reachable(packages: Map<string, RawPackage>, roots: Iterable<string>): Set<string> {
  const seen = new Set<string>()
  const queue = [...roots]
  for (const key of queue) {
    if (seen.has(key)) continue
    seen.add(key)
    const pkg = packages.get(key)
    if (pkg === undefined) continue
    for (const next of pkg.dependencies.values()) {
      if (!seen.has(next)) queue.push(next)
    }
  }
  return seen
}

function buildRoot(manifest: RootManifest): RootComponent {
  const name = manifest.name
  if (!name?.trim()) {
    throw new CradleError(
      'The project package.json has no "name" field',
      'Set a non-empty project name.',
    )
  }
  const version = manifest.version ?? ''
  if (
    /[\p{Cc}\p{Cs}]/u.test(name) ||
    /[\p{Cc}\p{Cs}]/u.test(version) ||
    (version && !version.trim())
  )
    throw new CradleError(
      'Invalid project identity in package.json.',
      'Use readable text for the project name and version or omit the version.',
    )
  // An application can have a descriptive label without being an npm release.
  const purl = fitsNpmPurl(name, version) ? exactNpmPurl(name, version) : undefined
  const bomRef = !version
    ? `root:${name}`
    : (purl ?? `root:${encodeURIComponent(name)}@${encodeURIComponent(version)}`)
  const root: RootComponent = {
    bomRef,
    name,
    version: manifest.version ?? '0.0.0',
    licenses: normalizeLicense(manifest),
  }
  if (manifest.version === undefined) root.versionMissing = true
  if (manifest.private !== true && purl) root.purl = purl
  if (typeof manifest.description === 'string') root.description = manifest.description
  return root
}
