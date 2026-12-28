import { realpath } from 'node:fs/promises'
import { basename, dirname, join, posix, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { DependencyGraph, ResolvedLicense, ResolveNote } from '../../types/index.js'
import { CradleError } from '../errors.js'
import { parseJson } from '../json.js'
import { normalizeLicense } from '../sbom/license.js'
import { readTextFile } from '../utf8.js'
import { NPM_LOCKFILES } from './detect.js'
import {
  addPackageNote,
  aliasNote,
  buildGraph,
  type RawPackage,
  type RootManifest,
  unresolvedDependency,
} from './graph.js'
import { installationPath, LOCAL_RANGE } from './installation.js'
import { isManifest, projectManifest, type ResolutionFiles } from './manifest.js'

/** One entry of the `packages` map, keyed by its path from the project root. */
interface LockEntry extends RootManifest {
  resolved?: string
  integrity?: string
  link?: boolean
  extraneous?: boolean
  inBundle?: boolean
}

interface Lockfile {
  lockfileVersion: number
  version?: unknown
  packages: Record<string, LockEntry>
}

/** npm install --prefix through a checkout link can record the root as
 * file:../physical and use that same prefix on its installation paths.
 * Only rebase the exact root of this checkout. Never open a lockfile path. */
async function installationEntries(lock: Lockfile, projectDir: string) {
  const entries = new Map(Object.entries(lock.packages))
  if (typeof lock.version !== 'string' || !lock.version.startsWith('file:..')) return entries
  const target = lock.version.slice('file:'.length)
  if (
    target.length > 8192 ||
    (target !== '..' && !target.startsWith('../')) ||
    target.includes('\\') ||
    target.endsWith('/') ||
    posix.normalize(target) !== target
  )
    return entries
  const logical = resolve(projectDir)
  try {
    const actual = await realpath(logical)
    // The parent and the project itself may each be a link.
    if (
      resolve(logical, target) !== actual &&
      resolve(await realpath(dirname(logical)), basename(logical), target) !== actual
    ) {
      // macOS exposes temporary projects through /var and /tmp. A subsequent
      // invocation from process.cwd() can already have the /private prefix.
      if (process.platform !== 'darwin' || !/^\/private\/(?:var|tmp)\//.test(logical))
        return entries
      const alias = logical.slice('/private'.length)
      if (resolve(alias, target) !== actual || (await realpath(alias)) !== actual) return entries
    }
  } catch {
    // If the checkout, parent or alias disappears after capture, no
    // physical equivalence can be established. Keep the recorded paths.
    return entries
  }
  const prefix = `${target}/`
  const local = (path: string) => {
    if (
      !path.startsWith(prefix) ||
      path.includes('\\') ||
      path.endsWith('/') ||
      posix.normalize(path) !== path
    )
      return path
    const key = path.slice(prefix.length)
    return key.startsWith('../') || key === '..' ? path : key
  }
  const result = new Map<string, LockEntry>()
  for (const [path, entry] of entries) {
    const key = local(path)
    const value =
      entry.link && entry.resolved ? { ...entry, resolved: local(entry.resolved) } : entry
    const prior = result.get(key)
    if (prior && !isDeepStrictEqual(prior, value))
      throw new CradleError(
        `Conflicting npm package records at location ${key}`,
        'Regenerate the lockfile from the physical project directory.',
      )
    result.set(key, value)
  }
  return result
}

const GIT_RESOLVED = /^(git\+|git:)/

/** A sibling can use file: for a package already selected as a workspace.
 * Match only existing lockfile entries, without globbing the filesystem. */
function declaredWorkspace(location: string, workspaces: RootManifest['workspaces']) {
  const patterns = Array.isArray(workspaces) ? workspaces : workspaces?.packages
  if (!Array.isArray(patterns)) return false
  let declared = false
  for (const raw of patterns) {
    if (typeof raw !== 'string') continue
    const pattern = raw.replace(/^!/, '').replace(/^\.\//, '').replace(/\/+$/, '')
    if (!pattern || !posix.matchesGlob(location, pattern)) continue
    if (raw.startsWith('!')) return false
    declared = true
  }
  return declared
}

export interface ResolveNpmOptions {
  projectDir: string
  includeDev: boolean
}

/**
 * Resolve an npm project from its shrinkwrap or package lock.
 *
 * The `packages` map of lockfileVersion 2 and 3 is not a list of requirements —
 * it is the materialised tree, keyed by the exact path each package occupies in
 * `node_modules`. Everything needed is already in it: the resolved version, the
 * integrity, and since v2 the licence too. Edges follow node's own resolution
 * rule, walking up the `node_modules` chain from the dependent's own location,
 * which is what makes a nested duplicate resolve to the right copy.
 *
 * This replaced `@npmcli/arborist`, which produced the same answer but brought
 * 115 transitive dependencies of its own — in a tool whose subject is the size
 * and provenance of dependency trees, that was hard to justify. The equivalence
 * is pinned by test/resolve/npm-parity.test.ts.
 */
export async function resolveNpm(options: ResolveNpmOptions): Promise<DependencyGraph> {
  return resolveNpmTree(options)
}

export async function resolveNpmTree(
  options: ResolveNpmOptions,
  files?: ResolutionFiles,
): Promise<DependencyGraph> {
  const lock = await readLockfile(options.projectDir, files)
  const manifest = files?.manifest ?? (await projectManifest(options.projectDir))

  const entries = await installationEntries(lock, options.projectDir)
  const packages = new Map<string, RawPackage>()
  const licenses = new Map<string, ResolvedLicense[]>()
  const notes: ResolveNote[] = []

  // A workspace is materialised twice: once at its real path, and once as a link
  // in node_modules. The link is only a pointer, so it is followed, never listed.
  const resolveFrom = (owner: string, name: string) => {
    const location = installationPath(owner, name, entries)
    if (location === undefined) return undefined
    const entry = entries.get(location)
    return entry?.link === true ? entry.resolved : location
  }

  // npm can omit the name of a linked member when it equals the directory
  // name. Recover it from a unique installation link, never an arbitrary path.
  const links = new Map<string, { name: string | null; paths: string[] }>()
  const localPaths = new Set<string>()
  function collectLocal(owner: string, entry: RootManifest) {
    for (const ranges of [entry.dependencies, entry.devDependencies, entry.optionalDependencies]) {
      for (const [name, range] of Object.entries(ranges ?? {})) {
        if (!LOCAL_RANGE.test(range)) continue
        const path = resolveFrom(owner, name)
        if (path) localPaths.add(path)
      }
    }
  }
  collectLocal('', manifest)
  for (const [location, entry] of entries) {
    if (entry.extraneous) continue
    if (entry.link === true && entry.resolved) {
      const name = nameFromLocation(location)
      if (!name) continue
      const link = links.get(entry.resolved) ?? { name, paths: [] }
      if (link.name !== name) link.name = null
      link.paths.push(location)
      links.set(entry.resolved, link)
    } else collectLocal(location, entry)
  }

  for (const [location, entry] of entries) {
    if (location === '') continue
    if (entry.link === true) continue
    if (entry.extraneous === true) continue

    const link = links.get(location)
    const name = entry.name ?? nameFromLocation(location) ?? link?.name
    // A private member can omit its version. Its link still anchors an
    // installation and its dependencies. Do not invent a registry release.
    const local = localPaths.has(location)
    const workspace =
      !location.split('/').includes('node_modules') &&
      (!local || declaredWorkspace(location, manifest.workspaces ?? entries.get('')?.workspaces))
    const version = entry.version?.trim() ?? ''
    if (!name || (!version && !(workspace && link))) continue

    const pkg: RawPackage = {
      key: location,
      name,
      version,
      dependencies: new Map(),
      peers: new Set(),
      optional: new Set(),
      location,
    }
    if (typeof entry.integrity === 'string') pkg.integrity = entry.integrity
    if (typeof entry.resolved === 'string' && entry.resolved.startsWith('http')) {
      pkg.resolvedUrl = entry.resolved
    }
    // A file: dependency can be installed under an alias. Only the target
    // of that edge is local, not every package with the same published name.
    if (workspace) pkg.workspace = true
    if (local && link) pkg.localLinks = link.paths.sort()

    if (local && !workspace) {
      addPackageNote(pkg, {
        kind: 'local-dependency',
        subject: `${name}@${version}`,
        message: `${name} is installed from a local path, not from a registry.`,
        hint:
          'Its purl names a registry package that may not be the same code, and advisory ' +
          'lookups will match on that name. Vendored code has to be reviewed on its own.',
      })
    }

    const resolved = typeof entry.resolved === 'string' ? entry.resolved : ''
    if (GIT_RESOLVED.test(resolved)) {
      addPackageNote(pkg, {
        kind: 'git-dependency',
        subject: `${name}@${version}`,
        message: `${name} is installed from git, not from a registry.`,
        hint:
          `The version ${version} is what that commit's package.json claims; it is not a ` +
          'published release. Advisories matched against it may not describe this code.',
      })
    } else if (entry.inBundle === true) {
      addPackageNote(pkg, {
        kind: 'bundled-dependency',
        subject: `${name}@${version}`,
        message: `${name} ships inside its parent package's tarball.`,
        hint:
          'It has no integrity hash of its own, because it was never fetched separately. ' +
          "Its parent's hash covers it.",
      })
    } else if (name !== nameFromLocation(location) && location.startsWith('node_modules/')) {
      // An `npm:` alias. The real name is what advisories are keyed on, so that
      // is what the component carries - but the name in package.json is the one
      // the reader will search for and not find.
      addPackageNote(pkg, aliasNote(pkg, [nameFromLocation(location) ?? location]))
    }

    packages.set(location, pkg)
    licenses.set(location, normalizeLicense(entry))
  }

  for (const [location, pkg] of packages) {
    const entry = entries.get(location)
    if (entry === undefined) continue

    const link = (
      names: Record<string, string> | undefined,
      kind: 'prod' | 'peer' | 'optional' | 'dev',
    ): void => {
      for (const name of Object.keys(names ?? {})) {
        if (kind === 'peer' && pkg.workspace && Object.hasOwn(entry.devDependencies ?? {}, name))
          continue
        const target = resolveFrom(location, name)
        if (target === undefined || !packages.has(target)) {
          if (
            (kind === 'prod' || kind === 'dev') &&
            !Object.hasOwn(entry.optionalDependencies ?? {}, name)
          ) {
            addPackageNote(pkg, unresolvedDependency(name, pkg, kind === 'dev'))
          }
          continue
        }
        if (kind === 'dev') {
          pkg.devDependencies ??= new Map()
          pkg.devDependencies.set(name, target)
          continue
        }
        pkg.dependencies.set(name, target)
        if (kind === 'peer') pkg.peers?.add(name)
        if (kind === 'optional') pkg.optional?.add(name)
      }
    }
    link(entry.dependencies, 'prod')
    link(entry.optionalDependencies, 'optional')
    link(entry.peerDependencies, 'peer')
    if (pkg.workspace && options.includeDev) link(entry.devDependencies, 'dev')
  }

  const root = entries.get('') ?? {}
  const rootProd = new Map<string, string>()
  const rootDev = new Map<string, string>()
  const rootPeers = new Set<string>()

  // A declared dependency with no entry in the lockfile cannot be resolved, and
  // it used to be dropped without a word - so the component count and every
  // finding derived from it silently described a smaller project than the one in
  // package.json.
  const optionalNames = new Set([
    ...Object.keys(root.optionalDependencies ?? {}),
    ...Object.keys(manifest.optionalDependencies ?? {}),
  ])
  const linkRoot = (names: Iterable<string>, into: Map<string, string>): void => {
    for (const name of names) {
      const target = resolveFrom('', name)
      if (target !== undefined && packages.has(target)) {
        into.set(name, target)
        continue
      }
      // An unmet optional dependency is normal on unsupported platforms.
      if (!optionalNames.has(name))
        notes.push(unresolvedDependency(name, undefined, into === rootDev))
    }
  }

  // A stale root snapshot can omit a declaration while still recording the
  // installation. Use the same path lookup for both sources. A name match
  // somewhere deeper in the tree cannot satisfy a root dependency.
  linkRoot(
    new Set([
      ...Object.keys(root.dependencies ?? {}),
      ...Object.keys(manifest.dependencies ?? {}),
      ...optionalNames,
    ]),
    rootProd,
  )
  const development = new Set([
    ...Object.keys(root.devDependencies ?? {}),
    ...Object.keys(manifest.devDependencies ?? {}),
  ])
  // A peer may be supplied by the host. Include it only when materialized.
  // An explicit root dev dependency takes precedence over a peer declaration.
  for (const name of new Set([
    ...Object.keys(root.peerDependencies ?? {}),
    ...Object.keys(manifest.peerDependencies ?? {}),
  ])) {
    if (rootProd.has(name) || development.has(name)) continue
    const target = resolveFrom('', name)
    if (target === undefined || !packages.has(target)) continue
    rootProd.set(name, target)
    rootPeers.add(name)
  }
  if (options.includeDev) linkRoot(development, rootDev)
  for (const [location, link] of links) {
    if (
      !link.name ||
      packages.has(location) ||
      !link.paths.some(
        (path) =>
          path === `node_modules/${link.name}` ||
          (path.startsWith('../') && path.endsWith(`/node_modules/${link.name}`)),
      ) ||
      !declaredWorkspace(location, manifest.workspaces ?? root.workspaces)
    )
      continue
    notes.push({
      ...unresolvedDependency(link.name, undefined, false),
      message: `Workspace link for ${link.name} points to ${location}, but the lockfile has no matching package record.`,
    })
  }
  // Workspaces are declared by the root and are part of the product.
  for (const [location, pkg] of packages) {
    if (pkg.workspace !== true) continue
    rootProd.set(pkg.name, location)
  }

  return buildGraph({
    packageManager: 'npm',
    projectDir: options.projectDir,
    manifest: { ...manifest, ...rootManifestFrom(root, manifest) },
    packages,
    rootProd,
    rootDev,
    rootPeers,
    rootOptional: optionalNames,
    includeDev: options.includeDev,
    licenses,
    notes,
  })
}

/** `node_modules/@scope/name` and `node_modules/name` both yield the name. */
function nameFromLocation(location: string): string | undefined {
  const marker = location.lastIndexOf('node_modules/')
  if (marker === -1) return undefined
  const name = location.slice(marker + 'node_modules/'.length)
  return name === '' ? undefined : name
}

/**
 * The lockfile's root entry repeats the project's own name, version and licence.
 * package.json stays authoritative; this only fills gaps.
 */
function rootManifestFrom(root: LockEntry, manifest: RootManifest): Partial<RootManifest> {
  const filled: Partial<RootManifest> = {}
  if (manifest.name === undefined && typeof root.name === 'string') filled.name = root.name
  if (manifest.version === undefined && typeof root.version === 'string') {
    filled.version = root.version
  }
  return filled
}

async function readLockfile(projectDir: string, files?: ResolutionFiles): Promise<Lockfile> {
  let lastError: unknown
  for (const name of files ? [files.lockfile] : NPM_LOCKFILES) {
    const path = join(projectDir, name)
    let raw: string
    try {
      raw = files?.raw ?? (await readTextFile(path))
    } catch (cause) {
      if (cause instanceof CradleError) throw cause
      if ((cause as NodeJS.ErrnoException).code !== 'ENOENT')
        throw new CradleError(`Could not read ${path}`, 'Check the file and its permissions.', {
          cause,
        })
      lastError = cause
      continue
    }

    let parsed: Lockfile
    try {
      parsed = parseJson(raw, path) as Lockfile
    } catch (cause) {
      if (cause instanceof CradleError) throw cause
      throw new CradleError(
        `${path} is not valid JSON`,
        'Delete it and run `npm install` to write a fresh one.',
        { cause },
      )
    }

    const version = parsed?.lockfileVersion ?? 0
    // v1 had no `packages` map at all, only a nested `dependencies` tree without
    // integrity or licence data. Reading it would mean guessing.
    if (!Number.isInteger(version) || version < 2 || parsed.packages === undefined) {
      throw new CradleError(
        `${path} has lockfileVersion ${version}, which cradle cannot read`,
        'Version 1 predates the packages map, so it carries neither licences nor a ' +
          'materialised tree. Run `npm install` with npm 7 or newer to upgrade it.',
      )
    }
    if (!parsed.packages || typeof parsed.packages !== 'object' || Array.isArray(parsed.packages))
      throw new CradleError(
        `Invalid packages map in ${path}`,
        'Expected an object keyed by installation path.',
      )
    for (const [location, entry] of Object.entries(parsed.packages)) {
      if (!isManifest(entry) || (entry.link === true && typeof entry.resolved !== 'string'))
        throw new CradleError(
          `Invalid package record in ${path} at ${location || '(root)'}`,
          'Check the package identity, dependency fields and link destination.',
        )
    }
    return parsed
  }

  throw new CradleError(
    `Could not read a lockfile in ${projectDir}`,
    'Run `npm install` and try again.',
    { cause: lastError },
  )
}
