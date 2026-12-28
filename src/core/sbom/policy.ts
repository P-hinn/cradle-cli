import parseSpdx from 'spdx-expression-parse'
import type { DependencyGraph } from '../../types/index.js'
import { CradleError } from '../errors.js'
import { parseJson } from '../json.js'
import { productIdentity } from '../resolve/product.js'
import { licenseText } from './license.js'
import { SPDX_LICENSE_IDS } from './spdx-ids.generated.js'

export interface LicensePolicy {
  allow?: readonly string[]
  deny?: readonly string[]
  unknown: 'warn' | 'fail'
}

export type LicenseDecision = 'allowed' | 'review' | 'blocked'
export type LicenseReason =
  | 'declared'
  | 'denied'
  | 'not-listed'
  | 'unknown'
  | 'missing'
  | 'unresolved'
export interface LicenseEntry {
  name: string
  version: string
  bomRef: string | null
  licenses: string[]
  /** Observations from individual copies without a common declaration. */
  partial?: true
  decision: LicenseDecision
  reasons: LicenseReason[]
  direct: boolean | null
}
export interface LicenseReport {
  schemaVersion: 1
  project: { name: string; version: string }
  scope: 'all' | 'production'
  policy: LicensePolicy | null
  counts: Record<LicenseDecision, number>
  entries: LicenseEntry[]
}

function atom(info: parseSpdx.LicenseInfo): string {
  return info.license + (info.plus ? '+' : '') + (info.exception ? ` WITH ${info.exception}` : '')
}

function isAtom(value: string): boolean {
  if (value === 'UNLICENSED') return true
  try {
    const info = parseSpdx(value)
    return 'license' in info && SPDX_LICENSE_IDS.has(info.license) && atom(info) === value
  } catch {
    return false
  }
}

/** A misspelled rule must never turn enforcement off. */
export function parseLicensePolicy(raw: string, source = 'license-policy.json'): LicensePolicy {
  const hint =
    'Use allow or deny arrays of individual SPDX identifiers, and unknown set to warn or fail.'
  let parsed: unknown
  try {
    parsed = parseJson(raw, source)
  } catch (cause) {
    if (cause instanceof CradleError) throw cause
    throw new CradleError(`${source} is not valid JSON`, hint, { cause })
  }
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    Array.isArray(parsed) ||
    !Object.keys(parsed).length
  ) {
    throw new CradleError(`Expected a non-empty policy object in ${source}`, hint)
  }
  const policy = parsed as Partial<LicensePolicy>
  for (const key of Object.keys(policy)) {
    if (!['allow', 'deny', 'unknown'].includes(key))
      throw new CradleError(`Unknown key '${key}' in ${source}`, hint)
  }
  for (const field of ['allow', 'deny'] as const) {
    const list = policy[field]
    if (list === undefined) continue
    if (
      !Array.isArray(list) ||
      !list.length ||
      list.some((item) => typeof item !== 'string' || !isAtom(item))
    ) {
      throw new CradleError(`Invalid ${field} list in ${source}`, hint)
    }
  }
  if (policy.allow?.some((item) => policy.deny?.includes(item)))
    throw new CradleError(`Conflicting allow and deny rules in ${source}`, hint)
  if (policy.unknown !== undefined && policy.unknown !== 'warn' && policy.unknown !== 'fail')
    throw new CradleError(`Invalid unknown rule in ${source}`, hint)
  return { ...policy, unknown: policy.unknown ?? 'fail' }
}

type Outcome = Pick<LicenseEntry, 'decision' | 'reasons'>

function outcome(decision: LicenseDecision, reason: LicenseReason): Outcome {
  return { decision, reasons: [reason] }
}

const rank = { allowed: 0, review: 1, blocked: 2 }

function combine(a: Outcome, b: Outcome, and: boolean): Outcome {
  if (a.decision === b.decision)
    return { decision: a.decision, reasons: [...new Set([...a.reasons, ...b.reasons])] }
  const stricter = rank[a.decision] > rank[b.decision] ? a : b
  if (and) return stricter
  return stricter === a ? b : a
}

function evaluateNode(node: parseSpdx.Info, policy: LicensePolicy): Outcome {
  if ('conjunction' in node) {
    // All parts of AND must pass. OR allows the least restrictive available path.
    return combine(
      evaluateNode(node.left, policy),
      evaluateNode(node.right, policy),
      node.conjunction === 'and',
    )
  }
  const exact = atom(node)
  if (policy.deny?.includes(exact) || policy.deny?.includes(node.license))
    return outcome('blocked', 'denied')
  if (node.license !== 'UNLICENSED' && !SPDX_LICENSE_IDS.has(node.license))
    return unresolved('unknown', policy)
  if (policy.allow && !policy.allow.includes(exact)) return outcome('blocked', 'not-listed')
  return outcome('allowed', 'declared')
}

function unresolved(reason: LicenseReason, policy: LicensePolicy) {
  return outcome(policy.unknown === 'fail' ? 'blocked' : 'review', reason)
}

function evaluateText(text: string, policy: LicensePolicy): Outcome {
  if (text === 'UNLICENSED') return evaluateNode({ license: text }, policy)
  try {
    return evaluateNode(parseSpdx(text), policy)
  } catch {
    return unresolved('unknown', policy)
  }
}

export function evaluateLicenses(graph: DependencyGraph, policy?: LicensePolicy): LicenseReport {
  const rules: LicensePolicy = policy ?? { unknown: 'warn' }
  const entries: LicenseEntry[] = graph.components.map((component) => {
    const licenses = component.licenses.map(licenseText)
    if (component.licenseObservations)
      for (const term of component.licenseObservations) licenses.push(term)
    let result = licenses.length
      ? licenses.map((text) => evaluateText(text, rules)).reduce((a, b) => combine(a, b, true))
      : unresolved('missing', rules)
    if (component.licenseObservations?.length)
      result = combine(result, unresolved('unknown', rules), true)
    return {
      name: component.name,
      version: component.version,
      bomRef: component.bomRef,
      direct: component.direct,
      licenses,
      ...(component.licenseObservations?.length ? { partial: true as const } : {}),
      ...result,
    }
  })
  // Missing packages have no row in the graph. Include them in unknown handling
  // so an empty result from a foreign SBOM cannot silently satisfy a policy.
  for (const note of graph.notes) {
    if (
      note.kind !== 'non-npm-component' &&
      note.kind !== 'unidentified-component' &&
      note.kind !== 'unresolved-dependency'
    )
      continue
    entries.push({
      name: note.subject,
      version: '',
      licenses: [],
      direct: null,
      bomRef: null,
      ...unresolved('unresolved', rules),
    })
  }
  entries.sort(
    (a, b) =>
      rank[b.decision] - rank[a.decision] ||
      a.name.localeCompare(b.name) ||
      a.version.localeCompare(b.version) ||
      (a.bomRef ?? '').localeCompare(b.bomRef ?? ''),
  )
  const counts = { allowed: 0, review: 0, blocked: 0 }
  for (const entry of entries) counts[entry.decision]++
  return {
    schemaVersion: 1,
    project: productIdentity(graph.root),
    scope: graph.includeDev ? 'all' : 'production',
    policy: policy ?? null,
    counts,
    entries,
  }
}
