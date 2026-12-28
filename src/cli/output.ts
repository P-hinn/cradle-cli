import { randomUUID } from 'node:crypto'
import { lstat, open, rename, rm, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { forEachLimited } from '../core/concurrency.js'
import { CradleError } from '../core/errors.js'
import { LOCKFILES } from '../core/resolve/detect.js'

/** Free-form output names must not replace the project's inputs. */
export function projectFiles(directory: string): Record<string, string> {
  const paths: Record<string, string> = { 'package.json': join(directory, 'package.json') }
  for (const { file } of LOCKFILES) paths[file] = join(directory, file)
  return paths
}

/** Implicit report directories belong to the selected project. A caller
 * can explicitly select a separate, trusted directory with --output-dir. */
export async function reportDirectory(project: string, override?: string) {
  const dir = resolve(project, override ?? '.cradle')
  if (override === undefined) await checkLocalDirectory(project, dir)
  return dir
}

async function existing(path: string, follow = false) {
  try {
    return await (follow ? stat : lstat)(path, { bigint: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

async function outputEntry(path: string) {
  const entry = await existing(path)
  if (entry && !entry.isFile())
    throw new CradleError(`Output is not a regular file: ${path}`, 'Choose a regular output file.')
  return entry
}

/** Check the entire set of destinations before replacing the first file.
 * Reject symlinks, including dangling ones. Compare file identities so
 * case aliases and hard links to supplied inputs cannot slip through. */
export async function protectInputs(
  inputs: Record<string, string | undefined>,
  outputs: readonly string[],
) {
  if (!outputs.length) return
  const sources = new Map<string, string>()
  const reserved = new Map<string, string>()
  for (const [label, path] of Object.entries(inputs)) {
    if (path === undefined) continue
    const absolute = resolve(path)
    reserved.set(absolute, label)
    const source = await existing(absolute, true)
    if (source) sources.set(`${source.dev}:${source.ino}`, label)
  }
  await forEachLimited(outputs, 16, async (path) => {
    const target = await outputEntry(path)
    // A new Markdown file at npm-shrinkwrap.json or vex.json would
    // become a broken input on the next scan, even if it is absent now.
    const label =
      reserved.get(resolve(path)) ?? (target && sources.get(`${target.dev}:${target.ino}`))
    if (label)
      throw new CradleError(
        target
          ? `Would overwrite the supplied ${label} at ${path}.`
          : `Would overwrite the reserved input path for ${label} at ${path}.`,
        'Use a separate --output-dir or choose a different output file.',
      )
  })
}

/** A workspace path comes from the lockfile. Check existing parents before
 * loading local decisions or creating missing directories. */
export async function checkLocalDirectory(root: string, directory: string, measured?: string) {
  const rel = relative(root, directory)
  if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) {
    throw new CradleError(
      'Workspace directory is outside this project.',
      'Check the location recorded in the lockfile.',
    )
  }
  const tree = measured ? await lstat(measured, { bigint: true }) : undefined
  let current = root
  for (const segment of rel.split(sep)) {
    current = join(current, segment)
    const entry = await existing(current)
    if (!entry) return
    // On a case-insensitive filesystem, different spellings can refer to
    // the same directory even when the final output path does not exist yet.
    if (tree && entry.dev === tree.dev && entry.ino === tree.ino)
      throw new CradleError(
        'Output directory is inside the measured artifact tree.',
        'Choose a separate output directory.',
      )
    if (!entry.isDirectory()) {
      throw new CradleError(
        `Output directory traverses a symbolic link or a file: ${current}`,
        'Use a regular directory inside the project.',
      )
    }
  }
}

/** Publish a complete file in one rename. Never truncate an existing inode,
 * which may still be linked from an archive of a previous scan. */
export async function writeText(path: string, content: string) {
  // Recheck even after preflight. Single-file writers also use this path.
  const entry = await outputEntry(path)
  const temp = join(dirname(path), `.cradle-${randomUUID()}.tmp`)
  const file = await open(temp, 'wx', entry ? Number(entry.mode) & 0o777 : 0o666)
  try {
    try {
      await file.writeFile(content, 'utf8')
    } finally {
      await file.close()
    }
    await rename(temp, path)
  } catch (error) {
    await rm(temp, { force: true })
    throw error
  }
}
