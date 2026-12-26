import { PackageURL } from 'packageurl-js'
import type {
  CdxLicenseChoice,
  DependencyGraph,
  PackageManager,
  ResolvedComponent,
  ResolvedLicense,
  ResolveNote,
  RootComponent,
} from '../../types/index.js'
import { CradleError } from '../errors.js'
import { npmPurl } from './purl.js'
import { objectList } from './read-objects.js'
import { fromSpdx } from './read-spdx.js'

/**
 * Read a CycloneDX document back into a dependency graph.
 *
 * Two jobs the lockfile parsers cannot do. A product that has shipped has a
 * frozen tree: the lockfile in the repository has moved on, but the SBOM in the
 * technical documentation is what was placed on the market, and that is what the
 * support period obliges you to keep watching. And a supplier's SBOM is often
 * the only description of their component you will ever have.
 *
 * The graph this produces is deliberately the same shape a lockfile produces, so
 * findings, VEX, the baseline and the report all work on it unchanged. What it
 * cannot carry is marked rather than guessed at: a component from another
 * ecosystem, or one without enough identity to ask OSV about, becomes a note.
 */
export interface ReadSbomOptions {
  /** Used only for the graph's `projectDir`; nothing is read from it. */
  projectDir: string
  /** Shown in messages, so a reader knows which file a note is about. */
  path: string
}

export interface CdxDocument {
  bomFormat?: unknown
  specVersion?: unknown
  metadata?: {
    component?: CdxComponentLike
    properties?: { name?: unknown; value?: unknown }[]
  }
  components?: CdxComponentLike[]
  dependencies?: { ref?: unknown; dependsOn?: unknown }[]
}

export interface CdxComponentLike {
  'bom-ref'?: unknown
  type?: unknown
  components?: CdxComponentLike[]
  name?: unknown
  version?: unknown
  purl?: unknown
  description?: unknown
  licenses?: CdxLicenseChoice[]
  hashes?: { alg?: unknown; content?: unknown }[]
  properties?: { name?: unknown; value?: unknown }[]
  externalReferences?: { url?: unknown; type?: unknown }[]
}

export function readCycloneDx(raw: string, options: ReadSbomOptions): DependencyGraph {
  return readDocument(parse(raw, options.path, false), options)
}

/** Auto-detect the document by its contents, never by its filename. */
export function readSbom(raw: string, options: ReadSbomOptions): DependencyGraph {
  return readDocument(parse(raw, options.path, true), options)
}

function readDocument(document: CdxDocument, options: ReadSbomOptions): DependencyGraph {
  const notes: ResolveNote[] = []

  const rootSource = document.metadata?.component
  if (!rootSource || typeof rootSource.name !== 'string' || !rootSource.name.trim()) {
    throw new CradleError(
      `${options.path} has no metadata.component`,
      'A CycloneDX document has to say what it describes. cradle cannot report on a ' +
        'document that does not name its own product.',
    )
  }

  const metaProperties = propertyMap(document.metadata?.properties)
  const root: RootComponent = {
    bomRef: typeof rootSource['bom-ref'] === 'string' ? rootSource['bom-ref'] : rootSource.name,
    name: rootSource.name,
    version: typeof rootSource.version === 'string' ? rootSource.version : '0.0.0',
    licenses: readLicenses(rootSource.licenses),
  }
  if (typeof rootSource.purl === 'string') root.purl = rootSource.purl
  if (typeof rootSource.description === 'string') root.description = rootSource.description

  const components: ResolvedComponent[] = []
  /** bom-ref of every component we kept, so edges can be filtered to them. */
  const kept = new Set<string>([root.bomRef])
  const declared = new Set(kept)

  const pending: CdxComponentLike[] = []
  function enqueue(items: CdxComponentLike[] | undefined) {
    for (const item of objectList(items, `${options.path} components`)) pending.push(item)
  }
  enqueue(document.components)
  enqueue(rootSource.components)
  for (const source of pending) {
    enqueue(source.components)
    let name = typeof source.name === 'string' ? source.name : undefined
    let version = typeof source.version === 'string' ? source.version : undefined
    const purl = typeof source.purl === 'string' ? source.purl : undefined
    const bomRef = typeof source['bom-ref'] === 'string' ? source['bom-ref'] : purl

    if (bomRef) {
      if (declared.has(bomRef)) {
        throw new CradleError(
          `Duplicate component reference in ${options.path}: ${bomRef}`,
          'Use distinct references for separate installations of a package.',
        )
      }
      declared.add(bomRef)
    }

    // Both advisory sources are keyed on an npm name and version. Anything else
    // is reported rather than dropped: a component count that silently shrank
    // would still look complete.
    if (purl === undefined) {
      notes.push({
        kind: 'unidentified-component',
        subject: describe(name, version, purl),
        message: 'The SBOM lists this component without a package URL.',
        hint:
          'A purl is how a component is matched against advisories. Without one cradle ' +
          'cannot tell which package this is, so it is counted but not checked.',
      })
      continue
    }
    if (!purl.startsWith('pkg:npm/')) {
      notes.push({
        kind: 'non-npm-component',
        subject: describe(name, version, purl),
        message: `The SBOM lists this component as ${purl.split('/')[0]}, not npm.`,
        hint:
          'cradle only knows npm, so it is counted in the SBOM you supplied but not ' +
          'checked against advisories. Scan it with a tool for its ecosystem.',
      })
      continue
    }
    // Suppliers often put the npm scope in group and only the bare name in name.
    // Reject conflicting identifiers instead of querying the wrong package.
    let identity: PackageURL
    try {
      identity = PackageURL.fromString(purl)
    } catch (cause) {
      throw new CradleError(
        `Invalid npm purl in ${options.path}: ${purl}`,
        'Check the package URL.',
        { cause },
      )
    }
    const fullName = identity.namespace ? `${identity.namespace}/${identity.name}` : identity.name
    if (
      (name && name !== fullName && name !== identity.name) ||
      (version && identity.version && version !== identity.version)
    ) {
      throw new CradleError(
        `Conflicting npm identity in ${options.path}: ${purl}`,
        'Check the component name and version against the package URL.',
      )
    }
    name = fullName
    version = version || identity.version
    if (!name || !version || !bomRef) {
      notes.push({
        kind: 'unidentified-component',
        subject: describe(name, version, purl),
        message: 'The SBOM lists this component without a name or a version.',
        hint: 'Advisories are matched on name and version, so this one cannot be checked.',
      })
      continue
    }

    const licenses = readLicenses(source.licenses)
    const properties = propertyMap(source.properties)
    const component: ResolvedComponent = {
      bomRef,
      name,
      version,
      // Rebuilt rather than trusted: a hand-written purl is the field most
      // likely to be subtly wrong, and every later match depends on it.
      purl: npmPurl(name, version),
      location: properties.get('cradle:location') ?? `sbom:${name}`,
      licenses,
      licenseUnknown: licenses.length === 0,
      hashes: readHashes(source.hashes),
      // Absent in a foreign SBOM; derived from the dependency graph below.
      direct: properties.get('cradle:relationship') === 'direct',
      dev: properties.get('cradle:dev') === 'true',
      workspace: properties.get('cradle:workspace') === 'true',
      kinds: [],
    }
    if (component.workspace) {
      const dev = source.properties?.flatMap((prop) =>
        prop.name === 'cradle:devDependency' && typeof prop.value === 'string' ? [prop.value] : [],
      )
      if (dev?.length) component.devDependencies = dev
    }
    const distribution = objectList(source.externalReferences, 'externalReferences').find(
      (reference) => reference.type === 'distribution' && typeof reference.url === 'string',
    )
    if (distribution !== undefined) component.resolvedUrl = distribution.url as string

    components.push(component)
    kept.add(bomRef)
  }

  const edges = readEdges(document.dependencies, kept, declared, notes)

  // A document written by another tool carries no cradle:relationship property,
  // so directness comes from the graph: one hop from the product.
  const direct = new Set(edges.get(root.bomRef) ?? [])
  for (const component of components) {
    if (direct.has(component.bomRef)) component.direct = true
    if (component.devDependencies) {
      const dev = new Set(component.devDependencies)
      component.devDependencies = (edges.get(component.bomRef) ?? []).filter((id) => dev.has(id))
    }
  }

  components.sort((a, b) => a.bomRef.localeCompare(b.bomRef))

  return {
    packageManager: readPackageManager(metaProperties.get('cradle:packageManager')),
    source: { kind: 'sbom', path: options.path },
    projectDir: options.projectDir,
    root,
    components,
    edges,
    includeDev: metaProperties.get('cradle:scope') === 'all',
    workspaces: components
      .filter((component) => component.workspace)
      .map((component) => component.name)
      .sort(),
    notes,
  }
}

function parse(raw: string, path: string, allowSpdx: boolean): CdxDocument {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (cause) {
    throw new CradleError(`${path} is not valid JSON`, 'Supply CycloneDX or SPDX 2.3 JSON.', {
      cause,
    })
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new CradleError(`${path} is not a CycloneDX document`, 'Expected a JSON object.')
  }

  if (allowSpdx && 'spdxVersion' in parsed) return fromSpdx(parsed as Record<string, unknown>, path)
  const document = parsed as CdxDocument
  if (document.bomFormat !== 'CycloneDX') {
    throw new CradleError(
      `${path} does not declare itself as CycloneDX`,
      'Use readSbom for SPDX 2.3 or supply CycloneDX JSON.',
    )
  }
  return document
}

/**
 * Only what the document itself claims. A foreign SBOM says nothing about the
 * package manager, and the graph's `source` is what the output shows in that
 * case — this value is a fallback for the few places that need one, not a claim.
 */
function readPackageManager(value: string | undefined): PackageManager {
  const known: readonly string[] = ['npm', 'pnpm', 'yarn-classic', 'yarn-berry', 'bun']
  return known.includes(value ?? '') ? (value as PackageManager) : 'npm'
}

function propertyMap(
  properties: { name?: unknown; value?: unknown }[] | undefined,
): Map<string, string> {
  const map = new Map<string, string>()
  for (const property of objectList(properties, 'properties')) {
    if (typeof property.name === 'string' && typeof property.value === 'string') {
      map.set(property.name, property.value)
    }
  }
  return map
}

function readLicenses(choices: CdxLicenseChoice[] | undefined): ResolvedLicense[] {
  const licenses: ResolvedLicense[] = []
  for (const choice of objectList(choices, 'licenses')) {
    if (typeof choice.expression === 'string') {
      licenses.push({ kind: 'expression', expression: choice.expression })
    } else if (typeof choice.license?.id === 'string') {
      licenses.push({ kind: 'id', id: choice.license.id })
    } else if (typeof choice.license?.name === 'string') {
      licenses.push({ kind: 'name', name: choice.license.name })
    }
  }
  return licenses
}

const HASH_ALGORITHMS: readonly string[] = ['MD5', 'SHA-1', 'SHA-256', 'SHA-384', 'SHA-512']

function readHashes(
  hashes: { alg?: unknown; content?: unknown }[] | undefined,
): ResolvedComponent['hashes'] {
  const read: ResolvedComponent['hashes'] = []
  for (const hash of objectList(hashes, 'hashes')) {
    if (typeof hash.alg !== 'string' || typeof hash.content !== 'string') continue
    if (!HASH_ALGORITHMS.includes(hash.alg)) continue
    read.push({
      alg: hash.alg as ResolvedComponent['hashes'][number]['alg'],
      content: hash.content,
    })
  }
  return read
}

function readEdges(
  dependencies: { ref?: unknown; dependsOn?: unknown }[] | undefined,
  kept: ReadonlySet<string>,
  declared: ReadonlySet<string>,
  notes: ResolveNote[],
): Map<string, string[]> {
  const edges = new Map<string, Set<string>>()
  const missing = new Set<string>()
  for (const entry of objectList(dependencies, 'dependencies')) {
    if (
      typeof entry.ref !== 'string' ||
      (entry.dependsOn !== undefined && !Array.isArray(entry.dependsOn))
    ) {
      throw new CradleError(
        'Malformed SBOM dependency.',
        'Expected a ref and an optional dependsOn array.',
      )
    }
    const targets = edges.get(entry.ref) ?? new Set<string>()
    for (const target of entry.dependsOn ?? []) {
      if (typeof target !== 'string')
        throw new CradleError(
          'Malformed SBOM dependency reference.',
          'Expected a string in dependsOn.',
        )
      if (!kept.has(entry.ref)) continue
      if (kept.has(target)) targets.add(target)
      else if (!declared.has(target)) missing.add(target)
    }
    if (kept.has(entry.ref)) edges.set(entry.ref, targets)
  }
  for (const ref of missing)
    notes.push({
      kind: 'unresolved-dependency',
      subject: ref,
      message: 'The SBOM references a dependency without a matching component.',
      hint: 'Include the referenced package in the inventory to check it.',
    })
  return new Map([...kept].map((ref) => [ref, [...(edges.get(ref) ?? [])].sort()]))
}

function describe(name?: string, version?: string, purl?: string): string {
  if (name !== undefined && version !== undefined) return `${name}@${version}`
  return name ?? purl ?? '(unnamed component)'
}
