import parseSpdx from 'spdx-expression-parse'
import type {
  CdxLicenseChoice,
  CycloneDxSpecVersion,
  ResolvedComponent,
  ResolvedLicense,
} from '../../types/index.js'
import { CradleError } from '../errors.js'
import { parseJson } from '../json.js'
import { isText } from '../validation.js'
import { SPDX_LICENSE_IDS } from './spdx-ids.generated.js'

/**
 * Turn whatever a package.json says about licensing into a normalised form.
 *
 * Three outcomes, matching how CycloneDX models the field:
 *   - a single valid SPDX identifier      -> `{ kind: 'id' }`
 *   - a compound but parseable expression -> `{ kind: 'expression' }`
 *   - anything else, e.g. "SEE LICENSE IN LICENSE.md" -> `{ kind: 'name' }`
 *
 * An empty result is meaningful: it means we found no licence information at
 * all, which the readiness check reports as an open point rather than hiding.
 */
export function normalizeLicense(pkg: {
  license?: unknown
  licenses?: unknown
}): ResolvedLicense[] {
  const primary =
    typeof pkg.license === 'string' ? classify(pkg.license) : legacyLicense(pkg.license)
  if (primary.length || !Array.isArray(pkg.licenses)) return primary
  return pkg.licenses.flatMap(legacyLicense)
}

/** Old manifests use the same { type, url } entry in either field. */
function legacyLicense(value: unknown): ResolvedLicense[] {
  return value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    'type' in value &&
    typeof value.type === 'string'
    ? classify(value.type)
    : []
}

function classify(raw: string): ResolvedLicense[] {
  const text = raw.trim()
  if (text === '') return []

  // `UNLICENSED` is npm's marker for "deliberately proprietary". It is not an
  // SPDX identifier, and treating it as unknown would be wrong — the intent is
  // documented, it just is not an open-source licence.
  if (text.toUpperCase() === 'UNLICENSED') return [{ kind: 'name', name: 'UNLICENSED' }]

  let parsed: ReturnType<typeof parseSpdx>
  try {
    parsed = parseSpdx(text)
  } catch {
    return [{ kind: 'name', name: text }]
  }

  // A bare identifier with no operators and no exception.
  if ('license' in parsed && parsed.plus === undefined && parsed.exception === undefined) {
    return SPDX_LICENSE_IDS.has(parsed.license)
      ? [{ kind: 'id', id: parsed.license }]
      : // Parseable per the SPDX grammar but not in the enum CycloneDX validates
        // against — emit it as a name so the document stays schema-valid.
        [{ kind: 'name', name: text }]
  }

  return [{ kind: 'expression', expression: text }]
}

export const LICENSE_EXPRESSION = 'cradle:licenseExpression'
export const LICENSE_OBSERVATIONS = 'cradle:licenseObservations'

/** Partial declarations cannot safely replace a package-wide license. */
function observationTerms(values: unknown, name: string, declared: boolean): string[] {
  if (declared || !Array.isArray(values) || !values.length || !values.every(isText)) {
    throw new CradleError(
      `Invalid license observations for ${name}`,
      'Supply non-empty license terms only when a common declaration is unavailable.',
    )
  }
  return [...new Set(values)].sort()
}

export function readObservations(raw: string, name: string, declared: boolean) {
  let values: unknown
  try {
    values = parseJson(raw, LICENSE_OBSERVATIONS)
  } catch {
    // Report the same typed field error for invalid JSON and invalid terms.
  }
  return observationTerms(values, name, declared)
}

export function serializeObservations(component: ResolvedComponent) {
  return JSON.stringify(
    observationTerms(
      component.licenseObservations,
      component.name,
      component.licenses.length > 0 || !component.licenseUnknown,
    ),
  )
}

/** Render normalised licences. The one-argument form keeps the original
 * per-entry representation. Version 1.6 permits an expression only by itself. */
export function toCycloneDx(
  licenses: ResolvedLicense[],
  specVersion: CycloneDxSpecVersion,
): CdxLicenseChoice[]
export function toCycloneDx(licenses: ResolvedLicense[]): CdxLicenseChoice[]
export function toCycloneDx(
  licenses: ResolvedLicense[],
  specVersion: CycloneDxSpecVersion = '1.7',
): CdxLicenseChoice[] {
  return licenses.map((license) => {
    if (license.kind === 'id') return { license: { id: license.id } }
    if (license.kind === 'name') return { license: { name: license.name } }
    if (specVersion === '1.6' && licenses.length > 1)
      return {
        license: {
          name: license.expression,
          properties: [{ name: LICENSE_EXPRESSION, value: 'true' }],
        },
      }
    return { expression: license.expression }
  })
}

export function licenseText(license: ResolvedLicense): string {
  if (license.kind === 'id') return license.id
  if (license.kind === 'name') return license.name
  return license.expression
}
