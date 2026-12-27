import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, mkdir, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { digest } from '../core/build/analyze.js'
import { slash } from '../core/build/identity.js'
import type { BuildInput, BuildInputFile, Bundler, MetadataDocument } from '../core/build/types.js'
import { CradleError } from '../core/errors.js'
import { detectPackageManager } from '../core/resolve/detect.js'
import { buildGraph, type RootManifest } from '../core/resolve/graph.js'
import { readManifest, readMemberManifest } from '../core/resolve/manifest.js'
import { sliceWorkspace } from '../core/resolve/workspace.js'
import { loadGraph } from './pipeline.js'

const MAX_FILE = 64 * 1024 * 1024
const MAX_BYTES = 256 * 1024 * 1024
const MAX_FILES = 20000
const MAX_DEPTH = 64

function inside(root: string, file: string) {
  const rel = relative(root, file)
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

export async function projectPath(root: string, path: string) {
  const file = resolve(root, path)
  if (!inside(root, file)) {
    throw new CradleError(
      `Path outside the project: ${path}`,
      'Use local inputs under the project directory.',
    )
  }
  // An intermediate link could otherwise disguise the measured tree as a
  // separate output directory. Resolve the project itself once as the anchor.
  const [base, actual] = await Promise.all([realpath(root), realpath(file)])
  if (!inside(base, actual) || relative(base, actual) !== relative(root, file)) {
    throw new CradleError(
      `Input traverses a symbolic link or leaves the project: ${path}`,
      'Use the actual project-relative path to the input.',
    )
  }
  return file
}

async function regularFile(path: string) {
  const info = await lstat(path)
  if (!info.isFile() || info.size > MAX_FILE)
    throw new CradleError(
      `Unsupported input: ${path}`,
      'Use regular files up to 64 MiB. Symbolic links are not followed.',
    )
  return readFile(path)
}

/** The verification boundary is the actual tree. Never enumerate paths from a supplied manifest. */
export async function readArtifacts(directory: string) {
  const files: BuildInputFile[] = []
  let bytes = 0
  let entries = 0
  async function walk(path: string, depth: number) {
    const stat = await lstat(path)
    if (stat.isSymbolicLink() || depth > MAX_DEPTH || ++entries > MAX_FILES)
      throw new CradleError(
        `Unsafe or oversized artifact tree at ${path}`,
        'Use a directory without symlinks, with at most 20,000 entries and 64 levels.',
      )
    if (stat.isDirectory()) {
      for (const name of (await readdir(path)).sort()) await walk(join(path, name), depth + 1)
      return
    }
    if (depth === 0)
      throw new CradleError(
        `Expected an artifact directory: ${path}`,
        'Select the directory containing the emitted files.',
      )
    bytes += stat.size
    if (bytes > MAX_BYTES)
      throw new CradleError('Artifact tree exceeds 256 MiB.', 'Select a smaller build directory.')
    files.push({ path: slash(relative(directory, path)), content: await regularFile(path) })
  }
  await walk(directory, 0)
  return files
}

interface FileOptions {
  artifact: string
  metadata?: string[] | undefined
  bundler?: string | undefined
  map?: string[] | undefined
  production?: boolean | undefined
  workspace?: string | undefined
  complete?: boolean | undefined
}
export async function loadBuildInput(
  projectDir: string,
  options: FileOptions,
): Promise<BuildInput> {
  const artifact = await projectPath(projectDir, options.artifact)
  const directory = slash(relative(projectDir, artifact))
  const includeDev = !options.production
  const manifestPath = await projectPath(projectDir, 'package.json')
  const manifestSha = digest(await regularFile(manifestPath))
  const manifest = await readManifest(projectDir)
  const lockNames = [
    'package-lock.json',
    'npm-shrinkwrap.json',
    'pnpm-lock.yaml',
    'yarn.lock',
    'bun.lock',
    'bun.lockb',
  ]
  const lockfile = lockNames.some((name) => existsSync(join(projectDir, name)))
    ? (await detectPackageManager(projectDir)).lockfile
    : undefined
  const lockfileSha256 = lockfile
    ? digest(await regularFile(await projectPath(projectDir, lockfile)))
    : undefined
  const full = lockfile
    ? await loadGraph({ projectDir, includeDev })
    : buildGraph({
        packageManager: 'npm',
        projectDir,
        packages: new Map(),
        rootProd: new Map(),
        rootDev: new Map(),
        includeDev,
        manifest,
      })
  const graph = options.workspace ? sliceWorkspace(full, options.workspace) : full
  const manifests: { path: string; manifest: RootManifest; sha256: string }[] = options.workspace
    ? []
    : [{ path: 'package.json', manifest, sha256: manifestSha }]
  for (const c of full.components) {
    if (
      !c.workspace ||
      (options.workspace && c.name !== options.workspace && !graph.workspaces.includes(c.name))
    )
      continue
    const member = await readMemberManifest(projectDir, c.location)
    if (member) {
      const path = slash(join(c.location, 'package.json'))
      manifests.push({
        path,
        manifest: member,
        sha256: digest(await regularFile(await projectPath(projectDir, path))),
      })
    }
  }
  const artifacts = await readArtifacts(artifact)
  const mapPaths = options.map ?? []
  const candidates = [
    join(directory, '.vite', 'manifest.json'),
    join(directory, 'manifest.json'),
    ...[
      'metafile.json',
      'meta.json',
      'esbuild-meta.json',
      'rollup-output.json',
      'rollup.json',
      'webpack-stats.json',
      'stats.json',
    ].flatMap((name) => [name, join(directory, name)]),
  ]
  const defaults = candidates.filter((path) => existsSync(join(projectDir, path)))
  const metadata: MetadataDocument[] = []
  const maps: BuildInputFile[] = []
  let extra = 0
  const read = async (raw: string) => {
    const file = await projectPath(projectDir, raw)
    const path = slash(relative(projectDir, file))
    const content = await regularFile(file)
    extra += content.length
    if (extra > MAX_BYTES)
      throw new CradleError('Build inputs exceed 256 MiB.', 'Select fewer metadata files.')
    return { path, content }
  }
  if (
    options.bundler &&
    !['auto', 'vite', 'esbuild', 'rollup', 'webpack'].includes(options.bundler)
  )
    throw new CradleError('Unknown bundler.', 'Use auto, vite, esbuild, rollup or webpack.')
  for (const file of new Set(options.metadata ?? defaults)) {
    const { path, content } = await read(file)
    let data: unknown
    try {
      data = JSON.parse(content.toString('utf8'))
    } catch {
      throw new CradleError(
        `Invalid metadata JSON in ${path}`,
        'Export the bundler metadata as JSON.',
      )
    }
    // A web app manifest can occupy the same conventional filename as Vite.
    if (
      !options.metadata &&
      path === `${directory}/manifest.json` &&
      !(
        typeof data === 'object' &&
        data !== null &&
        Object.values(data).some((row) => row && typeof row.file === 'string')
      )
    )
      continue
    metadata.push({
      path,
      data,
      sha256: digest(content),
      ...(options.bundler && options.bundler !== 'auto'
        ? { bundler: options.bundler as Bundler }
        : {}),
    })
  }
  for (const file of new Set(mapPaths)) maps.push(await read(file))
  return {
    graph,
    directory,
    artifacts,
    manifests,
    metadata,
    maps,
    completeMetadata: options.complete === true,
    ...(lockfile && lockfileSha256 ? { lockfile, lockfileSha256 } : {}),
  }
}

/** Refuse to write into the measured tree or through a symlink.
 * A fresh temporary inode also avoids modifying an input through a hard link. */
export async function saveBuild(
  projectDir: string,
  input: BuildInput,
  dir: string,
  files: Map<string, string>,
) {
  const root = resolve(projectDir)
  const destination = resolve(root, dir)
  const artifact = resolve(root, input.directory)
  const sources = [...(input.metadata ?? []), ...(input.maps ?? [])].map((f) =>
    resolve(root, f.path),
  )
  if (
    !inside(root, destination) ||
    destination === artifact ||
    inside(artifact, destination) ||
    [...files.keys()].some((name) => sources.includes(join(destination, name)))
  ) {
    throw new CradleError(
      'Unsafe build output directory.',
      'Choose a separate directory under the project, outside the measured artifacts and input files.',
    )
  }
  let parent = root
  for (const part of relative(root, destination).split(sep)) {
    parent = join(parent, part)
    if (!existsSync(parent)) await mkdir(parent)
    if (!(await lstat(parent)).isDirectory())
      throw new CradleError(
        'Build output traverses a symbolic link or a file.',
        'Use a regular output directory.',
      )
  }
  for (const [name, data] of files) {
    const temp = join(destination, `.${name}.${randomUUID()}.tmp`)
    try {
      await writeFile(temp, data, { flag: 'wx' })
      await rename(temp, join(destination, name))
    } finally {
      await rm(temp, { force: true })
    }
  }
}

export async function readBuildDocument(file: string) {
  return (await regularFile(file)).toString('utf8')
}
