import semver from 'semver'
import type { Finding, Severity } from '../../types/index.js'
import { upgradeCandidate } from './affected.js'
import { severityRank } from './severity.js'

export interface Recommendation {
  package: string
  from: string
  /** Highest individual fix named in the advisories. Use planUpgrades to check the candidate. */
  to: string
  findingCount: number
  worstSeverity: Severity
  direct: boolean
}

/** Group the available upgrade hints by package and installed version.
 * The highest individual fix still needs a fresh check for other advisories. */
export function recommendUpgrades(findings: readonly Finding[]): Recommendation[] {
  const byPackage = new Map<string, Recommendation>()
  for (const { component, fixedIn, severity } of findings) {
    const target = upgradeCandidate(component.version, fixedIn)
    if (!target) continue
    const key = `${component.name}@${component.version}`
    const group = byPackage.get(key)
    if (group === undefined) {
      byPackage.set(key, {
        package: component.name,
        from: component.version,
        to: target,
        findingCount: 1,
        worstSeverity: severity,
        direct: component.direct,
      })
      continue
    }
    group.findingCount++
    group.direct ||= component.direct
    if (semver.gt(target, group.to)) group.to = target
    if (severityRank(severity) < severityRank(group.worstSeverity)) group.worstSeverity = severity
  }

  const recommendations = [...byPackage.values()]
  // Worst first; then whatever clears the most; then direct dependencies, which
  // the user can actually change without waiting on someone else.
  recommendations.sort(
    (a, b) =>
      severityRank(a.worstSeverity) - severityRank(b.worstSeverity) ||
      b.findingCount - a.findingCount ||
      Number(b.direct) - Number(a.direct) ||
      a.package.localeCompare(b.package),
  )
  return recommendations
}

/** Findings without a usable upgrade hint in the supplied data. */
export function findingsWithoutFix(findings: readonly Finding[]): Finding[] {
  return findings.filter((finding) => !upgradeCandidate(finding.component.version, finding.fixedIn))
}
