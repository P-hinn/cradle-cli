import { createHash } from 'node:crypto'
import type { Dirent } from 'node:fs'
import { lstat, opendir } from 'node:fs/promises'
import { resolve, sep } from 'node:path'
import { digest, type FileMeasurement, needsContent } from '../core/build/analyze.js'
import { copyAsset, selectedDataFile, validData } from '../core/build/copies.js'
import { copiedTree } from '../core/build/identity.js'
import { hasWasmCode } from '../core/build/payload.js'
import type { BuildInputFile } from '../core/build/types.js'
import { forEachLimited, mapLimited } from '../core/concurrency.js'
import { CradleError } from '../core/errors.js'
import { changed, openInput, readSizedFile } from '../core/read-file.js'

const MAX_FILE = 64 * 1024 * 1024
export const MAX_BYTES = 256 * 1024 * 1024
const MAX_FILES = 20000
const MAX_DEPTH = 64

export async function fileSize(path: string) {
  const info = await lstat(path)
  if (!info.isFile() || info.size > MAX_FILE)
    throw new CradleError(
      `Unsupported input: ${path}`,
      'Use regular files up to 64 MiB. Symbolic links are not followed.',
    )
  return info.size
}

export interface PlannedFile {
  file: string
  path: string
  size: number
}

/** The verification boundary is the actual tree. Never enumerate paths from a supplied manifest.
 * Keep the order deterministic and cap concurrent reads, including in wide directories. */
export async function inspectTree(directory: string, mapsOnly = false) {
  let budget = MAX_BYTES
  if (!(await lstat(directory)).isDirectory())
    throw new CradleError(
      `Expected a directory: ${directory}`,
      'Select the directory containing the emitted files or private maps.',
    )
  type Tree = (Tree | PlannedFile)[]
  const root: Tree = []
  let pending = [{ parent: resolve(directory), prefix: '', items: root }]
  let depth = 0
  let entries = 1 // Include the root directory.
  // Enumerate one level at a time, keeping sibling reads bounded.
  while (pending.length) {
    depth++
    const level = pending
    pending = []
    await forEachLimited(level, 16, async ({ parent, prefix, items }) => {
      // Bound enumeration itself, even if a single directory dwarfs the limit.
      const children: Dirent[] = []
      for await (const child of await opendir(parent, { bufferSize: 128 })) {
        if (++entries > MAX_FILES || depth > MAX_DEPTH)
          throw new CradleError(
            `Oversized file tree at ${parent}`,
            'Use at most 20,000 entries and 64 levels.',
          )
        children.push(child)
      }
      children.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      // Dirent names are individual path segments. Carry the normalized
      // relative prefix instead of resolving both paths for every file.
      const absolute = parent.endsWith(sep) ? parent : parent + sep
      for (const child of children) {
        const file = absolute + child.name
        if (child.isSymbolicLink() || child.name.includes('\\'))
          throw new CradleError(
            `Unsafe entry in file tree: ${file}`,
            'Use a directory without symlinks or backslashes in file names.',
          )
        if (child.isDirectory()) {
          const branch: Tree = []
          items.push(branch)
          pending.push({ parent: file, prefix: `${prefix}${child.name}/`, items: branch })
        } else if (!mapsOnly || child.name.endsWith('.map')) {
          items.push({ file, path: prefix + child.name, size: 0 })
        }
      }
    })
  }
  // The tree is ordered by name within each directory, regardless of
  // which of the sibling reads completed first.
  const paths: PlannedFile[] = []
  function append(items: Tree) {
    for (const entry of items) {
      if (Array.isArray(entry)) append(entry)
      else paths.push(entry)
    }
  }
  append(root)
  // Validate the entire budget before opening the first file. Reads still
  // check sizes again to detect changes after this phase.
  await forEachLimited(paths, 16, async (entry) => {
    entry.size = await fileSize(entry.file)
    budget -= entry.size
    if (budget < 0)
      throw new CradleError(
        mapsOnly ? 'Build inputs exceed 256 MiB.' : 'Artifact tree exceeds 256 MiB.',
        'Select fewer inputs or a smaller build directory.',
      )
  })
  return paths
}

async function measureFile(file: string, path: string, size: number): Promise<FileMeasurement> {
  const blockSize = 256 * 1024
  if (size <= blockSize)
    return { path, bytes: size, sha256: digest(await readSizedFile(file, size)) }
  const hash = createHash('sha256')
  let bytes = 0
  const block = Buffer.allocUnsafe(blockSize)
  const handle = await openInput(file)
  try {
    while (bytes <= size) {
      const { bytesRead } = await handle.read(block)
      if (!bytesRead) break
      bytes += bytesRead
      hash.update(block.subarray(0, bytesRead))
    }
  } finally {
    await handle.close()
  }
  if (bytes !== size) changed(path)
  return { path, bytes, sha256: hash.digest('hex') }
}

export async function readArtifacts(
  files: PlannedFile[],
  metadata: ReadonlySet<string>,
  maps: ReadonlySet<string>,
  directory: string,
) {
  const retained = new Map<string, { content: Buffer; sha256?: string }>()
  const tree = copiedTree(directory)
  const manifests = new Map<string, PlannedFile>()
  const indices = new Set<string>()
  for (const entry of files) {
    const { path } = entry
    if (path === 'package.json' || path.endsWith('/package.json')) manifests.set(path, entry)
    if (path === 'index.js' || path.endsWith('/index.js')) indices.add(path)
  }
  // Share one capture between candidate JSON data entries and the manifest
  // itself, even when directory traversal visits the entry first.
  const captures = new Map<string, Promise<Buffer>>()
  const selected = new Map<string, Promise<string | undefined>>()
  function capture({ file, size }: PlannedFile) {
    let bytes = captures.get(file)
    if (!bytes) {
      bytes = readSizedFile(file, size)
      captures.set(file, bytes)
    }
    return bytes
  }
  function selectedEntry(manifest: PlannedFile) {
    let target = selected.get(manifest.path)
    if (!target) {
      target = capture(manifest).then((content) =>
        selectedDataFile({ path: manifest.path, content }, (path) => indices.has(path)),
      )
      selected.set(manifest.path, target)
    }
    return target
  }
  const entries = await mapLimited(
    files,
    16,
    async ({ file, path, size }): Promise<BuildInputFile | FileMeasurement> => {
      if (!metadata.has(file) && !maps.has(file) && !needsContent(path)) {
        const kind = copyAsset(path, size)
        if (kind) {
          const owner = tree.manifest(path)
          const manifest = owner ? manifests.get(owner) : undefined
          if (manifest && (kind === 'wasm' || (await selectedEntry(manifest)) === path)) {
            const bytes = await readSizedFile(file, size)
            const payload =
              kind === 'wasm' ? hasWasmCode(bytes) : validData({ path, content: bytes })
            return {
              path,
              bytes: size,
              sha256: digest(bytes),
              ...(payload ? { payload: true } : {}),
            }
          }
        }
        return measureFile(file, path, size)
      }
      const content = manifests.has(path)
        ? await capture({ file, path, size })
        : await readSizedFile(file, size)
      if (metadata.has(file)) {
        const sha256 = digest(content)
        retained.set(file, { content, sha256 })
        return { path, bytes: size, sha256 }
      }
      if (maps.has(file)) retained.set(file, { content })
      return { path, content }
    },
  )
  const artifacts: BuildInputFile[] = []
  const assets: FileMeasurement[] = []
  for (const entry of entries) {
    if ('content' in entry) artifacts.push(entry)
    else assets.push(entry)
  }
  return { artifacts, assets, retained }
}

/** Verification needs digests only. Never retain all payload bytes or parse source maps. */
export async function measureArtifacts(directory: string) {
  const files = await inspectTree(directory)
  return mapLimited(files, 16, ({ file, path, size }) => measureFile(file, path, size))
}
