import type { HistoryPoint } from '../core/history.js'
import { releaseLabel } from '../core/text.js'
import { escapeHtml } from './escape.js'
import type { Language } from './i18n/index.js'
import { type ReviewTable, renderReviewTable } from './table.js'

export function historyTable(
  points: HistoryPoint[],
  lang: Language = 'en',
  filtered = false,
): ReviewTable {
  const de = lang === 'de'
  return {
    title: de ? 'Scanverlauf' : 'Scan history',
    summary: de
      ? 'Δ vergleicht aktive Befunde mit dem vorherigen Online-Scan desselben Produkts, Umfangs und Quelltyps.'
      : 'Δ compares active findings with the previous online scan for the same product, scope and source type.',
    columns: de
      ? [
          'Zeit (UTC)',
          'Produkt',
          'Umfang',
          'Quelle',
          'Pakete',
          'Aktiv',
          'Δ',
          'Kritisch',
          'Hoch',
          'Mit Fix',
          'VEX',
          'Ohne Lizenzangabe',
          'Offene Checks',
        ]
      : [
          'Time (UTC)',
          'Product',
          'Scope',
          'Source',
          'Packages',
          'Active',
          'Δ',
          'Critical',
          'High',
          'Fixable',
          'VEX',
          'Missing licenses',
          'Open checks',
        ],
    rows: points.map((p) => {
      const v = p.vulnerabilities
      const delta = p.activeDelta
      return [
        new Date(p.timestamp).toISOString().slice(0, 16).replace('T', ' '),
        releaseLabel(p.project),
        de ? (p.scope === 'all' ? 'Alle' : 'Produktion') : p.scope,
        p.source === 'sbom' ? 'SBOM' : 'Lockfile',
        String(p.components),
        String(v?.active ?? 'offline'),
        delta === null ? '—' : `${delta > 0 ? '+' : ''}${delta}`,
        String(v?.critical ?? '—'),
        String(v?.high ?? '—'),
        String(v?.fixable ?? '—'),
        String(v?.suppressed ?? '—'),
        String(p.missingLicenses),
        String(p.openChecks),
      ]
    }),
    textRow: ([
      time,
      product,
      scope,
      source,
      count,
      active,
      delta,
      critical,
      high,
      fixable,
      vex,
      missing,
      open,
    ]) => [
      `${time} UTC · ${product} · ${scope} · ${source}`,
      de
        ? `  Aktiv ${active} (Δ ${delta}) · Kritisch ${critical} · Hoch ${high} · Mit Fix ${fixable} · VEX ${vex}`
        : `  Active ${active} (Δ ${delta}) · Critical ${critical} · High ${high} · Fixable ${fixable} · VEX ${vex}`,
      de
        ? `  Pakete ${count} · Ohne Lizenzangabe ${missing} · Offene Checks ${open}`
        : `  Packages ${count} · Missing licenses ${missing} · Open checks ${open}`,
    ],
    notes: points.length
      ? []
      : filtered
        ? [de ? 'Keine Scans entsprechen den Filtern.' : 'No scans match these filters.']
        : [
            de
              ? 'Mit scan --history den ersten Eintrag speichern.'
              : 'Run scan --history to save the first entry.',
          ],
  }
}

/** The table carries the exact values, including gaps. The chart never draws
 * a zero-height observation for an offline run. */
export function historySection(points: HistoryPoint[], lang: Language = 'en'): string {
  const table = historyTable(points, lang)
  const max = Math.max(1, ...points.map((p) => p.vulnerabilities?.active ?? 0))
  const bars = points
    .map((p) => {
      const v = p.vulnerabilities
      const caption = new Date(p.timestamp).toISOString().slice(5, 10)
      const value = v ? String(v.active) : '—'
      const bar = v
        ? `<span class="trend-bar" style="height:${(100 * v.active) / max}%"></span>`
        : '<span class="trend-gap">offline</span>'
      return `<div class="trend-point"><b>${value}</b><div class="trend-track">${bar}</div><span>${caption}</span></div>`
    })
    .join('')
  const heading = lang === 'de' ? 'Aktive Befunde pro Scan' : 'Active findings per scan'
  return `<section><h2>${escapeHtml(table.title)}</h2>
  <p class="section-note">${escapeHtml(heading)}</p>
  <div class="trend" aria-hidden="true">${bars}</div>
  <details open><summary>${lang === 'de' ? 'Alle Messwerte' : 'All measurements'}</summary>
  ${renderReviewTable({ ...table, title: lang === 'de' ? 'Messwerte' : 'Measurements' }, 'html')}</details></section>`
}
