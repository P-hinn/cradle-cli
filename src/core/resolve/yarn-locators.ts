import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import { CradleError } from '../errors.js'
import type { RawPackage } from './graph.js'
import { type ResolutionFiles, readMembers } from './manifest.js'
import type { YarnEntry } from './yarn.js'
import { yarnCopies } from './yarn-installed.js'

type Binding = Pick<
  RawPackage,
  'key' | 'localDirectory' | 'location' | 'memberManifest' | 'localLinks' | 'installationFiles'
>

/** Only resolve portable paths below the actual project. The manifest reader
 * independently checks physical containment, including symbolic links. */
function directoryAt(owner: string, raw: string) {
  if (!raw || posix.isAbsolute(raw) || posix.isAbsolute(owner) || /[\\\0:#]/.test(raw)) return
  const path = posix.join(owner, raw).replace(/\/$/, '')
  if (path.split('/').some((part) => ['.', '..', '.git', '.yarn', 'node_modules'].includes(part)))
    return
  return path
}

/** One level only. A nested file: locator contains another, URL-escaped
 * locator. The resulting string must match the complete parent resolution. */
function issuerOf(entry: YarnEntry): string {
  let issuer = ''
  if (!entry.resolution) return issuer
  for (const value of [entry.resolution, ...entry.descriptors]) {
    const start = value.indexOf('::')
    if (start < 0) continue
    for (const locator of new URLSearchParams(value.slice(start + 2)).getAll('locator')) {
      if (!locator || (issuer && locator !== issuer)) {
        throw new CradleError(
          `Conflicting Yarn locators for ${entry.name}.`,
          'Refresh yarn.lock so the descriptor and resolution identify the same requesting package.',
        )
      }
      issuer = locator
    }
  }
  return issuer
}

/** A bare descriptor is only unique within the issuing locator. Never
 * fall back to a scoped record belonging to some other importer. */
export async function yarnLocators(
  entries: YarnEntry[],
  projectDir: string,
  members: Iterable<{ pkg: RawPackage }>,
  read?: ResolutionFiles['member'],
) {
  const scopes = new Map<string, Map<string, YarnEntry | null>>()
  const bindings = new Map<YarnEntry, Binding>()
  const locals = new Map<string, YarnEntry[]>()
  let root: string | undefined
  for (const entry of entries) {
    const issuer = issuerOf(entry)
    const descriptors = scopes.get(issuer) ?? new Map<string, YarnEntry | null>()
    scopes.set(issuer, descriptors)
    for (const descriptor of entry.descriptors) {
      const previous = descriptors.get(descriptor)
      // Conflicting records must stay ambiguous regardless of traversal order.
      descriptors.set(descriptor, previous === undefined || previous === entry ? entry : null)
    }
    const locator = entry.resolution
    if (entry.workspace && locator?.endsWith('@workspace:.')) root = locator
    if (entry.workspace) continue
    // Identical versions copied from different directories can themselves
    // have different children. Keep the opaque binding out of the SBOM.
    const protocol = locator?.slice(entry.name.length + 1)
    if (!locator || !protocol || !/^(?:file|portal|link):/.test(protocol)) {
      bindings.set(entry, { key: `${entry.name}@${entry.version}` })
      continue
    }
    // Yarn marks portals and links with a sentinel instead of a release.
    // A link may point to an arbitrary folder, even without a package.json.
    if (entry.version !== '0.0.0-use.local') bindings.set(entry, { key: localKey(locator) })
    if (!issuer || protocol.startsWith('link:')) continue
    const children = locals.get(issuer) ?? []
    children.push(entry)
    locals.set(issuer, children)
  }
  if (locals.size) {
    const parents = new Map<string, string>()
    if (root) parents.set(root, '.')
    for (const { pkg } of members)
      if (pkg.location) parents.set(`${pkg.name}@workspace:${pkg.location}`, pkg.location)
    await localBindings(locals, parents, bindings, projectDir, read)
    await yarnCopies(projectDir, bindings)
  }
  function lookup(name: string, range: string, issuer?: string) {
    const descriptor = `${name}@${range}`
    const scoped = issuer === undefined ? undefined : scopes.get(issuer)?.get(descriptor)
    return scoped === undefined ? scopes.get('')?.get(descriptor) : scoped
  }
  return { bindings, lookup, root }
}

function localKey(locator: string) {
  const protocol = locator.slice(locator.indexOf('@', 1) + 1).split(':', 1)[0]
  return `yarn:${protocol}:${createHash('sha256').update(locator).digest('hex')}`
}

async function localBindings(
  locals: Map<string, YarnEntry[]>,
  parents: Map<string, string>,
  bindings: Map<YarnEntry, Binding>,
  projectDir: string,
  read?: ResolutionFiles['member'],
) {
  const reserved = new Set(parents.values())
  const portals = new Map<string, YarnEntry[]>()
  // Map iteration visits new parents too. A nested request must descend
  // from an identified workspace, independent of the order in yarn.lock.
  for (const [locator, base] of parents) {
    for (const entry of locals.get(locator) ?? []) {
      if (!entry.resolution) continue
      const range = entry.resolution.slice(entry.name.length + 1).split('::')[0] ?? ''
      const portal = range.startsWith('portal:')
      const raw = portal ? range.slice(7) : range.slice(5).split('#')[0]
      const location = raw && directoryAt(base, raw)
      if (!location) continue
      parents.set(entry.resolution, location)
      if (!portal) {
        const binding = bindings.get(entry)
        if (binding) binding.localDirectory = location
        continue
      }
      const list = portals.get(location) ?? []
      list.push(entry)
      portals.set(location, list)
    }
  }
  for (const [location, manifest] of await readMembers(projectDir, portals.keys(), read)) {
    if (!manifest) continue
    const entries = portals.get(location) ?? []
    for (const entry of entries) {
      if (!entry.resolution) continue
      // Multiple installations can refer to the same directory. It only
      // identifies an individual component when there is one owner.
      bindings.set(entry, {
        key: localKey(entry.resolution),
        memberManifest: manifest,
        localDirectory: location,
        ...(!reserved.has(location) && entries.length === 1 && { location }),
      })
    }
  }
}
