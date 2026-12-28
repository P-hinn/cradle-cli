import { existsSync } from 'node:fs'
import { mkdir, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { digest, type FileMeasurement } from '../core/build/analyze.js'
import { slash } from '../core/build/identity.js'
import type {
  BuildInput,
  Bundler,
  DetachedSourceMap,
  MetadataDocument,
} from '../core/build/types.js'
import { mapLimited } from '../core/concurrency.js'
import { CradleError } from '../core/errors.js'
import { parseJson } from '../core/json.js'
import { changed, readSizedFile } from '../core/read-file.js'
import { LOCKFILES, yarnManager } from '../core/resolve/detect.js'
import { buildGraph, type RootManifest } from '../core/resolve/graph.js'
import { portalDirectory } from '../core/resolve/installation.js'
import { memberFiles, projectManifest } from '../core/resolve/manifest.js'
import { sliceWorkspace } from '../core/resolve/workspace.js'
import { readUtf8 } from '../core/utf8.js'
import {
  fileSize,
  inspectTree,
  MAX_BYTES,
  type PlannedFile,
  readArtifacts,
} from './artifact-tree.js'
import { checkLocalDirectory, protectInputs, writeText } from './output.js'
import { resolveTree } from './pipeline.js'

export { measureArtifacts } from './artifact-tree.js'

function inside(root: string, file: string) {
  const rel = relative(root, file)
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

export async function projectPath(root: string, path: string, physicalRoot?: string) {
  const file = resolve(root, path)
  if (!inside(root, file)) {
    throw new CradleError(
      `Path outside the project: ${path}`,
      'Use local inputs under the project directory.',
    )
  }
  // An intermediate link could otherwise disguise the measured tree as a
  // separate output directory. Resolve the project itself once as the anchor.
  const base = physicalRoot ?? (await realpath(root))
  const actual = await realpath(file)
  if (!inside(base, actual) || relative(base, actual) !== relative(root, file)) {
    throw new CradleError(
      `Input traverses a symbolic link or leaves the project: ${path}`,
      'Use the actual project-relative path to the input.',
    )
  }
  return file
}

async function regularFile(path: string) {
  return readSizedFile(path, await fileSize(path))
}

interface FileOptions {
  artifact: string
  metadata?: string[] | undefined
  bundler?: string | undefined
  map?: string[] | undefined
  mapDir?: string | undefined
  production?: boolean | undefined
  workspace?: string | undefined
  complete?: boolean | undefined
}
interface CapturedManifest {
  path: string
  manifest: RootManifest
  sha256: string
}

function memberReader(
  projectDir: string,
  base: string,
  localPath: (path: string) => Promise<string>,
) {
  const members = new Map<string, Promise<CapturedManifest | undefined>>()
  const read = memberFiles(projectDir, base)
  async function capture(location: string, path: string) {
    let sha256: string | undefined
    const manifest = await read(location, async () => {
      const bytes = await regularFile(await localPath(path))
      sha256 = digest(bytes)
      return readUtf8(bytes, path)
    })
    return manifest && sha256 ? { path, manifest, sha256 } : undefined
  }
  return (location: string) => {
    const path = slash(join(location, 'package.json'))
    let task = members.get(path)
    if (!task) {
      task = capture(location, path)
      members.set(path, task)
    }
    return task
  }
}

/** Resolve and size both budgets before reading artifacts. A document may
 * have two roles. Index it once and use a single capture for both. */
async function inspectBuildFiles(
  projectDir: string,
  localPath: (path: string) => Promise<string>,
  artifact: string,
  options: FileOptions,
) {
  const directory = slash(relative(projectDir, artifact))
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
  const defaults = () => candidates.filter((path) => existsSync(join(projectDir, path)))
  const unique = (paths: string[]) => new Set(paths.map((path) => resolve(projectDir, path)))
  const metadataPaths = unique(options.metadata ?? defaults())
  const mapPaths = unique(options.map ?? [])
  const tree = await inspectTree(artifact)
  const selectedPaths = new Set([...metadataPaths, ...mapPaths])
  const inTree = new Map<string, number>()
  if (selectedPaths.size)
    for (const { file, size } of tree) if (selectedPaths.has(file)) inTree.set(file, size)
  const files: (PlannedFile & { artifactPath?: string })[] = await mapLimited(
    [...selectedPaths],
    16,
    async (raw) => {
      const file = await localPath(raw)
      const size = inTree.get(file) ?? (await fileSize(file))
      return { file, path: slash(relative(projectDir, file)), size }
    },
  )
  if (options.mapDir !== undefined) {
    const mirror = await localPath(options.mapDir)
    if (mirror === artifact || inside(artifact, mirror) || inside(mirror, artifact))
      throw new CradleError(
        'Overlapping map and artifact directories.',
        'Keep private maps in a separate tree.',
      )
    const privateMaps = await inspectTree(mirror, true)
    if (!privateMaps.length)
      throw new CradleError(
        'No .map files in --map-dir.',
        'Select a directory that mirrors the output tree.',
      )
    const explicit = new Map(files.map((entry) => [entry.file, entry]))
    const prefix = `${slash(relative(projectDir, mirror))}/`
    for (const { file, path: artifactPath, size } of privateMaps) {
      const prior = explicit.get(file)
      if (prior) {
        if (prior.size !== size) changed(prior.path)
        if (mapPaths.has(file))
          throw new CradleError(
            `Conflicting source map: ${prior.path}`,
            'Supply one copy of each map.',
          )
        prior.artifactPath = artifactPath
      } else files.push({ file, path: prefix + artifactPath, size, artifactPath })
      mapPaths.add(file)
    }
  }
  if (files.reduce((sum, file) => sum + file.size, 0) > MAX_BYTES)
    throw new CradleError('Build inputs exceed 256 MiB.', 'Select fewer metadata files or maps.')

  return { tree, files, directory, mapPaths, metadataPaths }
}

async function readBuildFiles(
  {
    tree,
    files,
    directory,
    mapPaths,
    metadataPaths,
  }: Awaited<ReturnType<typeof inspectBuildFiles>>,
  options: FileOptions,
) {
  const { artifacts, assets, retained } = await readArtifacts(
    tree,
    metadataPaths,
    mapPaths,
    directory,
  )
  const metadata: MetadataDocument[] = []
  for (const { file, path, size } of files) {
    if (!metadataPaths.has(file)) continue
    const captured = retained.get(file)
    const content = captured?.content ?? (await readSizedFile(file, size))
    if (!captured && mapPaths.has(file)) retained.set(file, { content })
    const raw = readUtf8(content, path)
    let data: unknown
    try {
      data = parseJson(raw, path)
    } catch (cause) {
      if (cause instanceof CradleError) throw cause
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
      sha256: captured?.sha256 ?? digest(content),
      ...(options.bundler && options.bundler !== 'auto'
        ? { bundler: options.bundler as Bundler }
        : {}),
    })
  }
  const maps: DetachedSourceMap[] = await mapLimited(
    files.filter((item) => mapPaths.has(item.file)),
    16,
    async ({ file, path, size, artifactPath }) => ({
      path,
      ...(artifactPath !== undefined ? { artifactPath } : {}),
      content: retained.get(file)?.content ?? (await readSizedFile(file, size)),
    }),
  )
  return { artifacts, assets, metadata, maps }
}

export async function loadBuildInput(
  projectDir: string,
  options: FileOptions,
): Promise<{ input: BuildInput; assets: FileMeasurement[] }> {
  if (
    options.bundler &&
    !['auto', 'vite', 'esbuild', 'rollup', 'webpack'].includes(options.bundler)
  )
    throw new CradleError('Unknown bundler.', 'Use auto, vite, esbuild, rollup or webpack.')
  const base = await realpath(projectDir)
  const localPath = (path: string) => projectPath(projectDir, path, base)
  const artifact = await localPath(options.artifact)
  const includeDev = !options.production
  const rootBytes = await regularFile(await localPath('package.json'))
  const manifest = await projectManifest(projectDir, readUtf8(rootBytes, 'package.json'))
  const member = memberReader(projectDir, base, localPath)
  // Resolve exactly the bytes whose digests we record. A lockfile name
  // or Yarn format must not be re-selected halfway through the analysis.
  const selected = LOCKFILES.find(({ file }) => existsSync(join(projectDir, file)))
  const lockfile = selected?.file
  const lockBytes = lockfile ? await regularFile(await localPath(lockfile)) : undefined
  const full =
    selected && lockfile && lockBytes
      ? await resolveTree(
          {
            lockfile,
            manager:
              selected.manager === 'yarn-classic' ? yarnManager(lockBytes) : selected.manager,
          },
          { projectDir, includeDev },
          {
            manifest,
            lockfile,
            raw: readUtf8(lockBytes, lockfile),
            member: async (_, location) => (await member(location))?.manifest,
          },
        )
      : buildGraph({
          packageManager: 'npm',
          projectDir,
          packages: new Map(),
          rootProd: new Map(),
          rootDev: new Map(),
          includeDev,
          manifest,
        })
  const graph = options.workspace !== undefined ? sliceWorkspace(full, options.workspace) : full
  const manifests: CapturedManifest[] = options.workspace
    ? []
    : [{ path: 'package.json', manifest, sha256: digest(rootBytes) }]
  const allowed = options.workspace ? new Set([options.workspace, ...graph.workspaces]) : undefined
  const selectedMembers = new Map<string, string | undefined>()
  for (const c of full.components)
    if (c.workspace && (!allowed || allowed.has(c.name))) selectedMembers.set(c.location, c.name)
  // Portal names and versions come from a manifest rather than yarn.lock's
  // placeholder. Bind those same captured bytes, once per in-scope source.
  if (graph.packageManager === 'yarn-berry')
    for (const c of graph.components) {
      const source = portalDirectory(graph, c)
      if (source && !selectedMembers.has(source)) selectedMembers.set(source, undefined)
    }
  const captures = await mapLimited(
    [...selectedMembers],
    16,
    async ([path, name]) => [name, await member(path)] as const,
  )
  for (const [name, captured] of captures) {
    if (!captured) continue
    // sliceWorkspace removes development edges owned by siblings. Keep
    // manifest evidence in that same scope and hash the original file.
    if (name === undefined || (options.workspace && name !== options.workspace)) {
      const { devDependencies: _, ...scoped } = captured.manifest
      manifests.push({ ...captured, manifest: scoped })
    } else manifests.push(captured)
  }
  const plan = await inspectBuildFiles(projectDir, localPath, artifact, options)
  const { artifacts, assets, metadata, maps } = await readBuildFiles(plan, options)
  const input = {
    graph,
    directory: plan.directory,
    artifacts,
    manifests,
    metadata,
    maps,
    completeMetadata: options.complete === true,
    ...(lockfile && lockBytes ? { lockfile, lockfileSha256: digest(lockBytes) } : {}),
  }
  return { input, assets }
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
  if (!inside(root, destination) || destination === artifact || inside(artifact, destination)) {
    throw new CradleError(
      'Unsafe build output directory.',
      'Choose a separate directory under the project, outside the measured artifacts and input files.',
    )
  }
  await checkLocalDirectory(root, destination, artifact)
  // Mirrored maps always end in .map. Only explicit inputs can share a
  // report name. A rename also leaves other names of a hard link intact.
  const sources = [
    ...(input.metadata ?? []),
    ...(input.maps ?? []).filter((map) => !map.artifactPath),
  ]
  await protectInputs(
    Object.fromEntries(sources.map(({ path }) => [`evidence file ${path}`, resolve(root, path)])),
    [...files.keys()].map((name) => join(destination, name)),
  )
  await mkdir(destination, { recursive: true })
  for (const [name, data] of files) await writeText(join(destination, name), data)
}

export async function readBuildDocument(file: string) {
  return readUtf8(await regularFile(file), file)
}
