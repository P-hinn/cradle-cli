import type { BuildAnalysis, BuildComponent } from '../core/build/types.js'
import { artifactCoverage } from '../core/build/verify.js'
import { releaseLabel } from '../core/text.js'
import { embedJson, escapeHtml } from './escape.js'
import type { Language } from './i18n/index.js'
import { REPORT_CSS } from './styles.js'
import { type ReviewTable, renderReviewTable } from './table.js'

function details(row: BuildComponent) {
  return row.evidence
    .filter((e) => e.provider !== 'lockfile' && e.provider !== 'manifest')
    .map((e) =>
      [
        e.provider,
        e.disputed ? `!${e.signal}` : e.signal,
        e.module,
        e.artifact
          ? `→ ${e.artifact}`
          : e.candidateArtifacts
            ? `→ ? (${e.candidateArtifacts.join(', ')})`
            : '',
        e.positions !== undefined ? `(${e.positions})` : '',
      ]
        .filter(Boolean)
        .join(' '),
    )
    .join(' · ')
}
export function outputsTable(analysis: BuildAnalysis, lang: Language): ReviewTable {
  const de = lang === 'de'
  const coverage = artifactCoverage(analysis)
  const names = new Map(analysis.components.map((c) => [c.ref, `${c.name}@${c.version ?? '?'}`]))
  const ids = (refs: string[]) => refs.map((ref) => names.get(ref) ?? ref).join(', ') || '—'
  return {
    title: de ? 'Paketbeiträge je Ausgabedatei' : 'Package evidence by output file',
    summary: de
      ? `${coverage.withConfirmations} mit Nachweis · ${coverage.buildOnly} nur mit Build-Hinweisen · ${coverage.unattributed} ohne positive Zuordnung`
      : `${coverage.withConfirmations} with confirmed packages · ${coverage.buildOnly} with build evidence only · ${coverage.unattributed} without positive attribution`,
    columns: de
      ? ['Datei', 'Nachgewiesen', 'Nur Build', 'Offen']
      : ['File', 'Confirmed', 'Build only', 'Unresolved'],
    rows: coverage.outputs.map((o) => [
      o.path,
      ids(o.confirmed),
      ids(o.buildOnly),
      ids(o.unresolved),
    ]),
    textRow: ([path, confirmed, buildOnly, unresolved]) => [
      path ?? '',
      `  ${de ? 'Nachgewiesen' : 'Confirmed'} · ${confirmed}`,
      ...(buildOnly === '—' ? [] : [`  ${de ? 'Nur Build' : 'Build only'} · ${buildOnly}`]),
      ...(unresolved === '—' ? [] : [`  ${de ? 'Offen' : 'Unresolved'} · ${unresolved}`]),
    ],
    notes: [
      de
        ? 'Eine Datei kann eigenen Code enthalten. Ein Paketnachweis erklärt nicht jedes Byte.'
        : 'Files can contain first-party code. A package occurrence does not account for every byte.',
    ],
  }
}

export function buildTable(analysis: BuildAnalysis, lang: Language = 'en'): ReviewTable {
  const de = lang === 'de'
  const { summary: s, project } = analysis
  return {
    title: `${de ? 'Artefaktanalyse' : 'Artifact composition'} · ${releaseLabel(project)}`,
    summary: de
      ? `${s.confirmed} nachgewiesen · ${s.excluded} ausgeschlossen · ${s.unresolved} ungeklärt · ${s.conflicts} mit Konflikten`
      : `${s.confirmed} confirmed · ${s.excluded} excluded · ${s.unresolved} unresolved · ${s.conflicts} with conflicts`,
    columns: de
      ? ['Paket', 'Version', 'Stand', 'Installation', 'Beobachtungen']
      : ['Package', 'Version', 'State', 'Installation', 'Observations'],
    rows: analysis.components.map((c) => [
      c.name,
      c.version ?? '?',
      c.state,
      c.location ?? '—',
      details(c) || '—',
    ]),
    textRow: ([name, version, state, location, detail]) => [
      `${name}@${version}  ${state}  ${location}`,
      ...(detail === '—' ? [] : [`  ${detail}`]),
    ],
    notes: [
      ...(analysis.reviewVersions
        ? [
            de
              ? 'Bei mehreren Installationen muss ein eindeutiger Bytevergleich oder ein Modulbeitrag in derselben Ausgabedatei die Zuordnung stützen.'
              : 'Maps of competing installations require a unique byte match or a matching module contribution in the same output.',
          ]
        : []),
      ...(analysis.reviewReexports
        ? [
            de
              ? 'Positionen in reinen ESM-Re-Exporten können auf erzeugten Adaptercode verweisen und gelten allein als ungeklärt.'
              : 'Mappings to pure ESM re-exports can refer to generated interop code and do not confirm a package on their own.',
          ]
        : []),
      ...(analysis.completeMetadata
        ? [
            de
              ? 'Vollständiger Umfang vom Anwender angegeben.'
              : 'Operator asserted complete build metadata.',
          ]
        : []),
      de
        ? 'Nur ARTIFACT_CONFIRMED belegt einen Beitrag zur lokalen Ausgabe.'
        : 'Only ARTIFACT_CONFIRMED identifies a contribution in the local artifacts.',
      ...analysis.issues.map((i) => `${i.code} · ${i.origin} · ${i.detail}`),
      ...analysis.components.flatMap((c) => c.conflicts.map((detail) => `${c.name} · ${detail}`)),
    ],
  }
}

/** Keep original machine-readable evidence available without requiring JavaScript. */
export function buildSection(analysis: BuildAnalysis, lang: Language = 'en') {
  const table = buildTable(analysis, lang)
  const de = lang === 'de'
  const rows = analysis.components.map((c) => {
    const items = c.evidence.map((e) =>
      [
        e.origin,
        e.disputed ? `!${e.signal}` : e.signal,
        e.reliability,
        e.sourceModule,
        e.module,
        e.artifact,
        e.candidateArtifacts ? `? (${e.candidateArtifacts.join(', ')})` : '',
        e.detail,
      ]
        .filter(Boolean)
        .join(' · '),
    )
    return `<details><summary>${escapeHtml(c.ref)} · ${escapeHtml(c.state)}</summary>
  <ul>${[...items, ...c.conflicts, ...c.uncertainties].map((v) => `<li>${escapeHtml(v)}</li>`).join('')}</ul></details>`
  })
  return (
    renderReviewTable(table, 'html') +
    renderReviewTable(outputsTable(analysis, lang), 'html') +
    `<section><h2>${de ? 'Herkunft und Unsicherheiten' : 'Evidence and uncertainty'}</h2>${rows.join('\n')}</section>`
  )
}

export function reviewHtml(table: ReviewTable, data: unknown, lang: Language = 'en') {
  return `<!doctype html>
<html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(table.title)}</title><style>${REPORT_CSS}</style></head>
<body><main class="wrap"><header class="masthead"><p class="eyebrow">Cradle</p></header>
${renderReviewTable(table, 'html')}</main>
<script type="application/json" id="cradle-data">
${embedJson(data)}
</script></body></html>\n`
}
