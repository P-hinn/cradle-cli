import { join } from 'node:path'
import { CradleError } from '../core/errors.js'
import { parseJson } from '../core/json.js'
import { readTextFile } from '../core/utf8.js'
import { isRecord } from '../core/validation.js'
import { canonicalProductId } from '../core/vex/scope.js'
import {
  ARTIFACT_SCHEMA_VERSION,
  type Finding,
  type FindingsDocument,
  SEVERITY_ORDER,
} from '../types/index.js'

function strings(value: unknown) {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

// Only the fields used for attribution, VEX statements and drafts are needed.
// Check all candidates before selecting one, including prior suppressions.
function usable(finding: Finding) {
  const c = finding?.component
  const cvss = finding?.cvss
  return (
    typeof finding?.id === 'string' &&
    finding.id.trim() !== '' &&
    strings(finding.aliases) &&
    strings(finding.path) &&
    typeof finding.summary === 'string' &&
    typeof finding.osvUrl === 'string' &&
    SEVERITY_ORDER.includes(finding.severity) &&
    typeof c?.name === 'string' &&
    c.name.trim() !== '' &&
    typeof c.version === 'string' &&
    c.version.trim() !== '' &&
    typeof c.purl === 'string' &&
    c.purl.trim() !== '' &&
    (finding.fixedIn === undefined || typeof finding.fixedIn === 'string') &&
    (cvss === undefined ||
      (Number.isFinite(cvss?.score) &&
        typeof cvss.version === 'string' &&
        typeof cvss.vector === 'string'))
  )
}

/** Read the scan that produced the report. Never contact an advisory service. */
export async function savedFindings(outputDir: string, purpose: 'notify' | 'suppress') {
  const path = join(outputDir, 'findings.json')
  let document: FindingsDocument
  try {
    document = parseJson(await readTextFile(path), path) as FindingsDocument
  } catch (cause) {
    if (cause instanceof CradleError) throw cause
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT')
      throw new CradleError(
        `No findings file at ${path}`,
        purpose === 'notify'
          ? 'Run `cradle scan` first. notify uses a local file so a 24-hour clock never waits on an API.'
          : 'Run `cradle scan` first. A suppression must refer to a recorded finding.',
      )
    throw new CradleError(
      `Cannot read valid JSON from ${path}`,
      'Re-run `cradle scan` to rewrite it.',
      { cause },
    )
  }
  if (
    !isRecord(document) ||
    document.schemaVersion !== ARTIFACT_SCHEMA_VERSION ||
    typeof document.project?.name !== 'string' ||
    typeof document.project.version !== 'string' ||
    typeof document.packageManager !== 'string' ||
    !Array.isArray(document.findings) ||
    !document.findings.every(usable) ||
    !Array.isArray(document.suppressed) ||
    !document.suppressed.every(usable)
  )
    throw new CradleError(
      `Invalid or unsupported findings document at ${path}`,
      'Re-run `cradle scan` before selecting an advisory.',
    )
  return document
}

export function selectFindings(document: FindingsDocument, id: string, requested?: string) {
  const wanted = id.toUpperCase()
  const matching = [...document.findings, ...document.suppressed].filter(
    (f) =>
      f.id.toUpperCase() === wanted || f.aliases.some((alias) => alias.toUpperCase() === wanted),
  )
  if (requested === undefined || !matching.length) return matching
  const purl = canonicalProductId(requested)
  const selected = matching.filter((f) => canonicalProductId(f.component.purl) === purl)
  if (!selected.length)
    throw new CradleError(
      `${id} does not affect ${requested}`,
      `It affects: ${[...new Set(matching.map((f) => f.component.purl))].join(', ')}.`,
    )
  return selected
}
