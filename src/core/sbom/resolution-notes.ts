import type { ResolveNote, ResolveNoteKind } from '../../types/index.js'
import { CradleError } from '../errors.js'
import { parseJson } from '../json.js'
import { isRecord } from '../validation.js'

export const RESOLUTION_NOTES = 'cradle:resolution:notes'

const messages: Record<ResolveNoteKind, string> = {
  'git-dependency': 'resolved from a Git source',
  'local-dependency': 'local dependency',
  'aliased-dependency': 'installed under an alias',
  'patched-dependency': 'locally patched dependency',
  'unresolved-dependency': 'missing dependency',
  'bundled-dependency': 'bundled with another package',
  'non-npm-component': 'component outside the npm inventory',
  'unidentified-component': 'incomplete package identity',
}

// Never forward free-form diagnostics, requesters, paths or URL parameters.
// A supplier may use a complete download URL as an unidentified subject.
function packageLabel(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 512 &&
    /^(?:@[\w.~-]+\/)?[\w~-][\w.~-]*(?:@[\w.+~-]+)?$/.test(value)
  )
}

export function serializeNotes(notes: readonly ResolveNote[]): string {
  return JSON.stringify(
    notes.map(({ kind, subject }) => (packageLabel(subject) ? { kind, subject } : { kind })),
  )
}

export function invalidNotes() {
  return new CradleError(
    'Invalid SBOM resolution notes.',
    `Check the ${RESOLUTION_NOTES} metadata or regenerate the SBOM.`,
  )
}

function isKind(value: unknown): value is ResolveNoteKind {
  return typeof value === 'string' && Object.hasOwn(messages, value)
}

/** A transcode must not turn a reported omission into a clean inventory.
 * Prefer diagnostics the reader can reconstruct, e.g. a versionless workspace. */
export function appendReportedNotes(notes: ResolveNote[], raw: string | undefined) {
  if (raw === undefined) return
  let value: unknown
  try {
    value = parseJson(raw)
  } catch {
    throw invalidNotes()
  }
  if (!Array.isArray(value)) throw invalidNotes()
  const reconstructed = new Set(notes.map((note) => `${note.kind}\0${note.subject}`))
  for (const item of value) {
    if (
      !isRecord(item) ||
      !isKind(item.kind) ||
      (item.subject !== undefined && !packageLabel(item.subject))
    )
      throw invalidNotes()
    const { kind } = item
    const subject = item.subject ?? '(label omitted)'
    if (reconstructed.has(`${kind}\0${subject}`)) continue
    notes.push({
      kind,
      subject,
      reported: true,
      message: `Source inventory reported ${subject} (${messages[kind]}).`,
      hint: 'Review the original scan for installation paths and the source of this note.',
    })
  }
}
