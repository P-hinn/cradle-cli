import { CradleError } from '../errors.js'
import { normalizeLicense, toCycloneDx } from './license.js'
import type { CdxComponentLike, CdxDocument } from './read.js'
import { objectList } from './read-objects.js'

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
  const packages = new Map<string, CdxComponentLike>()
  for (const pkg of objectList(doc.packages, `${path} packages`)) {
    const id = pkg.SPDXID
    if (typeof id !== 'string' || !id || packages.has(id)) {
      throw new CradleError(
        `${path} has a missing or duplicate SPDXID`,
        'Each package needs a unique SPDXID.',
      )
    }
    const purls = new Set(
      objectList(pkg.externalRefs, `${id} externalRefs`)
        .filter((ref) => ref.referenceType === 'purl')
        .map((ref) => ref.referenceLocator),
    )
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
    if (typeof pkg.comment === 'string' && pkg.comment.startsWith('cradle:flags=')) {
      const flags = pkg.comment.slice('cradle:flags='.length).split('\n')[0]?.split(',') ?? []
      component.properties = [
        { name: 'cradle:relationship', value: flags.includes('direct') ? 'direct' : 'transitive' },
        { name: 'cradle:dev', value: String(flags.includes('dev')) },
        { name: 'cradle:workspace', value: String(flags.includes('workspace')) },
      ]
    }
    if (
      typeof pkg.licenseComments === 'string' &&
      pkg.licenseComments.startsWith('cradle:names=')
    ) {
      try {
        const names: unknown = JSON.parse(pkg.licenseComments.slice('cradle:names='.length))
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
    packages.set(id, component)
  }

  const roots = new Set<string>()
  const edges = new Map<string, Set<string>>()
  const documentId = doc.SPDXID ?? 'SPDXRef-DOCUMENT'
  if (doc.documentDescribes !== undefined && !Array.isArray(doc.documentDescribes)) {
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
    if (typeof from !== 'string' || typeof to !== 'string' || typeof kind !== 'string') {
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
  const properties = []
  if (typeof doc.comment === 'string') {
    const meta = /^cradle:scope=(production|all);cradle:packageManager=([\w-]+)$/.exec(doc.comment)
    if (meta)
      properties.push(
        { name: 'cradle:scope', value: meta[1] },
        { name: 'cradle:packageManager', value: meta[2] },
      )
  }
  return {
    bomFormat: 'CycloneDX',
    metadata: { component: root, properties },
    components: [...packages.values()],
    dependencies: [...edges].map(([ref, targets]) => ({ ref, dependsOn: [...targets] })),
  }
}
