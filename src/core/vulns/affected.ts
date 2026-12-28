import semver, { type SemVer } from 'semver'
import { isRecord } from '../validation.js'
import type { OsvAffected, OsvRange, OsvVulnerability } from './osv-types.js'

interface Interval {
  from: SemVer
  until: SemVer | undefined
  inclusive: boolean
}

const first = new semver.SemVer('0.0.0-0')
const boundaries = ['introduced', 'fixed', 'last_affected', 'limit'] as const
type Change = { version: SemVer; kind: Exclude<(typeof boundaries)[number], 'limit'> }

function release(raw: string) {
  return typeof raw === 'string' && raw.trim() === raw ? semver.parse(raw) : null
}

/** A proposed upgrade must advance a known installed release. */
export function upgradeCandidate(from: string, to: string | undefined) {
  if (!to) return
  const proposed = release(to)
  const installed = release(from)
  if (proposed && installed && proposed.compare(installed) > 0) return to
}

/** Network responses, cached records and direct API inputs share the
 * same event shape. A single event must describe one boundary. */
export function rangeEvent(value: unknown) {
  if (!isRecord(value)) return
  const keys = boundaries.filter((key) => value[key] !== undefined)
  const kind = keys[0]
  if (!kind || keys.length !== 1) return
  const raw = value[kind]
  if (typeof raw === 'string' && raw) return { kind, raw }
}

// OSV describes changes in version order, even when the JSON lists them
// out of order. Use only npm version ranges and never interpret Git objects
// as registry releases. See https://ossf.github.io/osv-schema/#evaluation
function timeline(range: OsvRange) {
  if (!['SEMVER', 'ECOSYSTEM'].includes(range.type) || !range.events?.length) return
  const changes: Change[] = []
  let ceiling: SemVer | undefined
  let unlimited = false
  let fixed = false
  let last = false
  for (const event of range.events) {
    const parsed = rangeEvent(event)
    if (!parsed) return
    const { kind, raw } = parsed
    if (kind === 'limit' && raw.includes('*')) {
      unlimited = true
      continue
    }
    if (range.type === 'SEMVER' && raw.startsWith('v')) return
    const version = kind === 'introduced' && raw === '0' ? first : release(raw)
    if (!version) return
    if (kind === 'limit') {
      // Before any of the limits is sufficient, so the largest wins.
      if (!ceiling || version.compare(ceiling) > 0) ceiling = version
    } else {
      fixed ||= kind === 'fixed'
      last ||= kind === 'last_affected'
      changes.push({ kind, version })
    }
  }
  if (fixed && last) return
  if (unlimited) ceiling = undefined
  const complete = changes.some((e) => e.kind === 'introduced')
  // Some partial exports contain only a fix hint. Keep it as a candidate
  // for plan verification without inferring which versions are affected.
  if (!complete) {
    if (!fixed || ceiling || unlimited) return
    return { complete, intervals: [], fixes: changes.map((e) => e.version) }
  }
  const intervals: Interval[] = []
  const fixes: SemVer[] = []
  let from: SemVer | undefined
  // At equal boundaries, reopen the interval after a fix. A last affected
  // version remains included through that release.
  const order = { fixed: 0, introduced: 1, last_affected: 2 }
  changes.sort((a, b) => a.version.compare(b.version) || order[a.kind] - order[b.kind])
  for (const { kind, version } of changes) {
    if (ceiling) {
      const bound = version.compare(ceiling)
      // A fix at the limit closes the interval at exactly the same point.
      if (bound > 0 || (bound === 0 && kind !== 'fixed')) break
    }
    if (kind === 'introduced') from ??= version
    else if (from) {
      intervals.push({ from, until: version, inclusive: kind === 'last_affected' })
      if (kind === 'fixed') fixes.push(version)
      from = undefined
    }
  }
  if (from) intervals.push({ from, until: ceiling, inclusive: false })
  return { complete, intervals, fixes }
}

function past(interval: Interval, version: SemVer) {
  if (!interval.until) return false
  const order = version.compare(interval.until)
  return order > 0 || (order === 0 && !interval.inclusive)
}

// Sweep the ordered intervals once. A fix in one range may itself be
// affected by a different range or an explicit version list.
function firstCandidate(
  current: SemVer,
  fixes: SemVer[],
  intervals: Interval[],
  versions: Set<string>,
) {
  if (!fixes.length) return undefined
  fixes.sort((a, b) => a.compare(b))
  intervals.sort((a, b) => a.from.compare(b.from))
  let index = 0
  for (const fix of fixes) {
    if (fix.compare(current) <= 0 || versions.has(fix.version)) continue
    let interval = intervals[index]
    while (interval && past(interval, fix)) interval = intervals[++index]
    if (!interval || interval.from.compare(fix) > 0) return fix.raw
  }
  return undefined
}

/** Scope package-level details without ever removing an OSV batch finding.
 * Where the release association is uncertain, keep the available scores. */
export function npmReleases(
  vulnerability: OsvVulnerability,
  component: { name: string; version: string },
) {
  const entries = (vulnerability.affected ?? []).filter(
    (a) => a.package?.ecosystem === 'npm' && a.package.name === component.name,
  )
  const current = release(component.version)
  if (!current || !entries.length) return { entries, fixedIn: undefined }
  const scoped: OsvAffected[] = []
  const versions = new Set<string>()
  const intervals: Interval[] = []
  const fixes: SemVer[] = []
  let covered = false
  let partialHint = false
  for (const entry of entries) {
    let matched = false
    let complete = !!(entry.ranges?.length || entry.versions?.length)
    for (const text of entry.versions ?? []) {
      const value = release(text)
      if (!value) {
        complete = false
        continue
      }
      versions.add(value.version)
      if (current.compare(value) === 0) matched = true
    }
    for (const range of entry.ranges ?? []) {
      const parsed = timeline(range)
      if (!parsed) {
        complete = false
        continue
      }
      if (!parsed.complete) {
        complete = false
        partialHint = true
      }
      for (const interval of parsed.intervals) {
        intervals.push(interval)
        if (interval.from.compare(current) <= 0 && !past(interval, current)) matched = true
      }
      for (const fix of parsed.fixes) fixes.push(fix)
    }
    if (matched || !complete) scoped.push(entry)
    if (matched) covered = true
  }
  return {
    entries: covered ? scoped : entries,
    fixedIn:
      covered || partialHint ? firstCandidate(current, fixes, intervals, versions) : undefined,
  }
}
