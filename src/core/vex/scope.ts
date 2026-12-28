import type { VexProduct, VexStatement } from '../../types/index.js'
import { CradleError } from '../errors.js'
import { canonicalNpmPrefix } from '../sbom/purl.js'
import { isText } from '../validation.js'

/** Match both spellings of the scope marker, keeping package names and versions exact. */
export function canonicalProductId(id: string): string {
  const purl = canonicalNpmPrefix(id)
  return purl.startsWith('pkg:npm/@') ? `pkg:npm/%40${purl.slice('pkg:npm/@'.length)}` : purl
}

export function productId(product: VexProduct): string {
  return canonicalProductId(product.identifiers?.purl ?? product['@id'])
}

/** The @id alone may identify a product line with several distinct decisions. */
export function statementKey(statement: VexStatement): string {
  const products = (statement.products ?? []).map((product) =>
    JSON.stringify([productId(product), (product.subcomponents ?? []).map(productId).sort()]),
  )
  return JSON.stringify([statement.vulnerability.name.toUpperCase(), products.sort()])
}

function validateProduct(product: VexProduct, where: string): void {
  const malformed = () =>
    new CradleError(`${where} has an invalid product`, 'Provide an @id or a product identifier.')
  if (!product || typeof product !== 'object' || Array.isArray(product)) throw malformed()
  const id = product['@id']
  if (id !== undefined && !isText(id)) throw malformed()
  const ids = product.identifiers
  if (ids !== undefined) {
    if (!ids || typeof ids !== 'object' || Array.isArray(ids)) throw malformed()
    const identifiers = [ids.purl, ids.cpe23, ids.cpe22].filter((v) => v !== undefined)
    if (!identifiers.length || !identifiers.every(isText)) throw malformed()
    if (ids.purl && !/^pkg:/i.test(ids.purl)) throw malformed()
    if ([ids.cpe22, ids.cpe23].some((v) => v && !v.startsWith('cpe:'))) throw malformed()
    if (
      id &&
      /^pkg:/i.test(id) &&
      ids.purl &&
      canonicalProductId(id) !== canonicalProductId(ids.purl)
    ) {
      throw new CradleError(
        `${where} has conflicting package URLs`,
        'Check @id and identifiers.purl.',
      )
    }
  }
  // OpenVEX 0.2 permits identifier-only subjects. Normalize the freshly parsed
  // JSON for the public VexProduct API, which has always provided a string @id.
  const identity = id ?? ids?.purl ?? ids?.cpe23 ?? ids?.cpe22
  if (!isText(identity)) throw malformed()
  product['@id'] = identity
}

export function validateProducts(products: VexProduct[] | undefined, where: string): void {
  if (products === undefined) return
  if (!Array.isArray(products))
    throw new CradleError(`${where} has invalid products`, 'Expected an array.')
  for (const product of products) {
    validateProduct(product, where)
    const children = product.subcomponents
    if (children === undefined) continue
    if (!Array.isArray(children)) {
      throw new CradleError(`${where} has invalid subcomponents`, 'Expected an array.')
    }
    for (const child of children) validateProduct(child, where)
  }
}
