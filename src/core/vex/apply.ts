import type {
  Finding,
  Suppression,
  VexDocument,
  VexStatement,
  VexStatus,
} from '../../types/index.js'
import { isoTimestamp } from '../validation.js'
import { canonicalProductId, productId } from './scope.js'

/** Statuses that take a finding out of the active count. */
const SUPPRESSING: readonly VexStatus[] = ['not_affected', 'fixed']

export interface VexApplication {
  /** Findings that still count. */
  active: Finding[]
  /** Findings a live statement has ruled out, each carrying its justification. */
  suppressed: Finding[]
  /**
   * Statements that matched nothing in this scan. Usually the finding was fixed
   * by an upgrade, so the statement is now dead weight in the repository.
   */
  unmatched: VexStatement[]
}

const DAY = 86_400_000

/**
 * Apply VEX statements to findings.
 *
 * An expired statement deliberately does not suppress. That is the entire point
 * of putting a date on one: a decision made about a dependency two years ago
 * should have to be renewed rather than quietly outliving the reasoning behind
 * it. Expired matches still come back attached to the finding, so the report can
 * say "this lapsed" instead of the finding silently reappearing with no history.
 */
export function applyVex(
  findings: readonly Finding[],
  document: VexDocument | undefined,
  now: Date,
): VexApplication {
  if (document === undefined || document.statements.length === 0) {
    return { active: [...findings], suppressed: [], unmatched: [] }
  }

  if (!findings.length) return { active: [], suppressed: [], unmatched: [...document.statements] }

  const index = indexStatements(document.statements)
  const used = new Set<VexStatement>()
  const active: Finding[] = []
  const suppressed: Finding[] = []

  for (const finding of findings) {
    const statement = firstMatch(index, finding, document.statements)
    if (statement === undefined) {
      active.push(finding)
      continue
    }
    used.add(statement)

    const suppression = toSuppression(statement, now)
    const isSuppressed = !suppression.expired && SUPPRESSING.includes(suppression.status)
    const annotated: Finding = { ...finding, suppressed: isSuppressed, suppression }
    if (isSuppressed) suppressed.push(annotated)
    else active.push(annotated)
  }

  return {
    active,
    suppressed,
    unmatched: document.statements.filter((statement) => !used.has(statement)),
  }
}

function toSuppression(statement: VexStatement, now: Date): Suppression {
  const suppression: Suppression = { status: statement.status, expired: false }

  if (statement['@id'] !== undefined) suppression.statementId = statement['@id']
  if (statement.justification !== undefined) suppression.justification = statement.justification
  const notes = statement.status_notes ?? statement.impact_statement
  if (notes !== undefined && notes !== '') suppression.notes = notes
  if (statement.action_statement !== undefined) {
    suppression.actionStatement = statement.action_statement
  }

  const expires = statement['cradle:expires']
  if (expires !== undefined) {
    const at = isoTimestamp(expires)
    if (Number.isNaN(at)) {
      // Direct API callers can bypass parseDocument. An invalid date must
      // never turn a temporary suppression into a permanent one.
      suppression.expired = true
    } else {
      suppression.expires = expires
      // Whole days, rounded up, so "expires today" reads as 0 rather than -1.
      suppression.expiresInDays = Math.ceil((at - now.getTime()) / DAY)
      suppression.expired = at <= now.getTime()
    }
  }

  return suppression
}

type StatementIndex = Map<string, Map<string | null, number>>

/** Store the first statement for each identifier and product. Null represents
 * an explicit empty product list or an omitted list, applying to all products. */
function indexStatements(statements: readonly VexStatement[]): StatementIndex {
  const index: StatementIndex = new Map()
  for (const [position, statement] of statements.entries()) {
    const name = statement.vulnerability.name.toUpperCase()
    let scopes = index.get(name)
    if (!scopes) {
      scopes = new Map()
      index.set(name, scopes)
    }
    const products = statement.products ?? []
    if (!products.length && !scopes.has(null)) scopes.set(null, position)
    for (const product of products) {
      const id = productId(product)
      if (!scopes.has(id)) scopes.set(id, position)
      for (const child of product.subcomponents ?? []) {
        const childId = productId(child)
        if (!scopes.has(childId)) scopes.set(childId, position)
      }
    }
  }
  return index
}

/** Preserve document order across aliases, literal purls and versionless purls.
 * A later, more specific entry must not silently overrule the first decision. */
function firstMatch(index: StatementIndex, finding: Finding, statements: readonly VexStatement[]) {
  const purl = canonicalProductId(finding.component.purl)
  const version = purl.indexOf('@')
  const unversioned = version < 0 ? purl : purl.slice(0, version)
  let first = statements.length
  for (const name of [finding.id, ...finding.aliases]) {
    const scopes = index.get(name.toUpperCase())
    if (!scopes) continue
    first = Math.min(
      first,
      scopes.get(purl) ?? first,
      scopes.get(unversioned) ?? first,
      scopes.get(null) ?? first,
    )
  }
  return statements[first]
}

/** Statements whose expiry is within `days`, so the report can warn ahead of time. */
export function expiringSoon(
  document: VexDocument | undefined,
  now: Date,
  days = 30,
): { statement: VexStatement; inDays: number }[] {
  if (document === undefined) return []

  const soon: { statement: VexStatement; inDays: number }[] = []
  for (const statement of document.statements) {
    const expires = statement['cradle:expires']
    if (expires === undefined) continue
    const at = isoTimestamp(expires)
    if (!Number.isFinite(at) || at <= now.getTime()) continue

    const inDays = Math.ceil((at - now.getTime()) / DAY)
    if (inDays <= days) soon.push({ statement, inDays })
  }
  return soon.sort((a, b) => a.inDays - b.inDays)
}
