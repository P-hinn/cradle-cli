import type { BuildComparison, BuildInputDelta, BuildOutputChange } from '../core/build/compare.js'
import type { SbomQuality } from '../core/build/quality.js'
import type { ArtifactVerification, FileDelta } from '../core/build/verify.js'
import { releaseLabel } from '../core/text.js'
import type { Language } from './i18n/index.js'
import type { ReviewTable } from './table.js'

function deltaRows(files: (FileDelta | BuildInputDelta)[], de: boolean) {
  const changes = { added: 'hinzugefügt', removed: 'entfernt', changed: 'geändert' }
  const side = (hash: string | null, path?: string) =>
    [path, hash?.slice(0, 16)].filter(Boolean).join(' · ') || '—'
  return files.map((f) => [
    'provider' in f ? `${f.provider} · ${f.path}` : f.path,
    de ? changes[f.change] : f.change,
    side(f.before, 'beforeArtifactPath' in f ? f.beforeArtifactPath : undefined),
    side(f.after, 'afterArtifactPath' in f ? f.afterArtifactPath : undefined),
  ])
}
function gates(failures: readonly string[], de: boolean) {
  return failures.length
    ? [`${de ? 'Ausgelöste Regeln' : 'Triggered rules'} · ${failures.join(', ')}`]
    : []
}
function comparisonNotes(match: SbomQuality['comparison'], de: boolean) {
  if (!match) return []
  const lines = [
    de
      ? `${match.covered} von ${match.confirmed} nachgewiesenen Paketversionen in der SBOM.`
      : `${match.covered} of ${match.confirmed} confirmed package versions in the SBOM.`,
  ]
  const binding = de
    ? {
        match: 'stimmen überein',
        different: 'weichen ab',
        invalid: 'sind ungültig',
        unreported: 'wurden nicht angegeben',
      }[match.binding]
    : match.binding
  lines.push(
    de
      ? `Prüfsummen für Artefakte, Graph und Herkunft in der SBOM ${binding}.`
      : `SBOM artifact, graph and evidence checksums · ${binding}.`,
  )
  if (match.inventoryMatches !== undefined) {
    const same = match.inventoryMatches
    lines.push(
      de
        ? `Komponenten und Herkunftsnachweise ${same ? 'stimmen überein' : 'weichen ab'}.`
        : `Component inventory and provenance ${same ? 'match' : 'differ'}.`,
    )
  }
  if (!match.projectMatches)
    lines.push(de ? 'Abweichendes Produkt oder Version.' : 'Product name or version differs.')
  for (const id of match.missing)
    lines.push(`${de ? 'Fehlt in der SBOM' : 'Missing from the SBOM'} · ${id}`)
  for (const id of match.differentVersions)
    lines.push(`${de ? 'Andere Version angegeben' : 'Different version listed'} · ${id}`)
  for (const id of match.excluded)
    lines.push(`${de ? 'Ausgeschlossen, aber gelistet' : 'Excluded but listed'} · ${id}`)
  if (match.unverified.length)
    lines.push(
      de
        ? `${match.unverified.length} Angaben ohne Bestätigung.`
        : `${match.unverified.length} unverified claims.`,
    )
  return lines
}

function requirementNotes(report: ArtifactVerification, de: boolean) {
  const outcome = de
    ? {
        met: 'erfüllt',
        contradicted: 'widerlegt',
        missing: 'kein Eintrag',
        unresolved: 'ungeklärt',
        unverified: 'Dateien nicht verifiziert',
      }
    : {
        met: 'met',
        contradicted: 'contradicted',
        missing: 'no matching record',
        unresolved: 'unresolved',
        unverified: 'files not verified',
      }
  const expected = de
    ? { confirmed: 'Nachweis', excluded: 'Ausschluss' }
    : { confirmed: 'Require confirmation', excluded: 'Require exclusion' }
  return (report.requirements ?? []).map((r) => {
    const states = [...new Set(r.matches.map((c) => c.state))].join(', ')
    return [expected[r.expected], r.purl, outcome[r.status], states].filter(Boolean).join(' · ')
  })
}

export function verificationTable(
  report: ArtifactVerification,
  match: SbomQuality['comparison'],
  failures: string[],
  lang: Language,
): ReviewTable {
  const de = lang === 'de'
  const status = de
    ? { match: 'identisch', different: 'abweichend', unverifiable: 'nicht prüfbar' }[report.status]
    : report.status
  return {
    title: `${de ? 'Dateiprüfung' : 'Artifact verification'} · ${report.project.name}`,
    summary: de
      ? `${status} · ${report.actualFiles} Dateien · ${report.changes.length} Änderungen · ${report.evidence.unresolved} ungeklärte Komponenten`
      : `${status} · ${report.actualFiles} files · ${report.changes.length} changes · ${report.evidence.unresolved} unresolved components`,
    columns: de
      ? ['Datei', 'Änderung', 'SHA-256 vorher (kurz)', 'SHA-256 jetzt (kurz)']
      : ['File', 'Change', 'Previous SHA-256 prefix', 'Current SHA-256 prefix'],
    rows: deltaRows(report.changes, de),
    notes: [
      de
        ? 'Vergleich mit der gespeicherten Momentaufnahme. Herkunft und Aktualität der Eingabe separat prüfen.'
        : 'Compared against the supplied snapshot. Verify the origin and freshness of that snapshot separately.',
      de
        ? `Referenz · ${report.referenceCoverage.withConfirmations} von ${report.referenceCoverage.outputs.length} Nutzdateien mit Paketnachweis.`
        : `Reference snapshot · ${report.referenceCoverage.withConfirmations} of ${report.referenceCoverage.outputs.length} payload files with confirmed packages.`,
      ...requirementNotes(report, de),
      ...comparisonNotes(match, de),
      ...gates(failures, de),
    ],
  }
}
export function comparisonTable(
  report: BuildComparison,
  failures: string[],
  lang: Language,
): ReviewTable {
  const de = lang === 'de'
  const context = (s: BuildComparison['settings']['before']) =>
    [
      s.directory,
      s.method,
      s.scope,
      ...(s.reviewReexports ? [de ? 'Re-Exporte geprüft' : 're-export review'] : []),
      ...(s.reviewVersions ? [de ? 'Versionszuordnung geprüft' : 'version review'] : []),
      s.completeMetadata ? (de ? 'vollständig' : 'closed') : de ? 'offen' : 'open',
    ].join(' · ')
  const label = (c: BuildComparison['components'][number]['before']) =>
    c ? `${c.version ?? '?'} · ${c.state}` : '—'
  const attribution = (value: BuildOutputChange['before']) => {
    if (value === 'confirmed') return de ? 'Nachgewiesen' : 'Confirmed'
    if (value === 'buildOnly') return de ? 'Nur Build' : 'Build only'
    if (value === 'unresolved') return de ? 'Ungeklärt' : 'Unresolved'
    return de ? 'Keine Zuordnung' : 'No attribution'
  }
  return {
    title: `${de ? 'Build-Vergleich' : 'Build comparison'} · ${releaseLabel(report.before)} → ${releaseLabel(report.after)}`,
    summary: de
      ? `${report.components.length} geänderte Komponenten · ${report.unchanged} unverändert · ${report.files.length} Dateiänderungen · ${report.inputs.length} geänderte Eingaben`
      : `${report.components.length} changed components · ${report.unchanged} unchanged · ${report.files.length} file changes · ${report.inputs.length} changed inputs`,
    columns: de
      ? ['Paket oder Datei', 'Änderung', 'Vorher', 'Nachher']
      : ['Package or file', 'Change', 'Before', 'After'],
    rows: [
      ...report.components.flatMap((c) => {
        const name = c.before?.name ?? c.after?.name ?? '—'
        return [
          [name, c.kinds.join(', '), label(c.before), label(c.after)],
          ...(c.outputChanges ?? []).map((change) => [
            `${name} · ${change.path}`,
            de ? 'Dateinachweis' : 'Output evidence',
            attribution(change.before),
            attribution(change.after),
          ]),
        ]
      }),
      ...deltaRows(report.files, de),
      ...deltaRows(report.inputs, de),
      ...(report.kinds.includes('scope')
        ? [
            [
              de ? 'Umfang' : 'Scope',
              'scope',
              context(report.settings.before),
              context(report.settings.after),
            ],
          ]
        : []),
    ],
    notes: [
      de
        ? 'Ein verlorener Nachweis ist kein Ausschluss.'
        : 'A lost confirmation leaves delivery undecided.',
      ...(report.graphChanged
        ? [de ? 'Der Abhängigkeitsgraph hat sich geändert.' : 'The dependency graph changed.']
        : []),
      ...(report.kinds.length ? [report.kinds.join(', ')] : []),
      ...gates(failures, de),
    ],
  }
}
export function qualityTable(q: SbomQuality, failures: string[], lang: Language): ReviewTable {
  const de = lang === 'de'
  const { counts: c } = q
  const flag = (value: boolean) => (value ? (de ? 'ja' : 'yes') : de ? 'nein' : 'no')
  return {
    title: `${de ? 'SBOM-Qualität' : 'SBOM quality'} · ${releaseLabel(q.project)}`,
    summary: de
      ? `${c.identified} identifiziert · ${c.unidentified} nicht zugeordnet · ${c.licenses} Lizenzen · ${c.checksums} Prüfsummen · ${c.documented} mit Herkunftsangaben`
      : `${c.identified} identified · ${c.unidentified} unidentified · ${c.licenses} licenses · ${c.checksums} checksums · ${c.documented} with provenance`,
    columns: de
      ? ['Paket', 'Lizenz', 'Prüfsumme', 'Verbunden', 'Herkunft', 'Abgleich']
      : ['Package', 'License', 'Checksum', 'Linked', 'Provenance', 'Match'],
    rows: q.components.map((c) => [
      `${c.name}@${c.version}`,
      flag(c.license),
      flag(c.checksum),
      flag(c.linked),
      flag(c.documented),
      c.match,
    ]),
    notes: [
      de
        ? 'Feldbelegung und Vergleich mit der Analyse. Keine Konformitätsbewertung.'
        : 'Field coverage and evidence comparison. This is not a conformity assessment.',
      ...comparisonNotes(q.comparison, de),
      ...q.notes,
      ...gates(failures, de),
    ],
  }
}
