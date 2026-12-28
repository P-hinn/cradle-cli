import { CradleError } from '../core/errors.js'
import { BSI_TR_03183_2 } from '../core/readiness/profiles/bsi-tr-03183.js'
import { isLanguage, LANGUAGES } from '../report/i18n/index.js'
import { type ReviewTable, renderReviewTable } from '../report/table.js'

export const reviewOptions = {
  format: { type: 'string', default: 'text' },
  lang: { type: 'string', default: 'en' },
  help: { type: 'boolean', short: 'h', default: false },
} as const

export function parseLanguage(lang: string) {
  if (!isLanguage(lang))
    throw new CradleError(`Unknown --lang '${lang}'`, `Use ${LANGUAGES.join(' or ')}.`)
  return lang
}

export function parseProfile(profile: string | undefined) {
  if (profile !== undefined && profile !== BSI_TR_03183_2.id) {
    throw new CradleError(
      `Unknown --profile '${profile}'`,
      `Use ${BSI_TR_03183_2.id} (BSI TR-03183-2 v${BSI_TR_03183_2.version}).`,
    )
  }
  return profile
}

export function reviewOutput(values: { format: string; lang: string }, allowHtml = false) {
  const { format } = values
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
  const lang = parseLanguage(values.lang)
  return {
    lang,
    render: (report: unknown, table: () => ReviewTable) =>
      format === 'json'
        ? `${JSON.stringify(report, null, 2)}\n`
        : renderReviewTable(table(), format),
  }
}
