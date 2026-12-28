import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { CradleError } from './errors.js'

// Also refuse a final symlink substituted after lstat on platforms with
// O_NOFOLLOW. Non-blocking open avoids waiting on a substituted FIFO.
export function openInput(path: string) {
  return open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
}

export function changed(path: string): never {
  throw new CradleError(
    `File size changed during measurement: ${path}`,
    'Choose a stable copy of the input directory.',
  )
}

/** A file growing after lstat must not bypass the input budget. One extra
 * byte distinguishes an exact read from a truncated prefix. */
export async function readSizedFile(path: string, size: number) {
  const content = Buffer.allocUnsafe(size + 1)
  const handle = await openInput(path)
  let offset = 0
  try {
    while (offset <= size) {
      const { bytesRead } = await handle.read(content, offset, content.length - offset)
      if (!bytesRead) break
      offset += bytesRead
    }
  } finally {
    await handle.close()
  }
  if (offset !== size) changed(path)
  return content.subarray(0, size)
}
