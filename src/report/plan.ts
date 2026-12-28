import { releaseLabel } from '../core/text.js'
import type { UpgradePlan, UpgradeStep } from '../core/vulns/plan.js'
import { type Language, strings } from './i18n/index.js'
import type { ReviewTable } from './table.js'

export function planTable(plan: UpgradePlan, lang: Language = 'en'): ReviewTable {
  const de = lang === 'de'
  const t = strings(lang)
  const actions: Record<UpgradeStep['action'], string> = de
    ? {
        upgrade: 'Aktualisieren',
        'review-parent': 'Übergeordnete Pakete prüfen',
        'review-target': 'Zielversion prüfen',
        'review-manifest': 'Manifest prüfen',
        'no-fix': 'Kein Fix angegeben',
        'review-supplier': 'Lieferanten kontaktieren',
        'review-registry': 'npm-Verfügbarkeit oder Abkündigung prüfen',
      }
    : {
        upgrade: 'Upgrade',
        'review-parent': 'Review parent packages',
        'review-target': 'Review candidate',
        'review-manifest': 'Review manifest',
        'no-fix': 'No fix listed',
        'review-supplier': 'Contact supplier',
        'review-registry': 'Check npm availability or deprecation',
      }
  const commands = plan.steps.filter((step) => step.command).length
  const notes = [
    ...plan.priorityUnavailable,
    ...plan.notes.map((note) => `${note.subject} · ${t.notes.label[note.kind]}`),
  ]
  if (commands)
    notes.push(
      de
        ? 'Befehle pinnen exakte Versionen. Vorher Kompatibilität prüfen und danach Tests und Scan wiederholen.'
        : 'Commands pin exact versions. Check compatibility first, then rerun tests and the scan.',
    )
  if (plan.steps.some((step) => step.checkedTargets.length))
    notes.push(
      de
        ? 'OSV wurde für jede Zielversion abgefragt. Neue Unterabhängigkeiten sind ungeprüft.'
        : 'OSV was queried for every candidate. The resulting dependency tree is unverified.',
    )
  return {
    title: `${de ? 'Maßnahmenplan' : 'Upgrade plan'} · ${releaseLabel(plan.project)}`,
    summary: de
      ? `${plan.steps.length} ${plan.steps.length === 1 ? 'betroffene Paketversion' : 'betroffene Paketversionen'} · ${commands} ${commands === 1 ? 'Befehlsvorschlag' : 'Befehlsvorschläge'}`
      : `${plan.steps.length} affected package ${plan.steps.length === 1 ? 'version' : 'versions'} · ${commands} suggested ${commands === 1 ? 'command' : 'commands'}`,
    columns: de
      ? ['Priorität', 'Paket', 'Ziel', 'Befunde', 'Nächster Schritt']
      : ['Priority', 'Package', 'Target', 'Advisories', 'Next step'],
    rows: plan.steps.map((step) => {
      const action = [step.command ?? actions[step.action]]
      if (step.action === 'review-parent')
        action.push((step.via.length ? step.via : step.parents).join(', '))
      if (step.targetAdvisories.length)
        action.push(`${de ? 'Am Ziel' : 'At target'} · ${step.targetAdvisories.join(', ')}`)
      if (step.withoutFix.length && step.target)
        action.push(`${actions['no-fix']} · ${step.withoutFix.join(', ')}`)
      if (step.checkedTargets.length > 1) {
        const path = step.checkedTargets
          .map((check) => `${check.version} (${check.advisories.length})`)
          .join(' → ')
        action.push(`${de ? 'OSV-Befunde' : 'OSV findings'} · ${path}`)
      }
      return [
        `${step.knownExploited ? 'KEV · ' : ''}${t.severity[step.severity]}`,
        `${step.name}@${step.from}`,
        step.target ? `${step.target} (${step.change})` : '—',
        step.advisories.join(', '),
        action.filter(Boolean).join(' · '),
      ]
    }),
    textRow: ([priority, pkg, target, ids, next], index) => {
      const lines = [`${index + 1}. ${pkg} → ${target} · ${priority}`]
      const [action, ...detail] = (next ?? '').split(' · ')
      lines.push(`   ${action}`)
      if (detail.length) lines.push(`   ${detail.join(' · ')}`)
      const advisories = (ids ?? '').split(', ')
      for (let i = 0; i < advisories.length; i += 3) {
        lines.push(`   ${advisories.slice(i, i + 3).join(', ')}`)
      }
      return lines
    },
    notes,
  }
}
