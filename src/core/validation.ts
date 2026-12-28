/** Human-readable identifiers must contain at least one non-space character. */
export function isText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Date.parse alone accepts numbers and silently rolls invalid calendar days into the next month. */
export function isoTimestamp(value: unknown): number {
  if (typeof value !== 'string') return Number.NaN
  const date =
    /^(\d{4}-\d{2}-\d{2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/i.exec(
      value,
    )?.[1]
  if (!date) return Number.NaN
  const day = Date.parse(date)
  if (!Number.isFinite(day) || new Date(day).toISOString().slice(0, 10) !== date) return Number.NaN
  return value === date ? day : Date.parse(value)
}

/** A full timestamp with seconds and a UTC designator or numeric offset. */
export function zonedTimestamp(value: unknown): number {
  return typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.test(value)
    ? isoTimestamp(value)
    : Number.NaN
}

export const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/** Standard Base64, optionally without padding. Buffer.from alone ignores
 * trailing symbols, malformed padding and non-zero unused bits. */
export function decodeBase64(value: string) {
  if (!/^[a-zA-Z0-9+/]*={0,2}$/.test(value)) return
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0
  if (padding && value.length % 4) return
  const length = value.length - padding
  const unused = (6 * length) % 8
  if (unused === 6 || (unused && BASE64.indexOf(value.charAt(length - 1)) & ((1 << unused) - 1)))
    return
  return Buffer.from(value, 'base64')
}
