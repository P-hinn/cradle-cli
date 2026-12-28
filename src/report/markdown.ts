import { inlineCode } from '../core/text.js'
import { formatEpss, type GateThresholds } from '../core/vulns/gate.js'
import { byExploitPriority } from '../core/vulns/priority.js'
import { severityRank } from '../core/vulns/severity.js'
import type { BaselineDiff, Finding } from '../types/index.js'
import { safeUrl } from './escape.js'
import { type Language, type Strings, strings } from './i18n/index.js'
import { markdownCell } from './table.js'

/**
 * The gate's thresholds as a phrase, in the reader's language.
 *
 * core's describeThresholds does the same for the console, which is English
 * only. The two are deliberately separate rather than one function reaching
 * into the string table: core has no business knowing about languages.
 */
function describeGate(thresholds: GateThresholds, t: Strings): string {
  const parts: string[] = []
  if (thresholds.severity !== 'never') {
    parts.push(t.markdown.thresholdSeverity(t.severity[thresholds.severity]))
  }
  if (thresholds.kev) parts.push(t.markdown.thresholdKev)
  if (thresholds.epss !== undefined) {
    parts.push(t.markdown.thresholdEpss(formatEpss(thresholds.epss, 'threshold')))
  }
  return t.markdown.thresholdJoin(parts)
}

/**
 * The marker that makes the pull-request comment idempotent.
 *
 * The action looks for it to decide between editing the existing comment and
 * posting another one. A pull request that accumulates one comment per push is
 * a pull request where nobody reads the comments.
 */
export const COMMENT_MARKER = '<!-- cradle-cli:report -->'

/** How many findings to list before the comment stops being readable. */
const MAX_ROWS = 10

export interface PullRequestCommentInput {
  project: { name: string; version: string }
  packageManager: string
  scope: 'production' | 'all'
  componentCount: number
  diff: BaselineDiff
  suppressed: number
  /** Findings that are new *and* caught by one of the gate's thresholds. */
  failing: readonly Finding[]
  thresholds: GateThresholds
  licenseBlocked?: boolean
  offline?: boolean
  /** Rank the visible rows before applying the length limit. */
  sort?: 'exploit' | 'severity'
  priorityUnavailable?: readonly string[]
  hasBaseline: boolean
  toolName: string
  toolVersion: string
  /** Where the full report was uploaded, when the action uploaded one. */
  artifactName?: string
  /** Defaults to English, like the report. */
  lang?: Language
}

/**
 * Render the pull-request comment.
 *
 * It answers one question — what changed — and leaves the rest to the report.
 * The backlog is already known; repeating it on every push trains people to
 * scroll past.
 */
export function buildPullRequestComment(input: PullRequestCommentInput): string {
  const { diff } = input
  const t = strings(input.lang)
  const licenseFailure = input.licenseBlocked ? `### ${t.markdown.licenseFailure}\n\n` : ''
  if (input.offline) return `${COMMENT_MARKER}\n${licenseFailure}### ${t.markdown.offline}\n`
  const total = diff.added.length + diff.known.length

  const lines: string[] = [
    COMMENT_MARKER,
    input.licenseBlocked && !input.failing.length
      ? licenseFailure.trimEnd()
      : `${licenseFailure}### ${verdict(input, t)}`,
    '',
    `${inlineCode(`${input.project.name}@${input.project.version}`)} · ` +
      t.markdown.subtitle(
        input.componentCount,
        markdownCell(input.packageManager),
        input.scope === 'all' ? t.markdown.scopeAll : t.markdown.scopeProduction,
      ),
    '',
  ]

  const summary = [t.markdown.knownFindings(total), t.markdown.newSinceBaseline(diff.added.length)]
  if (input.suppressed > 0) summary.push(t.markdown.ruledOutByVex(input.suppressed))
  if (!input.hasBaseline) summary.push(t.markdown.noBaselineYet)
  lines.push(summary.join(' · '), '')

  if (diff.added.length > 0) {
    const priority = input.sort === 'exploit'
    if (priority && input.priorityUnavailable?.length) {
      lines.push(
        `> ${markdownCell(t.findings.exploitUnavailable(input.priorityUnavailable.join(' / ')))}`,
        '',
      )
    }
    const header = priority ? ` ${t.findings.exploited} |` : ''
    lines.push(
      `| ${t.markdown.severity} | ${t.markdown.advisory} | ${t.markdown.package} | ${t.markdown.fixedIn} |${header}`,
      priority ? '| --- | --- | --- | --- | --- |' : '| --- | --- | --- | --- |',
    )

    const sorted = diff.added.toSorted(
      priority ? byExploitPriority : (a, b) => severityRank(a.severity) - severityRank(b.severity),
    )
    for (const finding of sorted.slice(0, MAX_ROWS)) {
      const signal = priority ? ` ${priorityCell(finding, t)} |` : ''
      const fix = finding.fixedIn === undefined ? t.markdown.noFixYet : inlineCode(finding.fixedIn)
      const route = finding.component.direct
        ? ''
        : `<br><sub>${markdownCell(finding.path.join(' › '))}</sub>`
      lines.push(
        `| ${t.severity[finding.severity]} | ${advisoryLink(finding)} | ` +
          `${inlineCode(finding.component.name)} ${markdownCell(finding.component.version)}${route} | ${fix} |${signal}`,
      )
    }
    if (sorted.length > MAX_ROWS) {
      lines.push('')
      // Never truncate silently: a list that stops without saying so reads as
      // the complete picture.
      lines.push(t.markdown.truncated(sorted.length - MAX_ROWS))
    }
    lines.push('')
  }

  if (diff.resolved.length > 0) {
    lines.push(t.markdown.resolved(diff.resolved.length), '')
  }

  const unfixable = diff.added.filter((finding) => finding.fixedIn === undefined)
  if (unfixable.length > 0) {
    lines.push(
      `<details><summary>${t.markdown.unfixableSummary(unfixable.length)}</summary>`,
      '',
      t.markdown.unfixableBody,
      '',
      '</details>',
      '',
    )
  }

  if (input.artifactName !== undefined) {
    lines.push(t.markdown.artifact(markdownCell(input.artifactName)), '')
  }

  lines.push(
    `<sub>${t.markdown.footer(markdownCell(input.toolName), markdownCell(input.toolVersion))}</sub>`,
  )

  return lines.join('\n')
}

function priorityCell({ exploit }: Finding, t: Strings): string {
  const values: string[] = []
  if (exploit?.knownExploited) values.push(t.findings.knownExploited)
  if (exploit?.epss !== undefined) values.push(`EPSS ${formatEpss(exploit.epss, 'score')}`)
  return values.join(' · ') || t.findings.noExploitData
}

function verdict(input: PullRequestCommentInput, t: Strings): string {
  if (input.failing.length > 0) {
    return t.markdown.verdictFailing(input.failing.length, describeGate(input.thresholds, t))
  }
  if (input.diff.added.length > 0) {
    return t.markdown.verdictNewBelowThreshold(input.diff.added.length)
  }
  return t.markdown.verdictClean
}

function advisoryLink(finding: Finding): string {
  const label = markdownCell(finding.id)
  const url = safeUrl(finding.osvUrl)
  if (!url) return label
  // Serialize spaces, angle brackets and newlines before inserting into Markdown.
  const href = new URL(url).href
    .replaceAll('(', '%28')
    .replaceAll(')', '%29')
    .replaceAll('|', '%7C')
  return `[${label}](${href})`
}
