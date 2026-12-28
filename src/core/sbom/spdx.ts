import type { DependencyGraph, ResolvedComponent, ResolvedLicense } from '../../types/index.js'
import { TOOL_NAME, TOOL_VERSION } from '../../version.generated.js'
import { serializeInventory } from '../build/document.js'
import { type BuildProvenance, componentProvenance, evidenceIndex } from '../build/provenance.js'
import { LICENSE_OBSERVATIONS, serializeObservations } from './license.js'
import { OPTIONAL_COMMENT, optionalParents, standaloneOptionals } from './optional.js'
import { RESOLUTION_NOTES, serializeNotes } from './resolution-notes.js'

/**
 * SPDX 2.3 (JSON) from the same graph the CycloneDX output comes from.
 *
 * Neither format is the "real" one: CRA Annex I Part II(1) names no format, and
 * both SPDX and CycloneDX satisfy "commonly used and machine-readable"
 * (SPEC.md §3.3). SPDX exists here because some customers and procurement
 * processes ask for it by name, not because it says anything CycloneDX does not.
 *
 * **Version 2.3, not 3.0.** 2.3 is what tooling consumes today and what an
 * `SPDX-2.3` request means. Note that BSI TR-03183-2 v2.1.0 §4 sets its SPDX
 * floor at **3.0.1**, so an SPDX 2.3 file does not satisfy that guideline's
 * format requirement — its CycloneDX 1.6 output does. `--profile bsi-tr-03183`
 * checks the CycloneDX document for exactly that reason.
 */

/** Only the subset cradle emits, typed strictly rather than as a bag. */
export interface SpdxDocument {
  spdxVersion: 'SPDX-2.3'
  dataLicense: 'CC0-1.0'
  SPDXID: 'SPDXRef-DOCUMENT'
  name: string
  comment?: string
  documentNamespace: string
  creationInfo: {
    created: string
    creators: string[]
  }
  packages: SpdxPackage[]
  relationships: SpdxRelationship[]
  documentDescribes: string[]
}

export interface SpdxPackage {
  SPDXID: string
  name: string
  versionInfo?: string
  downloadLocation: string
  filesAnalyzed: false
  licenseConcluded: string
  licenseDeclared: string
  copyrightText: string
  comment?: string
  licenseComments?: string
  supplier?: string
  checksums?: { algorithm: string; checksumValue: string }[]
  externalRefs?: {
    referenceCategory: 'PACKAGE-MANAGER' | 'SECURITY' | 'OTHER'
    referenceType: string
    referenceLocator: string
  }[]
}

export interface SpdxRelationship {
  spdxElementId: string
  relationshipType: 'DESCRIBES' | 'DEPENDS_ON' | 'DEV_DEPENDENCY_OF'
  relatedSpdxElement: string
  comment?: string
}

export interface BuildSpdxOptions {
  build?: BuildProvenance
  /** Preserve compact source inventory warnings on re-import. The CLI enables this. */
  includeResolutionNotes?: boolean
  /** ISO 8601. Shared with the CycloneDX document so the two describe one scan. */
  timestamp: string
  /** A document namespace must be unique per document; derived from the serial number. */
  serialNumber: string
  creator?: { name?: string; email?: string }
}

/**
 * SPDX says NOASSERTION where a field is unknown, and it means it: the spec
 * distinguishes "no assertion is being made" from an empty string, and a
 * consumer is entitled to treat the two differently. Every unknown field here
 * gets NOASSERTION rather than being omitted or blanked.
 */
const NOASSERTION = 'NOASSERTION'

export function buildSpdx(source: DependencyGraph, options: BuildSpdxOptions): SpdxDocument {
  const { graph, entries } = evidenceIndex(source, options.build)
  const { ids, assign } = spdxIds()
  const rootId = assign(graph.root)

  const packages: SpdxPackage[] = [
    {
      SPDXID: rootId,
      name: graph.root.name,
      ...(graph.root.version === '' ? {} : { versionInfo: graph.root.version }),
      downloadLocation: NOASSERTION,
      filesAnalyzed: false,
      licenseConcluded: NOASSERTION,
      ...licenseFields(graph.root.licenses),
      copyrightText: NOASSERTION,
      ...(graph.root.purl === undefined
        ? {}
        : {
            externalRefs: [
              {
                referenceCategory: 'PACKAGE-MANAGER' as const,
                referenceType: 'purl',
                referenceLocator: graph.root.purl,
              },
            ],
          }),
    },
  ]

  if (options.build && packages[0])
    packages[0].comment = `cradle:build:inventory=${serializeInventory(options.build)}`
  if (options.includeResolutionNotes && graph.notes.length && packages[0]) {
    const note = `${RESOLUTION_NOTES}=${serializeNotes(graph.notes)}`
    packages[0].comment = [packages[0].comment, note].filter(Boolean).join('\n')
  }
  const optional = optionalParents(graph)
  const standalone = standaloneOptionals(graph, optional)
  const development = new Map<string, Set<string>>()
  for (const component of graph.components) {
    const id = assign(component)
    if (component.devDependencies?.length)
      development.set(component.bomRef, new Set(component.devDependencies))
    const pkg = toPackage(component, id, standalone.has(component.bomRef))
    const row = entries.get(component.bomRef)
    if (row)
      pkg.comment = [
        pkg.comment,
        `cradle:build:provenance=${JSON.stringify(componentProvenance(row))}`,
      ]
        .filter(Boolean)
        .join('\n')
    packages.push(pkg)
  }

  const relationships: SpdxRelationship[] = [
    {
      spdxElementId: 'SPDXRef-DOCUMENT',
      relationshipType: 'DESCRIBES',
      relatedSpdxElement: rootId,
    },
  ]
  for (const [from, targets] of graph.edges) {
    const fromId = ids.get(from)
    if (fromId === undefined) continue
    const tools = development.get(from)
    for (const target of targets) {
      const toId = ids.get(target)
      if (toId === undefined) continue
      const dev = tools?.has(target)
      const parents = optional.get(target)
      const relation: SpdxRelationship = {
        spdxElementId: dev ? toId : fromId,
        relationshipType: dev ? 'DEV_DEPENDENCY_OF' : 'DEPENDS_ON',
        relatedSpdxElement: dev ? fromId : toId,
      }
      // Keep v1's outgoing DEPENDS_ON edges and relationship type union.
      if (!dev && (parents === true || parents?.has(from))) relation.comment = OPTIONAL_COMMENT
      relationships.push(relation)
    }
  }
  relationships.sort(
    (a, b) =>
      a.spdxElementId.localeCompare(b.spdxElementId) ||
      a.relatedSpdxElement.localeCompare(b.relatedSpdxElement),
  )

  return {
    spdxVersion: 'SPDX-2.3',
    dataLicense: 'CC0-1.0',
    SPDXID: 'SPDXRef-DOCUMENT',
    name: graph.root.version ? `${graph.root.name}-${graph.root.version}` : graph.root.name,
    // The namespace has to be unique per document. The CycloneDX serialNumber is
    // already a UUID URN for this scan, so reusing it ties the two files to one
    // run rather than inventing a second identity for the same thing.
    comment: `cradle:scope=${graph.includeDev ? 'all' : 'production'};cradle:packageManager=${graph.packageManager}`,
    documentNamespace: `https://cradle.invalid/spdx/${encodeURIComponent(graph.root.name)}/${options.serialNumber}`,
    creationInfo: {
      created: options.timestamp,
      creators: creators(options.creator),
    },
    packages,
    relationships,
    documentDescribes: [rootId],
  }
}

/**
 * Keep the v1 spelling of SPDXIDs, including internal runs of hyphens.
 * Walk back from the end once, even for long runs inside a name.
 */
function spdxIdBase(hint: string) {
  const text = hint.replace(/[^a-zA-Z0-9.-]+/g, '-')
  let start = 0
  let end = text.length
  while (text.charAt(start) === '-') start++
  while (end > start && text.charAt(end - 1) === '-') end--
  return `SPDXRef-Package-${text.slice(start, end)}`
}

/** Multiple installations and different names can yield the same ID.
 * Remember the next suffix for each collision. Always check the global
 * namespace too, as a version like 1.0.0-2 can occupy a suffix directly. */
function spdxIds() {
  const ids = new Map<string, string>()
  // Every assigned ID also acts as a reserved base for future suffixes.
  const next = new Map<string, number>()

  function assign({
    bomRef,
    name,
    version,
  }: Pick<ResolvedComponent, 'bomRef' | 'name' | 'version'>) {
    const base = spdxIdBase(`${name}-${version}`)
    let candidate = base === 'SPDXRef-Package-' ? 'SPDXRef-Package-unnamed' : base
    if (next.has(candidate)) {
      let counter = next.get(base) ?? 2
      do {
        candidate = `${base}-${counter}`
        counter++
      } while (next.has(candidate))
      next.set(base, counter)
    }
    next.set(candidate, 2)
    ids.set(bomRef, candidate)
    return candidate
  }

  return { ids, assign }
}

function toPackage(component: ResolvedComponent, id: string, optional: boolean): SpdxPackage {
  const pkg: SpdxPackage = {
    SPDXID: id,
    name: component.name,
    versionInfo: component.version,
    downloadLocation: component.resolvedUrl ?? NOASSERTION,
    // Even when individual files support provenance, this package record
    // has no complete file inventory or SPDX packageVerificationCode.
    filesAnalyzed: false,
    licenseConcluded: NOASSERTION,
    ...licenseFields(component.licenses),
    copyrightText: NOASSERTION,
  }
  if (!component.version) delete pkg.versionInfo
  if (component.licenseObservations?.length)
    pkg.licenseComments = `${LICENSE_OBSERVATIONS}=${serializeObservations(component)}`

  // Standard comments preserve distinctions the relationship vocabulary loses.
  if (component.direct || component.dev || component.workspace || optional) {
    const flags = []
    if (component.direct) flags.push('direct')
    if (component.dev) flags.push('dev')
    if (component.workspace) flags.push('workspace')
    if (optional) flags.push('optional')
    pkg.comment = `cradle:flags=${flags.join(',')}`
  }
  if (component.hashes.length > 0) {
    pkg.checksums = component.hashes.map((hash) => ({
      // SPDX spells them without the hyphen CycloneDX uses.
      algorithm: hash.alg.replace('-', ''),
      checksumValue: hash.content,
    }))
  }

  pkg.externalRefs = [
    {
      referenceCategory: 'PACKAGE-MANAGER',
      referenceType: 'purl',
      referenceLocator: component.purl,
    },
  ]
  return pkg
}

function licenseFields(licenses: readonly ResolvedLicense[]) {
  if (!licenses.length) return { licenseDeclared: NOASSERTION }
  if (licenses.length === 1 && licenses[0]?.kind === 'id')
    return { licenseDeclared: licenses[0].id }
  const names = licenses.flatMap((license) => (license.kind === 'name' ? [license.name] : []))
  return {
    licenseDeclared: licenseExpression(licenses),
    ...(names.length ? { licenseComments: `cradle:names=${JSON.stringify(names)}` } : {}),
  }
}

/**
 * A single SPDX licence expression, or NOASSERTION.
 *
 * Several licences on one component become an `AND`, which is what SPDX means by
 * a list: all of them apply. A licence cradle could not map onto SPDX is
 * NOASSERTION rather than a `LicenseRef-`, because inventing a reference without
 * the accompanying `hasExtractedLicensingInfos` text would produce a document
 * that validates and misleads.
 */
export function licenseExpression(licenses: readonly ResolvedLicense[]): string {
  const terms = licenses.filter((item) => item.kind !== 'name')
  if (!terms.length) return NOASSERTION
  return terms
    .map((term) => {
      if (term.kind === 'id') return term.id
      // Re-importing a single expression must not grow another pair of
      // parentheses on every export. Group every expression in a conjunction.
      const text = term.expression
      if (terms.length === 1 && text.startsWith('(') && text.endsWith(')')) return text
      return `(${text})`
    })
    .join(' AND ')
}

function creators(creator: BuildSpdxOptions['creator']): string[] {
  const list = [`Tool: ${TOOL_NAME}-${TOOL_VERSION}`]
  if (creator?.email !== undefined && creator.email !== '') {
    list.unshift(`Organization: ${creator.name ?? creator.email} (${creator.email})`)
  } else if (creator?.name !== undefined && creator.name !== '') {
    list.unshift(`Organization: ${creator.name}`)
  }
  return list
}
