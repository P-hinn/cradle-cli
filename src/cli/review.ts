import { CradleError } from '../core/errors.js'
import { isLanguage } from '../report/i18n/index.js'
import { type ReviewTable, renderReviewTable } from '../report/table.js'

export const reviewOptions = {
  format: { type: 'string', default: 'text' },
  lang: { type: 'string', default: 'en' },
  help: { type: 'boolean', short: 'h', default: false },
} as const

export function reviewOutput(values: { format: string; lang: string }, allowHtml = false) {
  const { format, lang } = values
  if (
    format !== 'text' &&
    format !== 'markdown' &&
    format !== 'json' &&
    !(allowHtml && format === 'html')
  ) {
    throw new CradleError(
      `Unknown --format '${format}'`,
      allowHtml ? 'Use text, markdown, json or html.' : 'Use text, markdown or json.',
    )
  }
  if (!isLanguage(lang)) throw new CradleError(`Unknown --lang '${lang}'`, 'Use en or de.')
  return {
    lang,
    render: (report: unknown, table: () => ReviewTable) =>
      format === 'json'
        ? `${JSON.stringify(report, null, 2)}\n`
        : renderReviewTable(table(), format),
  }
}
