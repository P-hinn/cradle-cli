import { PackageURL } from 'packageurl-js'

function splitName(name: string) {
  const slash = name.indexOf('/')
  const scoped = name.startsWith('@') && slash > 0
  return scoped
    ? { namespace: name.slice(0, slash), bare: name.slice(slash + 1) }
    : { namespace: undefined, bare: name }
}

function validParts(namespace: string | undefined, name: string, version: string | undefined) {
  return (
    !!name &&
    !/[\s/@\\\p{Cc}\p{Cs}]/u.test(name) &&
    (namespace === undefined || /^@[^\s/@\\\p{Cc}\p{Cs}]+$/u.test(namespace)) &&
    !/[\s\p{Cc}\p{Cs}]/u.test(version ?? '')
  )
}

/** Use the same identity boundary when resolving and re-importing an inventory. */
export function fitsNpmPurl(name: string, version: string) {
  const { namespace, bare } = splitName(name)
  return validParts(namespace, bare, version)
}

function encodeNpm(name: string, version: string, exact: boolean): string {
  const { namespace, bare } = splitName(name)
  const url = new PackageURL('npm', namespace, bare, version)
  if (exact) {
    // packageurl-js 2 folds npm names to lowercase. Legacy npm releases
    // can include uppercase letters, including in the scope.
    url.namespace = namespace
    url.name = bare
  }
  return url.toString()
}

/** Original v1 helper. Kept for consumers that rely on lowercasing. */
export function npmPurl(name: string, version: string): string {
  return encodeNpm(name, version, false)
}

/** The case-sensitive release identity used in inventories and policies. */
export function exactNpmPurl(name: string, version: string): string {
  return encodeNpm(name, version, true)
}

/** Normalize only the scheme and type. ECMA-427 section 5.6 permits leading
 * slashes before the type. The npm namespace and name keep their case. */
export function canonicalNpmPrefix(value: string) {
  return value.startsWith('pkg:npm/') ? value : value.replace(/^pkg:\/*npm\//i, 'pkg:npm/')
}

/** Parse once, validate with the library, then retain the original spelling. */
export function parseNpmPurl(value: string) {
  const [type, namespace, name, version, qualifiers, subpath] = PackageURL.parseString(
    canonicalNpmPrefix(value),
  )
  if (
    value !== value.trim() ||
    type !== 'npm' ||
    name === undefined ||
    !validParts(namespace, name, version)
  )
    throw new TypeError('Invalid npm purl')
  const url = new PackageURL(type, namespace, name, version, qualifiers, subpath)
  url.name = name
  url.namespace = namespace
  return url
}
