import { CradleError } from '../errors.js'
import { parseJson } from '../json.js'
import { isText } from '../validation.js'
import { LICENSE_OBSERVATIONS, normalizeLicense, toCycloneDx } from './license.js'
import { OPTIONAL_COMMENT, OPTIONAL_FOR } from './optional.js'
import type { CdxComponentLike, CdxDocument } from './read.js'
import { objectList } from './read-objects.js'
import { RESOLUTION_NOTES } from './resolution-notes.js'

type RecordValue = Record<string, unknown>

const HASH_NAMES = new Map([
  ['MD5', 'MD5'],
  ['SHA1', 'SHA-1'],
  ['SHA256', 'SHA-256'],
  ['SHA384', 'SHA-384'],
  ['SHA512', 'SHA-512'],
])

/** Adapt the package-level subset of SPDX to the same reader as CycloneDX.
 * File relationships and external documents are never dereferenced. */
export function fromSpdx(doc: RecordValue, path: string): CdxDocument {
  if (doc.spdxVersion !== 'SPDX-2.3') {
    throw new CradleError(
      `Unsupported SPDX version in ${path}`,
      'Supply SPDX 2.3 or CycloneDX JSON.',
    )
  }
  const documentId = doc.SPDXID === undefined ? 'SPDXRef-DOCUMENT' : doc.SPDXID
  if (!isText(documentId))
    throw new CradleError(`Invalid document SPDXID in ${path}`, 'Supply a non-empty document ID.')
  const packages = new Map<string, CdxComponentLike>()
  const notes = new Map<string, string[]>()
  const prefix = `${RESOLUTION_NOTES}=`
  for (const pkg of objectList(doc.packages, `${path} packages`)) {
    const id = pkg.SPDXID
    if (!isText(id) || id === documentId || packages.has(id)) {
      throw new CradleError(
        `${path} has a missing or duplicate SPDXID`,
        'Each package needs a unique SPDXID.',
      )
    }
    const purls = new Set<string>()
    for (const ref of objectList(pkg.externalRefs, `${id} externalRefs`)) {
      if (ref.referenceType !== 'purl') continue
      if (!isText(ref.referenceLocator))
        throw new CradleError(
          `Invalid package URL for ${id} in ${path}`,
          'Supply a non-empty referenceLocator.',
        )
      purls.add(ref.referenceLocator)
    }
    if (purls.size > 1)
      throw new CradleError(
        `Conflicting package URLs for ${id} in ${path}`,
        'Each package needs one unambiguous identity.',
      )
    const [purl] = purls
    const license = pkg.licenseDeclared
    const component: CdxComponentLike = {
      'bom-ref': id,
      name: pkg.name,
      version: pkg.versionInfo,
      purl,
      licenses:
        license === 'NOASSERTION' || license === 'NONE'
          ? []
          : toCycloneDx(normalizeLicense({ license })),
      hashes: objectList(pkg.checksums, `${id} checksums`).map((hash) => ({
        alg: HASH_NAMES.get(String(hash.algorithm)),
        content: hash.checksumValue,
      })),
    }
    if (
      typeof pkg.licenseComments === 'string' &&
      pkg.licenseComments.startsWith(`${LICENSE_OBSERVATIONS}=`)
    ) {
      component.properties = [
        {
          name: LICENSE_OBSERVATIONS,
          value: pkg.licenseComments.slice(LICENSE_OBSERVATIONS.length + 1),
        },
      ]
    } else if (
      typeof pkg.licenseComments === 'string' &&
      pkg.licenseComments.startsWith('cradle:names=')
    ) {
      try {
        const names: unknown = parseJson(pkg.licenseComments.slice('cradle:names='.length))
        if (Array.isArray(names))
          for (const name of names) {
            if (typeof name === 'string') component.licenses?.push({ license: { name } })
          }
      } catch {
        // Free-form comments need not be machine-readable.
      }
    }
    if (
      typeof pkg.downloadLocation === 'string' &&
      !['NONE', 'NOASSERTION'].includes(pkg.downloadLocation)
    ) {
      component.externalReferences = [{ type: 'distribution', url: pkg.downloadLocation }]
    }
    if (typeof pkg.comment === 'string' && pkg.comment.includes('cradle:')) {
      let optional: boolean | undefined
      for (const line of pkg.comment.split(/\r?\n/)) {
        if (line.startsWith('cradle:flags=')) {
          const flags = new Set(
            line
              .slice('cradle:flags='.length)
              .split(',')
              .map((s) => s.trim()),
          )
          if (optional !== undefined && optional !== flags.has('optional'))
            throw new CradleError(
              `Conflicting optional flags for ${id} in ${path}`,
              'Use one consistent set of Cradle package flags.',
            )
          optional = flags.has('optional')
          if (optional) component.scope = 'optional'
          component.properties ??= []
          component.properties.push(
            { name: 'cradle:relationship', value: flags.has('direct') ? 'direct' : 'transitive' },
            { name: 'cradle:dev', value: String(flags.has('dev')) },
            { name: 'cradle:workspace', value: String(flags.has('workspace')) },
          )
        } else if (line.startsWith(prefix)) {
          const entries = notes.get(id) ?? []
          entries.push(line.slice(prefix.length))
          notes.set(id, entries)
        }
      }
    }
    packages.set(id, component)
  }

  const roots = new Set<string>()
  const edges = new Map<string, Set<string>>()
  if (
    doc.documentDescribes !== undefined &&
    (!Array.isArray(doc.documentDescribes) || !doc.documentDescribes.every(isText))
  ) {
    throw new CradleError(
      `Invalid documentDescribes in ${path}`,
      'Expected an array of package IDs.',
    )
  }
  for (const id of doc.documentDescribes ?? []) roots.add(id)
  for (const rel of objectList(doc.relationships, `${path} relationships`)) {
    const from = rel.spdxElementId
    const to = rel.relatedSpdxElement
    const kind = rel.relationshipType
    if (!isText(from) || !isText(to) || !isText(kind)) {
      throw new CradleError(
        `Malformed relationship in ${path}`,
        'Check the SPDX relationship type and both element IDs.',
      )
    }
    if (from === documentId && kind === 'DESCRIBES') roots.add(to)
    if (to === documentId && kind === 'DESCRIBED_BY') roots.add(from)
    const inverse = [
      'DEPENDENCY_OF',
      'RUNTIME_DEPENDENCY_OF',
      'DEV_DEPENDENCY_OF',
      'OPTIONAL_DEPENDENCY_OF',
      'BUILD_DEPENDENCY_OF',
      'TEST_DEPENDENCY_OF',
    ].includes(kind)
    if (!inverse && kind !== 'DEPENDS_ON') continue
    if (kind === 'DEV_DEPENDENCY_OF') {
      const owner = packages.get(to)
      if (owner) {
        owner.properties ??= []
        owner.properties.push({ name: 'cradle:devDependency', value: from })
      }
    }
    const parent = inverse ? to : from
    if (
      kind === 'OPTIONAL_DEPENDENCY_OF' ||
      (kind === 'DEPENDS_ON' && rel.comment === OPTIONAL_COMMENT)
    ) {
      const dependency = packages.get(inverse ? from : to)
      if (dependency) {
        dependency.properties ??= []
        dependency.properties.push({ name: OPTIONAL_FOR, value: parent })
      }
    }
    const targets = edges.get(parent) ?? new Set<string>()
    targets.add(inverse ? from : to)
    edges.set(parent, targets)
  }
  const [rootId] = roots
  const root = rootId === undefined ? undefined : packages.get(rootId)
  if (roots.size !== 1 || root === undefined || rootId === undefined) {
    throw new CradleError(
      `${path} must describe exactly one root package`,
      'Set documentDescribes or a DESCRIBES relationship to the product SPDXID.',
    )
  }
  packages.delete(rootId)
  const properties = (notes.get(rootId) ?? []).map((value) => ({ name: RESOLUTION_NOTES, value }))
  if (typeof doc.comment === 'string' && doc.comment.includes('cradle:scope=')) {
    for (const line of doc.comment.split(/\r?\n/)) {
      if (!line.startsWith('cradle:scope=') || !line.includes(';cradle:packageManager=')) continue
      const fields = line.split(';')
      if (!fields.every((field) => /^cradle:(scope|packageManager)=[\w-]+$/.test(field))) continue
      // Cradle omits versionInfo for an unversioned workspace product.
      if (root.version === undefined) root.version = ''
      for (const field of fields) {
        const index = field.indexOf('=')
        properties.push({ name: field.slice(0, index), value: field.slice(index + 1) })
      }
    }
  }
  return {
    bomFormat: 'CycloneDX',
    metadata: { component: root, properties },
    components: [...packages.values()],
    dependencies: [...edges].map(([ref, targets]) => ({ ref, dependsOn: [...targets] })),
  }
}
