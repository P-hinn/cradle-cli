import { join } from 'node:path'
import { parse as parseYaml } from 'yaml'
import type { DependencyGraph, ResolveNote } from '../../types/index.js'
import { CradleError } from '../errors.js'
import { readTextFile } from '../utf8.js'
import {
  addPackageNote,
  buildGraph,
  type RawPackage,
  type RootManifest,
  unresolvedDependency,
} from './graph.js'
import { pnpmCandidates, withInstalledLicenses } from './licenses.js'
import {
  isMapping,
  projectManifest,
  type ResolutionFiles,
  readMembers,
  validRanges,
} from './manifest.js'
import { basePackageKey, expandSnapshots, mergeSnapshots } from './pnpm-contexts.js'

/** One entry under an importer's dependencies block. */
interface ImporterEntry {
  version: string
}

interface Importer {
  dependencies?: Record<string, ImporterEntry>
  devDependencies?: Record<string, ImporterEntry>
  optionalDependencies?: Record<string, ImporterEntry>
}

interface Lockfile {
  lockfileVersion?: string | number
  importers?: Record<string, Importer>
  packages?: Record<
    string,
    {
      /**
       * The real version, when pnpm knows it. Present for a git dependency, whose
       * key carries the tarball URL where a version would otherwise sit; absent
       * for a local directory, whose version only exists in its own package.json.
       */
      version?: string
      resolution?: {
        integrity?: string
        tarball?: string
        /** `type: git` for a git dependency; `gitHosted` for a GitHub tarball. */
        type?: string
        gitHosted?: boolean
        repo?: string
        commit?: string
        /** A local path dependency resolves to a directory, relative to the project. */
        directory?: string
      }
    }
  >
  snapshots?: Record<
    string,
    { dependencies?: Record<string, string>; optionalDependencies?: Record<string, string> }
  >
}

export interface ResolvePnpmOptions {
  projectDir: string
  includeDev: boolean
}

/**
 * Resolve a pnpm project from `pnpm-lock.yaml`.
 *
 * pnpm v9 splits what npm keeps together: `packages` carries resolution and
 * integrity, `snapshots` carries the edges, and `importers` records what each
 * workspace asked for. Snapshot keys also carry the peer context they were
 * resolved under — `debug@4.3.7(supports-color@7.2.0)` — which has to come off
 * before the key means anything as a package identity.
 */
export async function resolvePnpm(options: ResolvePnpmOptions): Promise<DependencyGraph> {
  return resolvePnpmTree(options)
}

export async function resolvePnpmTree(
  options: ResolvePnpmOptions,
  files?: ResolutionFiles,
): Promise<DependencyGraph> {
  const lockPath = join(options.projectDir, 'pnpm-lock.yaml')
  const lock = await readLockfile(lockPath, files?.raw)
  const manifest = files?.manifest ?? (await projectManifest(options.projectDir))

  const notes: ResolveNote[] = []
  const packages = new Map<string, RawPackage>()
  // Workspace packages are read first, so that a `link:` dependency has
  // something to resolve to when the importers are walked below.
  const workspacesByPath = new Map<string, RawPackage>()
  const manifests = new Map<string, RootManifest>([['.', manifest]])
  const members = new Set([manifest.name])
  const locations = Object.keys(lock.importers ?? {}).filter((key) => key !== '.')
  const records = Object.entries(lock.packages ?? {})
  const paths = new Set(locations)
  for (const [key, entry] of records) {
    const location = entry.resolution?.directory
    if (typeof location === 'string' && splitNameVersion(basePackageKey(key))) paths.add(location)
  }
  const captured = await readMembers(options.projectDir, paths, files?.member)
  for (const importerPath of locations) {
    const member = captured.get(importerPath)
    if (!member?.name) {
      notes.push({
        kind: 'unresolved-dependency',
        subject: importerPath,
        message: `No workspace manifest was found in ${importerPath}.`,
        hint: 'Include the member package.json alongside pnpm-lock.yaml.',
      })
      continue
    }
    if (members.has(member.name))
      throw new CradleError(
        `Duplicate workspace name '${member.name}'.`,
        'Use distinct names for the project and its workspaces.',
      )
    members.add(member.name)
    manifests.set(importerPath, member)
    const location = normalizeImporterPath(importerPath)
    // A published release and a local member can have the same name and
    // version. Keep separate nodes, as their dependencies may be unrelated.
    const workspace: RawPackage = {
      key: `workspace:${location}`,
      name: member.name,
      version: member.version?.trim() ?? '',
      workspace: true,
      memberManifest: member,
      location,
      dependencies: new Map(),
    }
    packages.set(workspace.key, workspace)
    workspacesByPath.set(location, workspace)
  }

  const snapshotKeys = Object.keys(lock.snapshots ?? {})
  const described = new Set(snapshotKeys.map(basePackageKey))
  for (const [rawKey, entry] of records) {
    const key = basePackageKey(rawKey)
    const parsed = splitNameVersion(key)
    if (parsed === undefined) continue

    const resolution = entry.resolution ?? {}
    const git =
      resolution.type === 'git' ||
      resolution.gitHosted === true ||
      typeof resolution.commit === 'string'
    const directory = typeof resolution.directory === 'string' ? resolution.directory : undefined

    // The version in the key is only a version for a registry package. For a git
    // dependency the key carries the tarball URL, and pnpm records the real
    // version in its own field; for a local directory the version exists nowhere
    // in the lockfile and has to come from that directory's package.json.
    // Emitting the key's tail regardless produced `pkg:npm/left-pad@https://…`,
    // a purl naming a package that cannot exist.
    let version = typeof entry.version === 'string' ? entry.version : parsed.version
    const local = directory !== undefined ? captured.get(directory) : undefined
    if (local?.name === parsed.name && local.version) version = local.version

    if (!isPlainVersion(version)) {
      notes.push({
        kind: directory === undefined ? 'unresolved-dependency' : 'local-dependency',
        subject: key,
        message: `${parsed.name} has no version cradle can read from the lockfile.`,
        hint:
          `The lockfile records it as "${version}", which is a location rather than a ` +
          'version. It is left out of the SBOM rather than given a made-up one.',
      })
      continue
    }

    const pkg: RawPackage = {
      key,
      name: parsed.name,
      version,
      dependencies: new Map(),
    }
    if (typeof resolution.integrity === 'string') pkg.integrity = resolution.integrity
    if (typeof resolution.tarball === 'string') pkg.resolvedUrl = resolution.tarball
    if (directory !== undefined) {
      const source = normalizeImporterPath(directory)
      pkg.localDirectory = source
      if (local?.name === parsed.name && local.version === version) pkg.memberManifest = local
      // file: installs a copy. A workspace in the source directory is
      // another installation with its own importer and edges.
      pkg.location = workspacesByPath.has(source) ? key : source
    }
    if (!described.has(key))
      addPackageNote(pkg, {
        kind: 'unresolved-dependency',
        subject: `${pkg.name}@${pkg.version}`,
        message: `No dependency snapshot for ${key} was found in pnpm-lock.yaml.`,
        hint: 'The package is resolved, but its outgoing dependencies are unknown. Refresh pnpm-lock.yaml.',
      })

    if (git) {
      addPackageNote(pkg, {
        kind: 'git-dependency',
        subject: `${parsed.name}@${version}`,
        message: `${parsed.name} is installed from git, not from a registry.`,
        hint:
          `The version ${version} is what that commit's package.json claims; it is not ` +
          'a published release. Advisories matched against it may not describe this code.',
      })
    } else if (directory !== undefined) {
      addPackageNote(pkg, {
        kind: 'local-dependency',
        subject: `${parsed.name}@${version}`,
        locations: [pkg.location ?? key],
        message: `${parsed.name} is installed from a local path, not from a registry.`,
        hint:
          'Its purl names a registry package that may not be the same code, and advisory ' +
          'lookups will match on that name. Vendored code has to be reviewed on its own.',
      })
    }

    packages.set(key, pkg)
  }

  const contexts = expandSnapshots(packages, snapshotKeys)

  function dependencyKey(importer: string, name: string, version: string): string | undefined {
    if (version.startsWith('link:')) {
      const base = importer === '.' ? '' : importer
      const path = normalizeImporterPath(posixJoin(base, version.slice('link:'.length)))
      return workspacesByPath.get(path)?.key
    }
    // An npm: alias already includes the target name in the version field.
    const raw =
      packages.has(version) || packages.has(basePackageKey(version))
        ? version
        : `${name}@${version}`
    if (packages.has(raw)) return raw
    const base = basePackageKey(raw)
    // A single snapshot is stored on the release itself. Its peer and
    // patch suffix must still agree with an explicitly requested one.
    if (described.has(base) && contexts.snapshots.get(base) !== raw) return raw
    return base
  }

  for (const [rawKey, snapshot] of Object.entries(lock.snapshots ?? {})) {
    const pkg = packages.get(rawKey) ?? packages.get(basePackageKey(rawKey))
    if (pkg === undefined) continue

    if (hasPatch(rawKey))
      addPackageNote(pkg, {
        kind: 'patched-dependency',
        subject: `${pkg.name}@${pkg.version}`,
        locations: [pkg.location ?? pkg.key],
        message: `pnpm applied a local patch to ${pkg.name}@${pkg.version}.`,
        hint: 'The registry integrity and advisory lookup refer to the unpatched release. Review the installed code and the patch separately.',
      })
    for (const [entries, optional] of [
      [snapshot.dependencies, false],
      [snapshot.optionalDependencies, true],
    ] as const) {
      for (const [name, version] of Object.entries(entries ?? {})) {
        if (!optional && Object.hasOwn(snapshot.optionalDependencies ?? {}, name)) continue
        // A link in a snapshot (e.g. a transitive override) is relative
        // to the lockfile. Importer links use the member's own directory.
        const target = dependencyKey('.', name, version)
        if (!target || !packages.has(target)) {
          if (!optional)
            addPackageNote(
              pkg,
              unresolvedDependency(
                name,
                pkg,
                false,
                !target ? 'local-dependency' : 'unresolved-dependency',
              ),
            )
          continue
        }
        pkg.dependencies.set(name, target)
        if (optional) pkg.optional = (pkg.optional ?? new Set()).add(name)
      }
    }
  }

  const rootProd = new Map<string, string>()
  const rootDev = new Map<string, string>()
  const rootOptional = new Set<string>()

  for (const [importerPath, declared] of manifests) {
    const importer = lock.importers?.[importerPath] ?? {}
    const workspace =
      importerPath === '.' ? undefined : workspacesByPath.get(normalizeImporterPath(importerPath))

    // A stale importer can omit a new dependency entirely. Report the
    // missing edge even when a sibling happens to have installed that name.
    for (const [group, dev] of [
      [declared.dependencies, false],
      [declared.devDependencies, true],
    ] as const) {
      if (dev && !options.includeDev) continue
      for (const name of Object.keys(group ?? {})) {
        if (Object.hasOwn(declared.optionalDependencies ?? {}, name)) continue
        if (
          Object.hasOwn(importer.dependencies ?? {}, name) ||
          Object.hasOwn(importer.optionalDependencies ?? {}, name) ||
          (dev && Object.hasOwn(importer.devDependencies ?? {}, name))
        )
          continue
        notes.push(unresolvedDependency(name, workspace, dev))
      }
    }

    const collect = (
      entries: Record<string, ImporterEntry> | undefined,
      into: Map<string, string>,
      optional: boolean,
    ): void => {
      for (const [name, entry] of Object.entries(entries ?? {})) {
        const key = dependencyKey(importerPath, name, entry.version)
        if (key === undefined) {
          // A `link:` pointing outside the workspace set is a local path
          // dependency that pnpm records but never lists under `packages`. It has
          // no registry identity at all, and used to be dropped in silence.
          notes.push(
            unresolvedDependency(
              name,
              workspace,
              into === rootDev || into === workspace?.devDependencies,
              'local-dependency',
            ),
          )
          continue
        }
        const target = packages.get(key)
        if (!target) {
          if (!optional)
            notes.push(
              unresolvedDependency(
                name,
                workspace,
                into === rootDev || into === workspace?.devDependencies,
              ),
            )
          continue
        }
        if (target.location && !target.workspace) {
          const prefix = workspace?.location ? `${workspace.location}/` : ''
          target.localLinks ??= []
          target.localLinks.push(`${prefix}node_modules/${name}`)
        }
        into.set(name, key)
        if (!optional) continue
        if (workspace === undefined) rootOptional.add(name)
        else workspace.optional = (workspace.optional ?? new Set()).add(name)
      }
    }

    if (workspace === undefined) {
      collect(importer.dependencies, rootProd, false)
      collect(importer.optionalDependencies, rootProd, true)
      if (options.includeDev) collect(importer.devDependencies, rootDev, false)
      continue
    }

    // A workspace member's dependencies hang off that member, not off the root.
    // `@acme/api › fastify` is the route; flattening it to `root › fastify` loses
    // exactly what a route is for, and left the member itself with no incoming
    // edge at all — a component nothing points at, which is the broken
    // dependencies block SPEC.md §5c is about.
    collect(importer.dependencies, workspace.dependencies, false)
    collect(importer.optionalDependencies, workspace.dependencies, true)
    if (options.includeDev && importer.devDependencies) {
      workspace.devDependencies = new Map()
      collect(importer.devDependencies, workspace.devDependencies, false)
    }
    rootProd.set(workspace.key, workspace.key)
  }

  const graph = buildGraph({
    packageManager: 'pnpm',
    expandedSnapshots: contexts.expanded,
    projectDir: options.projectDir,
    manifest,
    packages,
    rootProd,
    rootDev,
    rootOptional,
    includeDev: options.includeDev,
    notes,
  })
  await withInstalledLicenses(graph, packages.values(), (pkg) =>
    pnpmCandidates(pkg, contexts.snapshots.get(pkg.key)),
  )
  return mergeSnapshots(graph, contexts)
}

/** A nested patched peer does not make the enclosing package patched. */
function hasPatch(snapshot: string): boolean {
  if (!snapshot.includes('(patch_hash=')) return false
  let depth = 0
  for (let i = 0; i < snapshot.length; i++) {
    if (snapshot[i] === '(') {
      if (!depth && snapshot.startsWith('(patch_hash=', i)) return true
      depth++
    } else if (snapshot[i] === ')') depth--
  }
  return false
}

/**
 * pnpm writes importer paths and `link:` targets with forward slashes regardless
 * of platform, so they are joined as posix paths rather than with node:path —
 * which on Windows would produce a backslash that never matches an importer key.
 */
function posixJoin(base: string, relative: string): string {
  return base === '' ? relative : `${base}/${relative}`
}

/** Collapse `./a/../b` and trailing slashes so two spellings of one path match. */
function normalizeImporterPath(path: string): string {
  const parts: string[] = []
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      if (parts.length > 0 && parts[parts.length - 1] !== '..') parts.pop()
      else parts.push('..')
      continue
    }
    parts.push(part)
  }
  return parts.length === 0 ? '.' : parts.join('/')
}

/**
 * A version cradle is willing to put in a purl. A lockfile key whose tail is a
 * URL or a `file:` specifier is a location, and turning it into
 * `pkg:npm/name@https://…` would claim a registry package that does not exist -
 * the same plausible-looking lie the Yarn Berry checksum decision refuses
 * (SPEC.md §6.1).
 */
function isPlainVersion(version: string): boolean {
  return /^[0-9]/.test(version) && !version.includes('/') && !version.includes(':')
}

/** Split `@scope/name@1.2.3` on the version separator, not on the scope's `@`. */
function splitNameVersion(key: string): { name: string; version: string } | undefined {
  const at = key.lastIndexOf('@')
  if (at <= 0) return undefined
  const name = key.slice(0, at)
  const version = key.slice(at + 1)
  if (name === '' || version === '') return undefined
  return { name, version }
}

async function readLockfile(path: string, captured?: string): Promise<Lockfile> {
  let raw: string
  try {
    raw = captured ?? (await readTextFile(path))
  } catch (cause) {
    if (cause instanceof CradleError) throw cause
    throw new CradleError(`Could not read ${path}`, 'Run `pnpm install` and try again.', { cause })
  }

  let parsed: unknown
  try {
    parsed = parseYaml(raw)
  } catch (cause) {
    throw new CradleError(
      `${path} is not valid YAML`,
      'Delete it and run `pnpm install` to write a fresh one.',
      { cause },
    )
  }
  if (!isMapping(parsed)) {
    throw new CradleError(`${path} is not a pnpm lockfile`, 'Expected a YAML mapping.')
  }

  const lock = parsed as Lockfile
  const version = String(lock.lockfileVersion ?? '')
  // v9 introduced the packages/snapshots split. Older layouts would parse into
  // an empty tree, which is worse than saying so.
  if (!/^(?:9|10)(?:\.\d+){0,2}$/.test(version)) {
    throw new CradleError(
      `${path} has lockfileVersion ${version || '(missing)'}, which cradle cannot read`,
      'Only pnpm lockfile versions 9 and 10 are supported. Run `pnpm install` with pnpm 9 ' +
        'or newer to upgrade the lockfile.',
    )
  }
  function invalid(field: string): never {
    throw new CradleError(
      `Invalid ${field} in ${path}`,
      'Check the importer, package and snapshot entries, then refresh pnpm-lock.yaml.',
    )
  }
  for (const field of ['packages', 'snapshots', 'importers'] as const) {
    if (lock[field] !== undefined && !isMapping(lock[field])) invalid(field)
  }
  for (const [key, pkg] of Object.entries(lock.packages ?? {})) {
    if (!isMapping(pkg) || (pkg.resolution !== undefined && !isMapping(pkg.resolution)))
      invalid(`package ${key}`)
  }
  for (const [key, snapshot] of Object.entries(lock.snapshots ?? {})) {
    if (
      !isMapping(snapshot) ||
      !validRanges(snapshot.dependencies) ||
      !validRanges(snapshot.optionalDependencies)
    )
      invalid(`snapshot ${key}`)
  }
  for (const [importerPath, importer] of Object.entries(lock.importers ?? {})) {
    if (!isMapping(importer)) invalid(`importer ${importerPath}`)
    for (const field of ['dependencies', 'devDependencies', 'optionalDependencies'] as const) {
      const entries = importer[field]
      if (entries === undefined) continue
      if (!isMapping(entries)) invalid(`${field} in importer ${importerPath}`)
      for (const [name, entry] of Object.entries(entries)) {
        if (typeof entry === 'string') entries[name] = { version: entry }
        else if (!isMapping(entry) || typeof entry.version !== 'string')
          invalid(`dependency ${name} in importer ${importerPath}`)
      }
    }
  }
  return lock
}
