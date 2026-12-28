import semver from 'semver'
import { CradleError } from '../errors.js'
import { canonicalNpmPrefix, parseNpmPurl } from '../sbom/purl.js'
import type { BuildAnalysis, BuildComponent } from './types.js'

/** Exact release checks, independent of global completeness gates. */
export interface ArtifactRequirements {
  requireConfirmed?: readonly string[]
  requireExcluded?: readonly string[]
}

export interface ArtifactRequirementResult {
  purl: string
  expected: 'confirmed' | 'excluded'
  status: 'met' | 'contradicted' | 'unresolved' | 'missing' | 'unverified'
  /** Exact installations plus any same-name candidate without a version. */
  matches: Pick<BuildComponent, 'ref' | 'version' | 'location' | 'state'>[]
}

interface Requirement {
  purl: string
  name: string
  version: string
  expected: ArtifactRequirementResult['expected']
}

function selector(raw: string, expected: Requirement['expected']): Requirement {
  const invalid = () =>
    new CradleError(
      `Expected an exact npm package URL, received ${JSON.stringify(raw)}.`,
      'Use a versioned purl such as pkg:npm/ms@2.1.3 without a range, qualifier or subpath.',
    )
  let url: ReturnType<typeof parseNpmPurl>
  let decoded: string
  try {
    decoded = decodeURIComponent(canonicalNpmPrefix(raw))
    url = parseNpmPurl(raw)
  } catch {
    throw invalid()
  }
  if (
    !url.version ||
    !semver.valid(url.version) ||
    !/^pkg:npm\/(?:@[\w.-]+\/)?[\w~-][\w.~-]*@\d[0-9a-zA-Z.+-]*$/.test(decoded) ||
    url.qualifiers ||
    url.subpath ||
    (url.namespace && !/^@[\w.-]+$/.test(url.namespace)) ||
    !/^[\w~-][\w.~-]*$/.test(url.name)
  )
    throw invalid()
  const name = url.namespace ? `${url.namespace}/${url.name}` : url.name
  return { purl: url.toString(), name, version: url.version, expected }
}

export function compileRequirements(options: ArtifactRequirements) {
  const requests = new Map<string, Requirement>()
  function add(raw: string, expected: Requirement['expected']) {
    const next = selector(raw, expected)
    const prior = requests.get(next.purl)
    if (prior && prior.expected !== expected) {
      throw new CradleError(
        `Cannot require ${next.purl} to be both confirmed and excluded.`,
        'Choose one requirement per release.',
      )
    }
    requests.set(next.purl, next)
  }
  for (const raw of options.requireConfirmed ?? []) add(raw, 'confirmed')
  for (const raw of options.requireExcluded ?? []) add(raw, 'excluded')
  return [...requests.values()]
}

export function evaluateRequirements(
  analysis: BuildAnalysis,
  requirements: readonly Requirement[],
  verified: boolean,
): ArtifactRequirementResult[] {
  const packages = new Map<string, Map<string | null, BuildComponent[]>>()
  for (const component of analysis.components) {
    const name = component.name
    const versions = packages.get(name) ?? new Map<string | null, BuildComponent[]>()
    const key = component.version || null
    const copies = versions.get(key) ?? []
    copies.push(component)
    versions.set(key, copies)
    packages.set(name, versions)
  }
  return requirements.map(({ purl, name, version, expected }) => {
    const versions = packages.get(name)
    const exact = versions?.get(version) ?? []
    const unversioned = versions?.get(null) ?? []
    const matches = [...exact, ...unversioned].map(({ ref, version, location, state }) => ({
      ref,
      version,
      location,
      state,
    }))
    // Inclusion needs one clean occurrence. An exclusion is universal:
    // even one unassigned copy could be the requested release.
    let status: ArtifactRequirementResult['status'] = 'unresolved'
    if (!verified) status = 'unverified'
    else if (!matches.length) status = 'missing'
    else if (exact.some((c) => c.delivery === 'confirmed'))
      status = expected === 'confirmed' ? 'met' : 'contradicted'
    else if (
      analysis.completeMetadata &&
      !unversioned.length &&
      exact.every((c) => c.delivery === 'excluded')
    )
      status = expected === 'excluded' ? 'met' : 'contradicted'
    return { purl, expected, status, matches }
  })
}
