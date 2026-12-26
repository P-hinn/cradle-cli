import { CradleError } from '../errors.js'

type RecordValue = Record<string, unknown>

/** Validate the container before consuming optional arrays in external JSON. */
export function objectList<T extends object>(raw: T[] | undefined, source: string): T[]
export function objectList(raw: unknown, source: string): RecordValue[]
export function objectList(raw: unknown, source: string): RecordValue[] {
  if (raw === undefined) return []
  if (
    !Array.isArray(raw) ||
    raw.some((row) => !row || Array.isArray(row) || typeof row !== 'object')
  ) {
    throw new CradleError(`${source} is malformed`, 'Expected an array of objects.')
  }
  return raw
}
