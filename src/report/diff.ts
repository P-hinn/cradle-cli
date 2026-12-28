import type { ChangeKind, PackageSnapshot, SbomDiff } from '../core/sbom/diff.js'
import { releaseLabel } from '../core/text.js'
import type { Language } from './i18n/index.js'
import type { ReviewTable } from './table.js'

const german: Record<ChangeKind, string> = {
  added: 'Neu',
  removed: 'Entfernt',
  major: 'Major',
  minor: 'Minor',
  patch: 'Patch',
  version: 'Version',
  downgrade: 'Downgrade',
  license: 'Lizenz',
  integrity: 'Prüfsumme',
  copies: 'Installationen',
  relationship: 'Abhängigkeiten',
  incomplete: 'Unvollständig',
}

export function diffTable(
  diff: SbomDiff,
  failures: ChangeKind[] = [],
  lang: Language = 'en',
): ReviewTable {
  const de = lang === 'de'
  const label = (kind: ChangeKind) => (de ? german[kind] : kind)
  const { before, after, added, removed, changed, unchanged } = diff
  const rows: string[][] = []
  const describe = (item: PackageSnapshot) => item.licenses.join(', ')
  for (const item of added)
    rows.push([item.name, '—', item.version, label('added'), describe(item)])
  for (const item of removed)
    rows.push([item.name, item.version, '—', label('removed'), describe(item)])
  for (const { before: a, after: b, kinds } of changed) {
    const detail = []
    if (kinds.includes('license'))
      detail.push(
        describe(a) === describe(b)
          ? de
            ? 'Lizenzangaben pro Installation geändert'
            : 'License declarations changed across copies'
          : `${describe(a)} → ${describe(b)}`,
      )
    if (kinds.includes('copies')) detail.push(`×${a.copies} → ×${b.copies}`)
    if (kinds.includes('integrity'))
      detail.push(
        de ? 'Prüfsummen für dieselbe Version prüfen' : 'Review hashes for the same version',
      )
    const previousDetails = detail.length
    if (a.direct !== b.direct)
      detail.push(
        b.direct ? (de ? 'jetzt direkt' : 'now direct') : de ? 'jetzt transitiv' : 'now transitive',
      )
    if (a.dev !== b.dev)
      detail.push(
        b.dev
          ? de
            ? 'nur Entwicklung'
            : 'development only'
          : de
            ? 'jetzt Produktion'
            : 'now production',
      )
    if (kinds.includes('relationship')) {
      if (a.optional !== b.optional)
        detail.push(
          b.optional
            ? de
              ? 'jetzt als optional markiert'
              : 'now marked optional'
            : de
              ? 'nicht mehr als optional markiert'
              : 'no longer marked optional',
        )
      for (const [field, prefix] of [
        ['devDependencies', 'dev '],
        ['optionalDependencies', 'optional '],
        ['dependencies', ''],
      ] as const) {
        const old = new Set(a[field])
        const next = new Set(b[field])
        for (const ref of old) if (!next.has(ref)) detail.push(`− ${prefix}${ref}`)
        for (const ref of next) if (!old.has(ref)) detail.push(`+ ${prefix}${ref}`)
      }
      if (detail.length === previousDetails)
        detail.push(
          de
            ? 'Abhängigkeiten oder Umfang pro Installation geändert'
            : 'Dependencies or scope changed across copies',
        )
    }
    rows.push([
      a.name,
      a.version,
      b.version,
      kinds.map(label).join(', '),
      detail.join(' · ') || '—',
    ])
  }
  const notes: string[] = []
  if (before.name !== after.name || before.scope !== after.scope)
    notes.push(
      de ? 'Produkt oder Umfang weicht ab.' : 'Product or scope differs between the two inputs.',
    )
  for (const product of [before, after])
    for (const note of product.notes)
      notes.push(`${releaseLabel(product)} · ${note.subject} · ${note.kind}`)
  if (failures.length)
    notes.push(`${de ? 'Blockiert durch' : 'Blocked by'} ${failures.map(label).join(', ')}`)
  return {
    title: `${de ? 'SBOM-Vergleich' : 'SBOM comparison'} · ${releaseLabel(before)} → ${releaseLabel(after)}`,
    summary: de
      ? `${added.length} neu · ${removed.length} entfernt · ${changed.length} geändert · ${unchanged} unverändert`
      : `${added.length} added · ${removed.length} removed · ${changed.length} changed · ${unchanged} unchanged`,
    columns: de
      ? ['Paket', 'Vorher', 'Nachher', 'Änderung', 'Details']
      : ['Package', 'Before', 'After', 'Change', 'Details'],
    rows,
    notes,
  }
}
