import type {
  CdxBom,
  CdxComponent,
  CdxDependency,
  CdxExternalReference,
  CdxOrganizationalEntity,
  CycloneDxSpecVersion,
  DependencyGraph,
  ResolvedComponent,
} from '../../types/index.js'
import { TOOL_NAME, TOOL_VERSION } from '../../version.generated.js'
import { serializeInventory } from '../build/document.js'
import { type BuildProvenance, componentProvenance, evidenceIndex } from '../build/provenance.js'
import { LICENSE_OBSERVATIONS, serializeObservations, toCycloneDx } from './license.js'
import { OPTIONAL_FOR, optionalParents } from './optional.js'
import { RESOLUTION_NOTES, serializeNotes } from './resolution-notes.js'

export interface BuildBomOptions {
  build?: BuildProvenance
  /** Preserve compact source inventory warnings on re-import. The CLI enables this. */
  includeResolutionNotes?: boolean
  specVersion: CycloneDxSpecVersion
  /** ISO 8601. Injectable so tests produce byte-identical documents. */
  timestamp: string
  /** `urn:uuid:...`. Injectable for the same reason. */
  serialNumber: string
  /**
   * Who made this SBOM, from `.cradle/config.json`. Written into
   * `metadata.manufacturer`, which is what BSI TR-03183-2 §5.2.1 asks for and
   * what CycloneDX provides for it. Absent when the project configured nothing —
   * inventing a creator would be worse than leaving the field out.
   */
  creator?: { name?: string; email?: string }
}

/**
 * Render a resolved dependency graph as a CycloneDX BOM.
 *
 * Two details carry most of the value here. The `dependencies` block records the
 * real edges rather than a flat list — that is what makes this an SBOM instead
 * of a text file. And `metadata.tools` uses the object form; the array form has
 * been deprecated since CycloneDX 1.5 (SPEC.md §5b).
 */
export function buildBom(source: DependencyGraph, options: BuildBomOptions): CdxBom {
  const { graph, entries } = evidenceIndex(source, options.build)
  const optional = optionalParents(graph)
  const components = graph.components.map((item) => {
    const component = toComponent(item, options.specVersion)
    const parents = optional.get(item.bomRef)
    if (parents && parents !== true)
      for (const value of [...parents].sort())
        component.properties?.push({ name: OPTIONAL_FOR, value })
    const row = entries.get(item.bomRef)
    if (row) {
      const info = componentProvenance(row)
      component.properties?.push(
        { name: 'cradle:build:state', value: info.state },
        { name: 'cradle:build:provenance', value: JSON.stringify(info) },
      )
      if (info.locations.length)
        component.evidence = { occurrences: info.locations.map((location) => ({ location })) }
    }
    return component
  })

  // Only refs that actually exist as components may appear in the graph.
  const knownRefs = new Set<string>([graph.root.bomRef, ...components.map((c) => c['bom-ref'])])
  const toolPurl = `pkg:npm/${TOOL_NAME}@${TOOL_VERSION}`
  // The tool itself can be the product or one of its dependencies.
  let toolRef = toolPurl
  for (let n = 1; knownRefs.has(toolRef); n++) toolRef = `${toolPurl}#tool-${n}`
  const dependencies: CdxDependency[] = []
  for (const [ref, dependsOn] of graph.edges) {
    if (!knownRefs.has(ref)) continue
    const filtered = dependsOn.filter((target) => knownRefs.has(target))
    dependencies.push(filtered.length > 0 ? { ref, dependsOn: filtered } : { ref })
  }
  // A leaf still needs an entry, otherwise consumers cannot tell "no dependencies"
  // apart from "not analysed".
  for (const ref of knownRefs) {
    if (!graph.edges.has(ref)) dependencies.push({ ref })
  }
  dependencies.sort((a, b) => a.ref.localeCompare(b.ref))

  const manufacturer = toManufacturer(options.creator)

  const rootComponent: CdxComponent = {
    'bom-ref': graph.root.bomRef,
    type: 'application',
    name: graph.root.name,
    version: graph.root.version,
  }
  if (graph.root.purl !== undefined) rootComponent.purl = graph.root.purl
  if (graph.root.description !== undefined) rootComponent.description = graph.root.description
  if (graph.root.licenses.length > 0)
    rootComponent.licenses = toCycloneDx(graph.root.licenses, options.specVersion)

  return {
    $schema: `http://cyclonedx.org/schema/bom-${options.specVersion}.schema.json`,
    bomFormat: 'CycloneDX',
    specVersion: options.specVersion,
    serialNumber: options.serialNumber,
    version: 1,
    metadata: {
      timestamp: options.timestamp,
      ...(manufacturer === undefined ? {} : { manufacturer }),
      tools: {
        components: [
          {
            'bom-ref': toolRef,
            type: 'application',
            name: TOOL_NAME,
            version: TOOL_VERSION,
            purl: toolPurl,
          },
        ],
      },
      component: rootComponent,
      properties: [
        { name: 'cradle:packageManager', value: graph.packageManager },
        ...(options.build
          ? [
              {
                name: 'cradle:build:inventory',
                value: serializeInventory(options.build),
              },
            ]
          : []),
        ...(options.includeResolutionNotes && graph.notes.length
          ? [{ name: RESOLUTION_NOTES, value: serializeNotes(graph.notes) }]
          : []),
        { name: 'cradle:scope', value: graph.includeDev ? 'all' : 'production' },
      ],
    },
    components,
    dependencies,
  }
}

/** An entity only when there is something real to put in it. */
function toManufacturer(creator: BuildBomOptions['creator']): CdxOrganizationalEntity | undefined {
  if (creator === undefined) return undefined
  const entity: CdxOrganizationalEntity = {}
  if (creator.name !== undefined && creator.name !== '') entity.name = creator.name
  if (creator.email !== undefined && creator.email !== '') {
    entity.contact = [{ email: creator.email }]
  }
  return entity.name === undefined && entity.contact === undefined ? undefined : entity
}

/**
 * The tarball's own filename, which BSI TR-03183-2 §5.2.2 requires under the
 * property name its mapping table defines. Derived from the resolved URL rather
 * than guessed: a component fetched from git or a local path has none, and that
 * is reported rather than filled in.
 */
function tarballFilename(resolvedUrl: string | undefined): string | undefined {
  if (resolvedUrl === undefined) return undefined
  try {
    const path = new URL(resolvedUrl).pathname
    const name = decodeURIComponent(path.slice(path.lastIndexOf('/') + 1))
    if (!name || name.includes('/') || name.includes('\\') || name.includes('\0')) return undefined
    return name
  } catch {
    return undefined
  }
}

function toComponent(
  component: ResolvedComponent,
  specVersion: CycloneDxSpecVersion,
): CdxComponent {
  const out: CdxComponent = {
    'bom-ref': component.bomRef,
    type: 'library',
    name: component.name,
    version: component.version,
    purl: component.purl,
    scope:
      component.kinds.includes('optional') && component.kinds.length === 1
        ? 'optional'
        : 'required',
  }

  if (component.licenses.length > 0) out.licenses = toCycloneDx(component.licenses, specVersion)
  if (component.hashes.length > 0) out.hashes = component.hashes

  if (component.resolvedUrl !== undefined) {
    // The integrity hash covers the tarball, so it belongs on the distribution
    // reference as well as on the component itself (SPEC.md §5a).
    const reference: CdxExternalReference = { url: component.resolvedUrl, type: 'distribution' }
    if (component.hashes.length > 0) reference.hashes = component.hashes
    out.externalReferences = [reference]
  }

  const properties = [
    { name: 'cradle:relationship', value: component.direct ? 'direct' : 'transitive' },
    { name: 'cradle:location', value: component.location },
  ]
  const filename = tarballFilename(component.resolvedUrl)
  if (filename !== undefined) properties.push({ name: 'bsi:component:filename', value: filename })
  if (component.workspace) properties.push({ name: 'cradle:workspace', value: 'true' })
  for (const ref of component.devDependencies ?? []) {
    properties.push({ name: 'cradle:devDependency', value: ref })
  }
  if (component.dev) properties.push({ name: 'cradle:dev', value: 'true' })
  if (component.licenseUnknown) properties.push({ name: 'cradle:licenseUnknown', value: 'true' })
  if (component.licenseObservations?.length)
    properties.push({
      name: LICENSE_OBSERVATIONS,
      value: serializeObservations(component),
    })
  out.properties = properties

  return out
}
