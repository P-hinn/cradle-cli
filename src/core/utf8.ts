import { isUtf8 } from 'node:buffer'
import { readFile } from 'node:fs/promises'
import { CradleError } from './errors.js'

/** Replacing bad bytes can silently change a package, decision or source position.
 * Keep even a leading byte order mark here. File hashes cover the original bytes. */
export function readUtf8(bytes: Uint8Array, path: string): string {
  if (!isUtf8(bytes)) throw new CradleError(`Invalid UTF-8 in ${path}.`, 'Use a UTF-8 text export.')
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8')
}

export async function readTextFile(path: string) {
  return readUtf8(await readFile(path), path)
}

export async function readResponseText(response: Response) {
  return readUtf8(new Uint8Array(await response.arrayBuffer()), 'response body')
}

/** Strip only the initial marker for formats that permit it. */
export function withoutBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}
