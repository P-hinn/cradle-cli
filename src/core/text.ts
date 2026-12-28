/** Escaping shared by the standalone reports, CI comments and local drafts. */
const HTML_ENTITIES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

/** Escape text for use in element content or a quoted attribute value. */
export function escapeHtml(value: unknown): string {
  return String(value).replace(/[&<>"']/g, (character) => HTML_ENTITIES[character] ?? character)
}

export function singleLine(value: string): string {
  return value.replace(/[\p{Cc}\u2028\u2029]/gu, ' ')
}

export function releaseLabel({ name, version }: { name: string; version: string }) {
  return `${name}@${version || '?'}`
}

export function markdownCell(value: string): string {
  return escapeHtml(singleLine(value)).replace(/[\\|`*_[\]~]/g, '\\$&')
}

/** Keep ordinary identifiers compact. Escape markup in free-form supplier values. */
export function inlineCode(value: string): string {
  return /^[a-z0-9._+/@:-]+$/i.test(value) ? `\`${value}\`` : `<code>${markdownCell(value)}</code>`
}
