import { escapeHtml, markdownCell, singleLine } from '../core/text.js'

export { markdownCell, singleLine }

export interface ReviewTable {
  title: string
  summary: string
  columns: string[]
  rows: string[][]
  notes: string[]
  /** Use stacked lines when a table is too wide for a terminal. */
  textRow?: (cells: string[], index: number) => string[]
}

export function renderReviewTable(
  table: ReviewTable,
  format: 'text' | 'markdown' | 'html',
): string {
  const { title, summary, columns, rows, notes } = table
  if (format === 'html') {
    const row = (cells: string[], tag: string) =>
      `<tr>${cells.map((value) => `<${tag}>${escapeHtml(value)}</${tag}>`).join('')}</tr>`
    return `<section><h2>${escapeHtml(title)}</h2>
<p class="section-note">${escapeHtml(summary)}</p>
${rows.length ? `<div class="scroll"><table><thead>${row(columns, 'th')}</thead><tbody>${rows.map((values) => row(values, 'td')).join('\n')}</tbody></table></div>` : ''}
${notes.map((note) => `<p class="section-note">${escapeHtml(note)}</p>`).join('\n')}</section>`
  }
  if (format === 'markdown') {
    const row = (cells: string[]) => `| ${cells.map(markdownCell).join(' | ')} |`
    const lines = [`### ${markdownCell(title)}`, '', markdownCell(summary), '']
    if (rows.length) {
      lines.push(row(columns), row(columns.map(() => '---')))
      for (const cells of rows) lines.push(row(cells))
      lines.push('')
    }
    return [...lines, ...notes.map((note) => `- ${markdownCell(note)}`), ''].join('\n')
  }
  const lines = [title, summary, '']
  if (table.textRow) {
    for (const [index, row] of rows.entries()) lines.push(...table.textRow(row, index), '')
  } else if (rows.length) {
    const widths = columns.map((c) => c.length)
    for (const row of rows)
      row.forEach((v, i) => {
        widths[i] = Math.min(42, Math.max(widths[i] ?? 0, v.length))
      })
    for (const row of [columns, ...rows]) {
      lines.push(
        row
          .map((v, i) => v.padEnd(widths[i] ?? 0))
          .join('  ')
          .trimEnd(),
      )
    }
    lines.push('')
  }
  return [...lines, ...notes.map((note) => `  ! ${note}`), ''].map(singleLine).join('\n')
}
