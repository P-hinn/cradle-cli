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
import { parseJson } from '../json.js'
import { unversionedWorkspace } from '../resolve/graph.js'
import { isText } from '../validation.js'
import { readHexHash } from './hash.js'
import { LICENSE_EXPRESSION, LICENSE_OBSERVATIONS, readObservations } from './license.js'
import { OPTIONAL_FOR, restoreOptionalParents } from './optional.js'
import { canonicalNpmPrefix, exactNpmPurl, parseNpmPurl } from './purl.js'
import { objectList } from './read-objects.js'
import { fromSpdx } from './read-spdx.js'
import { appendReportedNotes, invalidNotes, RESOLUTION_NOTES } from './resolution-notes.js'
import { SPDX_LICENSE_IDS } from './spdx-ids.generated.js'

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
  scope?: unknown
  type?: unknown
  components?: CdxComponentLike[]
  name?: unknown
  group?: unknown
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
  return inspectSbom(raw, options).graph
}

/** Reuse the parsed source for format-specific evidence that the graph does not carry. */
export function inspectSbom(raw: string, options: ReadSbomOptions) {
  const doc = parse(raw, options.path, true)
  const inventory: CdxDocument = 'spdxVersion' in doc ? fromSpdx(doc, options.path) : doc
  return { doc, inventory, graph: readDocument(inventory, options) }
}

function identifiers(source: CdxComponentLike, path: string) {
  const { 'bom-ref': ref, purl } = source
  if ((ref !== undefined && !isText(ref)) || (purl !== undefined && !isText(purl))) {
    throw new CradleError(
      `Invalid component reference or package URL in ${path}`,
      'Use non-empty text for each identifier, or omit it.',
    )
  }
  return { ref, purl }
}

function npmIdentity(source: CdxComponentLike, purl: string, path: string) {
  let identity: ReturnType<typeof parseNpmPurl>
  try {
    identity = parseNpmPurl(purl)
  } catch (cause) {
    throw new CradleError(`Invalid npm purl in ${path}: ${purl}`, 'Check the package URL.', {
      cause,
    })
  }
  const name = identity.namespace ? `${identity.namespace}/${identity.name}` : identity.name
  // Suppliers can split a scope and a bare name. A group can also be the
  // supplier's organisation, so only an npm-style scope asserts a namespace.
  const group = typeof source.group === 'string' ? source.group.trim() : ''
  const version = typeof source.version === 'string' ? source.version : ''
  if (
    (source.group !== undefined && typeof source.group !== 'string') ||
    (group.startsWith('@') && group !== identity.namespace) ||
    (source.version !== undefined && typeof source.version !== 'string') ||
    /[\s\p{Cc}]/u.test(version) ||
    (source.name !== undefined && source.name !== name && source.name !== identity.name) ||
    (version && identity.version && version !== identity.version)
  ) {
    throw new CradleError(
      `Conflicting npm identity in ${path}: ${purl}`,
      'Check the component name, scope and version against the package URL.',
    )
  }
  return { name, version: version || identity.version || '', identity }
}

function isNpm(purl: string) {
  return canonicalNpmPrefix(purl.trimStart()).startsWith('pkg:npm/')
}

function readDocument(document: CdxDocument, options: ReadSbomOptions): DependencyGraph {
  const notes: ResolveNote[] = []

  const rootSource = document.metadata?.component
  if (!rootSource || !isText(rootSource.name)) {
    throw new CradleError(
      `${options.path} has no metadata.component`,
      'A CycloneDX document has to say what it describes. cradle cannot report on a ' +
        'document that does not name its own product.',
    )
  }

  const metaProperties = propertyMap(document.metadata?.properties)
  const { ref, purl: rootPurl } = identifiers(rootSource, options.path)
  if (rootSource.version !== undefined && typeof rootSource.version !== 'string')
    throw new CradleError(
      `Invalid product identity in ${options.path}`,
      'Supply a text version or omit it.',
    )
  const product =
    rootPurl && isNpm(rootPurl) ? npmIdentity(rootSource, rootPurl, options.path) : undefined
  // Keep the v1 graph fallback separate from any release claim.
  const productVersion = product?.version || rootSource.version
  const root: RootComponent = {
    bomRef: ref ?? rootSource.name,
    name: product?.name ?? rootSource.name,
    version: productVersion ?? '0.0.0',
    licenses: readLicenses(rootSource.licenses, rootSource.name),
  }
  if (productVersion === undefined) root.versionMissing = true
  if (rootPurl) root.purl = product?.identity.toString() ?? rootPurl
  if (typeof rootSource.description === 'string') root.description = rootSource.description

  const components: ResolvedComponent[] = []
  /** bom-ref of every component we kept, so edges can be filtered to them. */
  const kept = new Set<string>([root.bomRef])
  const optional = new Map<string, Set<string>>()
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
    const { purl, ref } = identifiers(source, options.path)
    const bomRef = ref ?? purl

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
    if (!isNpm(purl)) {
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
    const release = npmIdentity(source, purl, options.path)
    name = release.name
    version = release.version
    const properties = propertyMap(source.properties)
    const workspace = properties.get('cradle:workspace') === 'true'
    if (!name || (!version && !workspace) || !bomRef) {
      notes.push({
        kind: 'unidentified-component',
        subject: describe(name, version, purl),
        message: 'The SBOM lists this component without a name or a version.',
        hint: 'Advisories are matched on name and version, so this one cannot be checked.',
      })
      continue
    }

    const licenses = readLicenses(source.licenses, name)
    const observations = properties.get(LICENSE_OBSERVATIONS)
    if (!version) notes.push(unversionedWorkspace(name))
    const component: ResolvedComponent = {
      bomRef,
      name,
      version,
      // Rebuilt rather than trusted: a hand-written purl is the field most
      // likely to be subtly wrong, and every later match depends on it.
      purl: exactNpmPurl(name, version),
      location: properties.get('cradle:location') ?? `sbom:${name}`,
      licenses,
      licenseUnknown: licenses.length === 0,
      ...(observations !== undefined
        ? {
            licenseObservations: readObservations(
              observations,
              name,
              licenses.length > 0 || properties.get('cradle:licenseUnknown') === 'false',
            ),
          }
        : {}),
      hashes: readHashes(source.hashes),
      // Absent in a foreign SBOM; derived from the dependency graph below.
      direct: properties.get('cradle:relationship') === 'direct',
      dev: properties.get('cradle:dev') === 'true',
      workspace,
      kinds: source.scope === 'optional' ? ['optional'] : [],
    }
    // Both annotations may repeat, unlike the scalar properties above.
    for (const property of source.properties ?? []) {
      if (property.name === OPTIONAL_FOR && isText(property.value)) {
        const parents = optional.get(bomRef) ?? new Set<string>()
        parents.add(property.value)
        optional.set(bomRef, parents)
      } else if (
        component.workspace &&
        property.name === 'cradle:devDependency' &&
        isText(property.value)
      ) {
        component.devDependencies ??= []
        component.devDependencies.push(property.value)
      }
    }
    const distribution = objectList(source.externalReferences, 'externalReferences').find(
      (reference) => reference.type === 'distribution' && typeof reference.url === 'string',
    )
    if (distribution !== undefined) component.resolvedUrl = distribution.url as string

    components.push(component)
    kept.add(bomRef)
  }

  const edges = readEdges(document.dependencies, kept, declared, notes)
  appendReportedNotes(notes, metaProperties.get(RESOLUTION_NOTES))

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

  restoreOptionalParents(components, edges, optional)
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

function parse(raw: string, path: string, allowSpdx: boolean): Record<string, unknown> {
  let parsed: unknown
  try {
    parsed = parseJson(raw, path)
  } catch (cause) {
    if (cause instanceof CradleError) throw cause
    throw new CradleError(`${path} is not valid JSON`, 'Supply CycloneDX or SPDX 2.3 JSON.', {
      cause,
    })
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new CradleError(`${path} is not a CycloneDX document`, 'Expected a JSON object.')
  }

  const document = parsed as Record<string, unknown>
  if ('spdxVersion' in document && document.bomFormat === 'CycloneDX')
    throw new CradleError(
      `${path} declares both CycloneDX and SPDX`,
      'Supply one inventory in a single format.',
    )
  if (!(allowSpdx && 'spdxVersion' in document) && document.bomFormat !== 'CycloneDX') {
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

// CycloneDX allows repeated property names. Only the single-valued
// fields that affect our graph need one consistent value.
const scalarFields = new Map<string, readonly string[] | null>([
  ['cradle:scope', ['all', 'production']],
  ['cradle:packageManager', null],
  ['cradle:dev', ['true', 'false']],
  ['cradle:workspace', ['true', 'false']],
  ['cradle:relationship', ['direct', 'transitive']],
  ['cradle:location', null],
  [LICENSE_EXPRESSION, ['true', 'false']],
  [LICENSE_OBSERVATIONS, null],
  ['cradle:licenseUnknown', ['true', 'false']],
])

function propertyMap(
  properties: { name?: unknown; value?: unknown }[] | undefined,
): Map<string, string> {
  const map = new Map<string, string>()
  for (const { name, value } of objectList(properties, 'properties')) {
    if (typeof name !== 'string') continue
    if (name === RESOLUTION_NOTES) {
      if (map.has(name) || typeof value !== 'string') throw invalidNotes()
      map.set(name, value)
      continue
    }
    const allowed = scalarFields.get(name)
    if (allowed === undefined) continue
    if (
      typeof value !== 'string' ||
      (allowed && !allowed.includes(value)) ||
      (map.has(name) && map.get(name) !== value)
    )
      throw new CradleError(
        `Invalid or conflicting ${name} properties`,
        allowed
          ? `Supply a single value from ${allowed.join(', ')}.`
          : 'Supply one consistent text value.',
      )
    map.set(name, value)
  }
  return map
}

function readLicenses(choices: CdxLicenseChoice[] | undefined, owner: string): ResolvedLicense[] {
  const licenses: ResolvedLicense[] = []
  for (const choice of objectList(choices, 'licenses')) {
    const expression = isText(choice.expression) ? choice.expression : undefined
    const id = isText(choice.license?.id) ? choice.license.id : undefined
    const name = isText(choice.license?.name) ? choice.license.name : undefined
    const label = expression ?? id ?? name
    if (!label) continue
    if ((id && id !== label) || (name && name !== label))
      throw new CradleError(
        `Conflicting license fields for ${owner}`,
        'Use one expression, license ID or license name per entry.',
      )
    const properties = choice.license?.properties
    if (
      expression ||
      (name && properties && propertyMap(properties).get(LICENSE_EXPRESSION) === 'true')
    )
      licenses.push({ kind: 'expression', expression: label })
    else if (id && SPDX_LICENSE_IDS.has(id)) licenses.push({ kind: 'id', id })
    // Keep an unfamiliar identifier visible, including in policy checks,
    // without asserting that it belongs to the supported CycloneDX enum.
    else licenses.push({ kind: 'name', name: label })
  }
  return licenses
}

function readHashes(
  hashes: { alg?: unknown; content?: unknown }[] | undefined,
): ResolvedComponent['hashes'] {
  const read: ResolvedComponent['hashes'] = []
  for (const hash of objectList(hashes, 'hashes')) {
    const valid = readHexHash(hash.alg, hash.content)
    if (valid) read.push(valid)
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
    if (!isText(entry.ref) || (entry.dependsOn !== undefined && !Array.isArray(entry.dependsOn))) {
      throw new CradleError(
        'Malformed SBOM dependency reference.',
        'Expected a ref and an optional dependsOn array.',
      )
    }
    if (!declared.has(entry.ref)) missing.add(entry.ref)
    const targets = edges.get(entry.ref) ?? new Set<string>()
    for (const target of entry.dependsOn ?? []) {
      if (!isText(target))
        throw new CradleError(
          'Malformed SBOM dependency reference.',
          'Expected a string in dependsOn.',
        )
      if (!declared.has(target)) missing.add(target)
      else if (kept.has(entry.ref) && kept.has(target)) targets.add(target)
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
