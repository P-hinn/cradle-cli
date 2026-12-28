import { realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { DependencyGraph, ResolvedLicense } from '../../types/index.js'
import { forEachLimited } from '../concurrency.js'
import { parseJson } from '../json.js'
import { normalizeLicense } from '../sbom/license.js'
import { readTextFile } from '../utf8.js'
import { aliasNames, type RawPackage } from './graph.js'
import { pnpmFileStore, storeDirectory } from './installation.js'

/** Skip unreachable packages, including development-only trees in production
 * scans. Aliases can be the only hoisted path to a particular release. */
export async function withInstalledLicenses(
  graph: DependencyGraph,
  packages: Iterable<RawPackage>,
  candidatePaths: (pkg: RawPackage) => string[],
): Promise<DependencyGraph> {
  const included = new Map(graph.components.map((component) => [component.location, component]))
  const reachable = [...packages].filter((pkg) => included.has(pkg.location ?? pkg.key))
  const licenses = await readLicensesFromDisk(graph.projectDir, reachable, (pkg) => {
    const component = included.get(pkg.location ?? pkg.key)
    if (pkg.installationFiles || pkg.location || !component?.requests) return candidatePaths(pkg)
    const aliases = aliasNames(component)
    const nested = component.requests
      .filter((edge) => included.get(edge.from)?.workspace)
      .map((edge) => join(edge.from, 'node_modules', edge.name))
    return [
      ...new Set([
        ...candidatePaths(pkg),
        ...nested,
        ...aliases.map((alias) => join('node_modules', alias)),
      ]),
    ]
  })
  for (const pkg of reachable) {
    const component = included.get(pkg.location ?? pkg.key)
    const found = licenses.get(pkg.key)
    if (component && found) {
      component.licenses = found
      component.licenseUnknown = false
    }
  }
  return graph
}

/**
 * Read licences off the installed tree.
 *
 * npm writes the licence into its lockfile; pnpm and Yarn do not, so for those
 * the only offline source is `node_modules`. When it is not there — a fresh
 * clone, or Yarn PnP — the licence is reported as unknown and the readiness
 * checklist carries it as an open point. That is the deliberate trade in
 * SPEC.md §4: no silent network access, and no invented answer.
 */
export async function readLicensesFromDisk(
  projectDir: string,
  packages: Iterable<RawPackage>,
  candidatePaths: (pkg: RawPackage) => string[],
): Promise<Map<string, ResolvedLicense[]>> {
  const licenses = new Map<string, ResolvedLicense[]>()

  const root = resolve(projectDir)
  const physicalRoot = await realpath(root).catch(() => undefined)
  if (!physicalRoot) return licenses

  const pending = [...packages]
  const seen = new Set<string>()
  const repeated = new Set<string>()
  for (const pkg of pending) {
    if (seen.has(pkg.name)) repeated.add(pkg.name)
    seen.add(pkg.name)
  }
  // A hoisted symlink can point to the workspace even when the registry
  // holds a different copy with exactly the same name and version.
  const localFiles = new Set<string>()
  const local = pending.filter((pkg) => pkg.location && repeated.has(pkg.name))
  await forEachLimited(local, 24, async (pkg) => {
    if (!pkg.location) return
    const path = within(root, join(pkg.location, 'package.json'))
    if (!path) return
    const file = await realpath(path).catch(() => undefined)
    if (file) localFiles.add(file)
  })

  await forEachLimited(pending, 24, async (pkg) => {
    // A symlink or hoisted fallback may belong to a different peer snapshot
    // with an identical name and version.
    const candidates = pkg.peerSnapshot
      ? [pnpmStore(pkg.name, pkg.key)]
      : pkg.memberManifest && !pkg.localDirectory
        ? []
        : candidatePaths(pkg)
    for (const candidate of candidates) {
      // pnpm can keep a separate file: installation. Prefer that manifest,
      // then fall back to the exact source already used to resolve its version.
      if (pkg.memberManifest && candidate === pkg.localDirectory) break
      const path = within(root, join(candidate, 'package.json'))
      if (path === undefined) continue

      let raw: string
      try {
        // Keep pnpm links inside the checkout but never read through an
        // installed package that points outside the selected project.
        const file = await realpath(path)
        if (pkg.peerSnapshot && relative(physicalRoot, file) !== relative(root, path)) continue
        if (within(physicalRoot, file) === undefined || (!pkg.location && localFiles.has(file)))
          continue
        raw = await readTextFile(file)
      } catch {
        continue
      }

      let manifest: { name?: unknown; version?: unknown; license?: unknown; licenses?: unknown }
      try {
        manifest = parseJson(raw) as typeof manifest
      } catch {
        continue
      }
      // A hoisted path can hold a different package of the same name at
      // another version; only trust the file if it is the one we asked for.
      if (!manifest || manifest.name !== pkg.name) continue
      if (manifest.version === undefined) {
        if (!pkg.location && repeated.has(pkg.name)) continue
      } else if (manifest.version !== pkg.version) continue

      const found = normalizeLicense(manifest)
      if (found.length > 0) {
        licenses.set(pkg.key, found)
        return
      }
    }
    if (pkg.memberManifest) {
      const found = normalizeLicense(pkg.memberManifest)
      if (found.length) licenses.set(pkg.key, found)
    }
  })

  return licenses
}

/**
 * Resolve a project-relative path, refusing anything that leaves the project.
 *
 * Package names and install locations come out of a lockfile, which is an input
 * like any other. A package named `../../secret` would otherwise make cradle read
 * a package.json outside the project and copy its licence into the SBOM.
 */
function within(root: string, candidate: string): string | undefined {
  const path = resolve(root, candidate)
  const rel = relative(root, path)
  if (rel === '' || isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) return undefined
  return path
}

function pnpmStore(name: string, snapshot: string) {
  return join('node_modules', '.pnpm', storeDirectory(snapshot), 'node_modules', name)
}

/** Where pnpm puts a package: `.pnpm/@scope+name@version/node_modules/@scope/name`. */
export function pnpmCandidates(pkg: RawPackage, snapshot?: string): string[] {
  if (pkg.localDirectory) return [pnpmFileStore(pkg.name, pkg.localDirectory), pkg.localDirectory]
  if (pkg.location) return [pkg.location]
  const flattened = pkg.name.replace('/', '+')
  return [
    ...(snapshot ? [pnpmStore(pkg.name, snapshot)] : []),
    join('node_modules', '.pnpm', `${flattened}@${pkg.version}`, 'node_modules', pkg.name),
    join('node_modules', pkg.name),
  ]
}

/** A workspace has its own manifest. Yarn hoists registry dependencies. */
export function hoistedCandidates(pkg: RawPackage): string[] {
  if (pkg.memberManifest) return []
  return [pkg.location ?? join('node_modules', pkg.name)]
}
