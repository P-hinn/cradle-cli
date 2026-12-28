import { glob } from 'node:fs/promises'
import { dirname, isAbsolute, win32 } from 'node:path'
import type { ResolveNote } from '../../types/index.js'
import { CradleError } from '../errors.js'
import type { RawPackage, RootManifest } from './graph.js'
import { type ResolutionFiles, readMembers } from './manifest.js'
import type { YarnEntry } from './yarn.js'

interface Member {
  manifest: RootManifest
  pkg: RawPackage
}

// Classic omits local packages from yarn.lock. Only expand the project's
// declared patterns, and never search installed modules for workspace members.
async function classicPaths(projectDir: string, root: RootManifest) {
  const paths = new Set<string>()
  const excluded = new Set<string>()
  const workspaces = root.workspaces
  const patterns = Array.isArray(workspaces) ? workspaces : workspaces?.packages
  if (patterns === undefined) return paths
  if (!Array.isArray(patterns)) {
    throw new CradleError(
      'Invalid workspaces in package.json.',
      'Supply an array of package patterns.',
    )
  }
  for (const raw of patterns) {
    const pattern = typeof raw === 'string' ? raw.replace(/^!/, '').replace(/\/+$/, '') : ''
    if (
      !pattern ||
      pattern.includes('..') ||
      pattern.includes('\\') ||
      isAbsolute(pattern) ||
      win32.isAbsolute(pattern)
    ) {
      throw new CradleError(
        'Invalid workspace pattern in package.json.',
        'Use a project-relative pattern such as packages/*.',
      )
    }
    const matches = raw.startsWith('!') ? excluded : paths
    for await (const path of glob(`${pattern}/package.json`, {
      cwd: projectDir,
      exclude: (path) =>
        path.split(/[/\\]/).some((part) => ['node_modules', '.git', '.yarn'].includes(part)),
    })) {
      const location = dirname(path).replaceAll('\\', '/')
      if (location !== '.') matches.add(location)
    }
  }
  for (const path of excluded) paths.delete(path)
  return paths
}

/** Berry records workspace paths and a placeholder version. Read the actual
 * manifest for the version and the production/development split in both Yarns. */
export async function yarnWorkspaces(
  projectDir: string,
  manager: 'yarn-classic' | 'yarn-berry',
  root: RootManifest,
  entries: YarnEntry[],
  notes: ResolveNote[],
  memberManifest?: ResolutionFiles['member'],
) {
  const paths = new Map<string, string | undefined>()
  if (manager === 'yarn-classic') {
    for (const path of await classicPaths(projectDir, root)) paths.set(path, undefined)
  } else {
    for (const entry of entries) {
      if (!entry.workspace || !entry.resolution) continue
      const location = entry.resolution.slice(
        entry.resolution.indexOf('@workspace:') + '@workspace:'.length,
      )
      if (!location) continue
      const existing = paths.get(location)
      if (existing && existing !== entry.name) {
        throw new CradleError(
          `Conflicting Yarn workspaces at ${location}.`,
          'Use a single workspace name per location and refresh yarn.lock.',
        )
      }
      paths.set(location, entry.name)
    }
    paths.delete('.')
  }
  const members = new Map<string, Member>()
  const locations = [...paths.keys()].sort((a, b) => a.localeCompare(b))
  for (const [location, manifest] of await readMembers(projectDir, locations, memberManifest)) {
    const expected = paths.get(location)
    const name = manifest?.name
    if (!manifest || !name || (expected && name !== expected)) {
      notes.push({
        kind: 'unresolved-dependency',
        subject: expected ?? location,
        message: `No matching workspace manifest was found in ${location}.`,
        hint: 'Include each workspace package.json and refresh yarn.lock.',
      })
      continue
    }
    if (members.has(name) || name === root.name) {
      throw new CradleError(
        `Duplicate workspace name '${name}'.`,
        'Use distinct names for the project and its workspaces.',
      )
    }
    members.set(name, {
      manifest,
      pkg: {
        key: `workspace:${location}`,
        name,
        version: manifest.version?.trim() ?? '',
        workspace: true,
        memberManifest: manifest,
        location,
        dependencies: new Map(),
        optional: new Set(Object.keys(manifest.optionalDependencies ?? {})),
      },
    })
  }
  return members
}
