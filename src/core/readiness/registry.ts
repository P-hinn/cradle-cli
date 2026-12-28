import type { ResolvedComponent } from '../../types/index.js'
import { forEachLimited } from '../concurrency.js'
import { parseJson } from '../json.js'
import { readResponseText } from '../utf8.js'
import { isoTimestamp, isRecord } from '../validation.js'
import type { VulnCache } from '../vulns/cache.js'

const REGISTRY = 'https://registry.npmjs.org'

export interface PackageFacts {
  /** False when a release date was found but the version manifest was unavailable. */
  deprecationChecked?: boolean
  /** The deprecation message the registry carries for the installed version. */
  deprecated?: string
  /** When the package last published any version. */
  lastPublish?: string
}

export interface RegistryOptions {
  fetch: typeof globalThis.fetch
  cache: VulnCache
  concurrency?: number
  userAgent?: string
  /** UTC cache day, shared with the rest of the scan. */
  today?: string
}

export function registryCandidate(c: ResolvedComponent) {
  return Boolean(c.version && !c.workspace && !c.localDirectory && !c.localLinks?.length)
}

// One lookup may cover several installations, including distinct purls in a
// supplier SBOM. Group before scheduling so concurrent requests also coalesce.
function groupBy(components: ResolvedComponent[], key: (c: ResolvedComponent) => string) {
  const values = new Map<string, { component: ResolvedComponent; purls: Set<string> }>()
  for (const component of components) {
    const id = key(component)
    const group = values.get(id) ?? { component, purls: new Set<string>() }
    group.purls.add(component.purl)
    values.set(id, group)
  }
  return [...values.values()]
}

/** Deprecation belongs to a release. Publication history belongs to a name
 * and is only requested for direct dependencies. */
export async function fetchPackageFacts(
  components: readonly ResolvedComponent[],
  options: RegistryOptions,
): Promise<Map<string, PackageFacts>> {
  const facts = new Map<string, PackageFacts>()
  const concurrency = options.concurrency ?? 8
  const today = options.today ?? new Date().toISOString().slice(0, 10)
  const external = components.filter(registryCandidate)
  const releases = groupBy(external, (c) => JSON.stringify([c.name, c.version]))
  await forEachLimited(releases, concurrency, async ({ component, purls }) => {
    const { name, version } = component
    const deprecated = await getFact(name, version, today, options)
    if (deprecated === undefined) return
    for (const purl of purls)
      facts.set(purl, { deprecationChecked: true, ...(deprecated ? { deprecated } : {}) })
  })

  const direct = groupBy(
    external.filter((c) => c.direct),
    (c) => c.name,
  )
  await forEachLimited(direct, concurrency, async ({ component, purls }) => {
    const lastPublish = await getFact(component.name, undefined, today, options)
    if (!lastPublish) return
    for (const purl of purls)
      facts.set(purl, { deprecationChecked: false, ...facts.get(purl), lastPublish })
  })
  return facts
}

/** Registry metadata changes independently of a release. Only use actual
 * publication dates, comparing instants even if their precision differs. */
function newestPublish(time: unknown): string | undefined {
  if (!isRecord(time)) return
  let newest: string | undefined
  let latest = -Infinity
  for (const [key, value] of Object.entries(time)) {
    if (key === 'created' || key === 'modified' || typeof value !== 'string') continue
    const at = isoTimestamp(value)
    if (at > latest) {
      newest = value
      latest = at
    }
  }
  return newest
}

/** A scoped name has a slash that must survive into the path. */
function encodeName(name: string): string {
  return name.startsWith('@')
    ? `${encodeURIComponent(name.slice(0, name.indexOf('/')))}/${encodeURIComponent(name.slice(name.indexOf('/') + 1))}`
    : encodeURIComponent(name)
}

// A missing response is different from a manifest with no deprecation notice.
// Store only the selected value. A full history can contain many MB of metadata.
async function getFact(
  name: string,
  version: string | undefined,
  today: string,
  options: RegistryOptions,
): Promise<string | null | undefined> {
  const path = version ? `${encodeName(name)}/${encodeURIComponent(version)}` : encodeName(name)
  const key = `registry/v2/${version ? 'version' : 'releases'}/${path}`
  const cached = await options.cache.get(key)
  if (cached !== undefined) {
    try {
      const row: unknown = parseJson(cached)
      if (
        isRecord(row) &&
        row.day === today &&
        (version
          ? row.value === null || typeof row.value === 'string'
          : typeof row.value === 'string' && Number.isFinite(isoTimestamp(row.value)))
      )
        return row.value as string | null
    } catch {
      // Refetch invalid entries.
    }
  }
  try {
    const response = await options.fetch(`${REGISTRY}/${path}`, {
      signal: AbortSignal.timeout(10000),
      headers: { accept: 'application/json', 'user-agent': options.userAgent ?? 'cradle-cli' },
    })
    if (!response.ok) return
    const body: unknown = parseJson(await readResponseText(response))
    if (!isRecord(body) || (body.name !== undefined && body.name !== name)) return
    let value: string | null
    if (version) {
      if (body.version !== undefined && body.version !== version) return
      if (body.deprecated !== undefined && typeof body.deprecated !== 'string') return
      if (!body.deprecated && (body.name !== name || body.version !== version)) return
      value = body.deprecated || null
    } else {
      const date = newestPublish(body.time)
      if (!date) return
      value = date
    }
    await options.cache.set(key, JSON.stringify({ day: today, value }))
    return value
  } catch {
    // Degraded registry access leaves the check incomplete.
    return
  }
}

/** Confirm the exact version, without treating a cache hit on yesterday's
 * manifest as proof that a package can still be installed today. */
export async function publishedTargets(
  targets: readonly { name: string; version: string }[],
  options: RegistryOptions,
) {
  const available = new Set<string>()
  await forEachLimited([...targets], options.concurrency ?? 8, async ({ name, version }) => {
    const url = `${REGISTRY}/${encodeURIComponent(name)}/${encodeURIComponent(version)}`
    try {
      const response = await options.fetch(url, {
        signal: AbortSignal.timeout(10000),
        headers: { accept: 'application/json', 'user-agent': options.userAgent ?? 'cradle-cli' },
      })
      if (!response.ok) return
      const record = parseJson(await readResponseText(response))
      if (
        isRecord(record) &&
        record.name === name &&
        record.version === version &&
        (record.deprecated === undefined || record.deprecated === '')
      )
        available.add(`${name}@${version}`)
    } catch {
      // The advisory evidence is still useful. Withhold the command.
    }
  })
  return available
}
