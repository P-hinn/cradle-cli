import type { LicenseReason, LicenseReport } from '../core/sbom/policy.js'
import { releaseLabel } from '../core/text.js'
import { type Language, strings } from './i18n/index.js'
import type { ReviewTable } from './table.js'

export function licenseTable(
  report: LicenseReport,
  lang: Language = 'en',
  issuesOnly = false,
): ReviewTable {
  const de = lang === 'de'
  const { allowed, review, blocked } = report.counts
  const reasons: Record<LicenseReason, string> = de
    ? {
        declared: 'Deklariert',
        denied: 'Ausgeschlossen',
        'not-listed': 'Nicht freigegeben',
        unknown: 'Unbekannte Angabe',
        missing: 'Fehlende Angabe',
        unresolved: 'Nicht aufgelöst',
      }
    : {
        declared: 'Declared',
        denied: 'Denied',
        'not-listed': 'Outside allow list',
        unknown: 'Unrecognized',
        missing: 'Missing',
        unresolved: 'Unresolved',
      }
  const labels = de
    ? { allowed: report.policy ? 'Erlaubt' : 'Erfasst', blocked: 'Blockiert', review: 'Prüfen' }
    : { allowed: report.policy ? 'Allowed' : 'Recorded', blocked: 'Blocked', review: 'Review' }
  const title = report.policy
    ? de
      ? 'Lizenzrichtlinie'
      : 'License policy'
    : de
      ? 'Lizenzinventar'
      : 'License inventory'
  return {
    title: `${title} · ${releaseLabel(report.project)}`,
    summary: `${labels.blocked} ${blocked} · ${labels.review} ${review} · ${labels.allowed} ${allowed}`,
    columns: de
      ? ['Paket', 'Version', 'Lizenz', 'Ergebnis', 'Grund']
      : ['Package', 'Version', 'License', 'Decision', 'Reason'],
    rows: report.entries
      .filter((e) => !issuesOnly || e.decision !== 'allowed')
      .map((e) => [
        e.name,
        e.version || '—',
        e.partial
          ? strings(lang).licences.partial(e.licenses.join(', '))
          : e.licenses.join(' AND ') || '—',
        labels[e.decision],
        e.reasons.map((reason) => reasons[reason]).join(', '),
      ]),
    notes: [],
  }
}
