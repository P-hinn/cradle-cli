import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { ProfileReport } from '../../src/core/readiness/profiles/bsi-tr-03183.js'
import { renderProfileAnnotations, renderProfileMarkdown } from '../../src/report/profile.js'
import { cli, scratch } from '../support/cli.js'
import { fixture } from '../support/fixtures.js'

const profile = ['--profile', 'bsi-tr-03183']
const args = ['check', fixture('npm-basic'), '--offline', ...profile]

async function report(): Promise<ProfileReport> {
  const result = await cli([...args, '--format', 'json'])
  expect(result.code, result.err).toBe(0)
  return JSON.parse(result.out).profile
}

describe('BSI profile across reports', () => {
  it('keeps the gate independent of open profile fields across all output formats', async () => {
    const data = await report()
    expect(data.requiredFieldsSatisfied).toBe(false)
    const [text, markdown, workflow] = await Promise.all(
      ['text', 'markdown', 'github'].map((format) => cli([...args, '--format', format])),
    )
    if (!text || !markdown || !workflow) throw new Error('Missing CLI output')
    for (const result of [text, markdown, workflow]) {
      expect(result.code, result.err).toBe(0)
      expect(result.out).toContain(data.profile.title)
    }
    expect(text.out).toContain(`${data.counts.met} met`)
    expect(markdown.out).toContain(`${data.counts.met} met`)
    for (const field of data.fields) {
      expect(text.out).toContain(field.title)
      expect(markdown.out).toContain(field.title)
      if (field.status !== 'met') {
        const level =
          field.status === 'open' && field.requirement === 'required' ? 'warning' : 'notice'
        expect(workflow.out).toContain(
          `::${level} title=${data.profile.title} ${field.clause}::${field.title}`,
        )
      }
    }
    expect(workflow.out).not.toContain('::error')
  })

  it.each([
    ['en', 'Data field'],
    ['de', 'Datenfeld'],
  ])(
    'reports the same profile in the %s offline HTML report and terminal summary',
    async (language, label) => {
      const dir = await scratch()
      const result = await cli([
        'scan',
        fixture('npm-basic'),
        '--offline',
        '--lang',
        language,
        '--output-dir',
        dir,
        ...profile,
      ])
      expect(result.code, result.err).toBe(0)
      const data = await report()
      expect(result.out).toContain(`${data.counts.met} met`)
      const html = await readFile(join(dir, 'report.html'), 'utf8')
      expect(html).toContain(`<th>${label}</th>`)
      expect(html).toContain(data.profile.url)
      for (const field of data.fields) expect(html).toContain(field.title)
    },
  )

  it('keeps names with markup, line breaks and percent signs within one field', async () => {
    const data = await report()
    const field = data.fields.find((item) => item.status === 'open')
    if (!field) throw new Error('Expected an open field')
    field.detail = 'example | <vendor>\n75%'
    const markdown = renderProfileMarkdown(data)
    expect(markdown).toContain('example \\| &lt;vendor&gt; 75%')
    expect(markdown).not.toContain('<vendor>')
    expect(renderProfileAnnotations(data).join('\n')).toContain('75%25')
  })
})
