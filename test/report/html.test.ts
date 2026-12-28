import { beforeAll, describe, expect, it } from 'vitest'
import { resolveNpm } from '../../src/core/resolve/npm.js'
import { NULL_CACHE } from '../../src/core/vulns/cache.js'
import { resolveFindings } from '../../src/core/vulns/findings.js'
import { queryOsv } from '../../src/core/vulns/osv.js'
import { escapeHtml } from '../../src/report/escape.js'
import { buildReport, type ReportInput } from '../../src/report/html.js'
import type { DependencyGraph, Finding } from '../../src/types/index.js'
import { fixture } from '../support/fixtures.js'
import { fakeOsv } from '../support/osv.js'

const BASE = {
  timestamp: '2026-08-28T00:00:00.000Z',
  offline: false,
  specVersion: '1.6',
  serialNumber: 'urn:uuid:00000000-0000-4000-8000-000000000000',
  toolName: 'cradle-cli',
  toolVersion: '0.0.0',
} satisfies Omit<ReportInput, 'graph' | 'findings'>

async function scanned(name: string): Promise<{ graph: DependencyGraph; findings: Finding[] }> {
  const graph = await resolveNpm({ projectDir: fixture(name), includeDev: false })
  const osv = await queryOsv(
    graph.components.map((c) => ({ name: c.name, version: c.version })),
    { fetch: fakeOsv().fetch, cache: NULL_CACHE },
  )
  return { graph, findings: resolveFindings(graph, osv.byPackage) }
}

describe('buildReport — self-contained', () => {
  it.each([
    [
      'de',
      '1 ohne verfügbare Behebung',
      '1 ohne Angabe',
      'hoch — wie von der Advisory-Datenbank bewertet',
      'Diese Spalte ist unvollständig',
    ],
    [
      'en',
      '1 without a fix',
      '1 undeclared',
      'high — as rated by the advisory database',
      'This column is incomplete',
    ],
  ] as const)(
    'distinguishes missing data, database ratings and offline signals (%s)',
    async (lang, noFix, missing, severity, unavailable) => {
      const { graph, findings } = await scanned('npm-vulnerable')
      const item = findings[0]
      if (!item) throw new Error('Expected at least one finding')
      item.severitySource = 'database'
      item.severity = 'high'
      item.exploit = { epss: 0.00001, epssPercentile: 0.11 }
      delete item.cvss
      delete item.fixedIn
      for (const [i, component] of graph.components.entries()) component.licenseUnknown = i === 0
      const incomplete = buildReport({
        ...BASE,
        lang,
        graph,
        findings: [item],
        priorityUnavailable: ['EPSS', 'CISA <KEV>'],
      })
      for (const message of [noFix, missing, severity, unavailable, 'EPSS / CISA &lt;KEV&gt;'])
        expect(incomplete).toContain(message)
      expect(incomplete).not.toContain('CISA <KEV>')
      expect(incomplete).toContain(
        lang === 'en' ? 'EPSS 0.001%, 11th percentile' : 'EPSS 0.001%, 11. Perzentil',
      )
    },
  )

  let html: string

  beforeAll(async () => {
    html = buildReport({ ...BASE, ...(await scanned('npm-vulnerable')) })
  })

  it('loads nothing from anywhere', () => {
    // The report is emailed and opened from a download folder. A single external
    // reference would break it offline and leak that it was opened.
    expect(html).not.toMatch(/<link\b/i)
    expect(html).not.toMatch(/<img\b/i)
    expect(html).not.toMatch(/<iframe\b/i)
    expect(html).not.toMatch(/<script[^>]+\bsrc=/i)
    expect(html).not.toMatch(/@import/i)
    expect(html).not.toMatch(/url\(\s*['"]?https?:/i)
  })

  it('is a complete document', () => {
    expect(html.startsWith('<!doctype html>')).toBe(true)
    expect(html).toContain('<meta charset="utf-8">')
    expect(html.trimEnd().endsWith('</html>')).toBe(true)
  })

  it('states what was scanned, when, and by what', () => {
    expect(html).toContain('acme-vulnerable')
    expect(html).toContain('2026-08-28 00:00:00 UTC')
    expect(html).toContain('Production only')
    expect(html).toContain('CycloneDX 1.6')
    expect(html).toContain('urn:uuid:00000000-0000-4000-8000-000000000000')
    expect(html).toContain('cradle-cli 0.0.0')
  })

  it('carries every finding as its own row', () => {
    const rows = html.match(/data-sort-severity=/g) ?? []
    expect(rows).toHaveLength(8)
  })

  it('never leaves severity to colour alone', () => {
    // Spelled out in text, and repeated as an ordinal glyph for greyscale print.
    expect(html).toContain('>critical</span>')
    expect(html).toContain('data-glyph="●●●"')
    expect(html).toContain('data-glyph="●○○"')
  })

  it('says where each severity came from', () => {
    expect(html).toContain('CVSS v3.1 base score')
    expect(html).toContain('not its exploitability here')
  })

  it('shows the route from the product to the affected package', () => {
    expect(html).toContain('acme-vulnerable<span class="sep">›</span>lodash')
  })

  it('embeds the data it renders, so the file is machine-readable too', () => {
    const block = html.match(
      /<script type="application\/json" id="cradle-data">\n([\s\S]*?)\n<\/script>/,
    )
    expect(block).not.toBeNull()
    const data = JSON.parse(block?.[1] ?? '') as {
      findings: unknown[]
      components: unknown[]
      offline: boolean
    }
    expect(data.findings).toHaveLength(8)
    expect(data.components).toHaveLength(2)
    expect(data.offline).toBe(false)
  })

  it('links visible sections and both directions of the dependency graph without scripts', async () => {
    const { graph } = await scanned('npm-basic')
    const report = buildReport({ ...BASE, graph, findings: [], offline: true, lang: 'de' })
    expect(report).toContain('<nav class="sections" aria-label="Berichtsabschnitte">')
    expect(report).toContain('href="#components">Komponenten</a>')
    expect(report).not.toContain('href="#history"')
    expect(report).toContain('href="#summary">acme-widget</a>')
    for (const [index, component] of graph.components.entries()) {
      expect(report).toContain(`id="component-${index}"`)
      if (['ms', 'debug'].includes(component.name)) {
        expect(report).toContain(
          `href="#component-${index}">${component.name}@${component.version}</a>`,
        )
      }
    }
    expect(report).toContain('<strong>Verwendet von</strong>')
    expect(report).toContain('<strong>Benötigt</strong>')
  })

  it('makes the finding details readable without executing JavaScript', () => {
    expect(html).toMatch(/<tr class="detail-row"[^>]*>/)
    expect(html).not.toMatch(/<tr class="detail-row"[^>]*\bhidden/)
  })

  it('disclaims what it is not', () => {
    expect(html).toContain('not legal advice')
    expect(html).toContain('not a conformity assessment')
    expect(html).toContain('does not certify compliance')
  })
})

describe('buildReport — offline', () => {
  it('says the lookup was skipped instead of showing an empty findings table', async () => {
    const { graph } = await scanned('npm-vulnerable')
    const html = buildReport({ ...BASE, graph, findings: [], offline: true })

    expect(html).toContain('Scanned offline')
    expect(html).toContain('says nothing about known vulnerabilities')
    expect(html).toContain('<code>--offline</code>')
    // An empty table would read as "we checked and found nothing".
    expect(html).not.toContain('data-table="findings"')
  })
})

describe('buildReport — no findings', () => {
  it('calls a clean result a snapshot, not a guarantee', async () => {
    const { graph } = await scanned('npm-basic')
    const html = buildReport({ ...BASE, graph, findings: [] })
    expect(html).toContain('No known vulnerabilities were reported')
    // The colophon now goes through the one escaper like everything else, and
    // uses typographic quotes. The sentence is the same one, so the assertion is
    // on the words rather than on the punctuation around them.
    expect(html).toContain('nothing was known then')
    expect(html).toContain('nothing exists')
  })
})

describe('buildReport — readiness checklist', () => {
  it('renders each check with what was found and what to do', async () => {
    const { graph, findings } = await scanned('npm-vulnerable')
    const html = buildReport({
      ...BASE,
      graph,
      findings,
      readiness: {
        counts: { met: 1, partial: 0, open: 1, 'not-assessable': 1 },
        checks: [
          {
            id: 'sbom',
            title: 'A machine-readable SBOM exists and is current',
            status: 'met',
            detail: 'The SBOM is at least as recent as the lockfile.',
            nextStep: 'Keep it that way by running cradle check in CI.',
            reference: 'Annex I, Part II(1)',
          },
          {
            id: 'disclosure',
            title: 'A coordinated vulnerability disclosure policy is published',
            status: 'open',
            detail: 'The project has no SECURITY.md.',
            nextStep: 'Add a SECURITY.md naming an address for vulnerability reports.',
          },
          {
            id: 'maintenance',
            title: 'Dependencies are still maintained',
            status: 'not-assessable',
            detail: 'The registry was not queried.',
            nextStep: 'Re-run without --offline.',
          },
        ],
      },
    })

    expect(html).toContain('CRA readiness')
    expect(html).toContain('The project has no SECURITY.md.')
    expect(html).toContain('Add a SECURITY.md naming an address')
    expect(html).toContain('Annex I, Part II(1)')
    // Not assessable is its own state: a checklist that reports green because it
    // did not look is worse than no checklist.
    expect(html).toContain('not assessable')
  })

  it('marks status with a glyph as well as a word, never colour alone', async () => {
    const { graph } = await scanned('npm-basic')
    const html = buildReport({
      ...BASE,
      graph,
      findings: [],
      readiness: {
        counts: { met: 1, partial: 0, open: 0, 'not-assessable': 0 },
        checks: [
          {
            id: 'sbom',
            title: 'x',
            status: 'met',
            detail: 'y',
            nextStep: 'z',
          },
        ],
      },
    })
    expect(html).toContain('data-glyph="✓"')
    expect(html).toContain('>met</span>')
  })

  it('leaves the section out when readiness was not evaluated', async () => {
    const { graph, findings } = await scanned('npm-basic')
    expect(buildReport({ ...BASE, graph, findings })).not.toContain('CRA readiness')
  })
})

describe('buildReport — suppressed findings', () => {
  it('shows them rather than hiding them', async () => {
    // A suppression is a decision someone signed their name to; the report has
    // to let a reviewer disagree with it.
    const { graph, findings } = await scanned('npm-vulnerable')
    const [first, ...rest] = findings
    if (first === undefined) throw new Error('fixture has no findings')

    const html = buildReport({
      ...BASE,
      graph,
      findings: rest,
      suppressed: [
        {
          ...first,
          suppressed: true,
          suppression: {
            status: 'not_affected',
            justification: 'vulnerable_code_not_in_execute_path',
            notes: 'Only our own CI wrapper parses argv here.',
            expires: '2026-09-15',
            expiresInDays: 18,
            expired: false,
          },
        },
      ],
    })

    expect(html).toContain('Suppressed')
    expect(html).toContain('vulnerable_code_not_in_execute_path')
    // The plain-language gloss, so a reader need not know the standard.
    expect(html).toContain('The vulnerable code is present but never executed.')
    expect(html).toContain('Only our own CI wrapper parses argv here.')
    expect(html).toContain('in 18 days')
    expect(html).toContain('ruled out by a VEX statement')
  })

  it('marks an open-ended suppression as such', async () => {
    const { graph, findings } = await scanned('npm-vulnerable')
    const [first] = findings
    if (first === undefined) throw new Error('fixture has no findings')

    const html = buildReport({
      ...BASE,
      graph,
      findings: [],
      suppressed: [
        {
          ...first,
          suppressed: true,
          suppression: {
            status: 'not_affected',
            justification: 'component_not_present',
            expired: false,
          },
        },
      ],
    })
    expect(html).toContain('no expiry')
  })

  it('leaves the section out entirely when nothing is suppressed', async () => {
    const { graph, findings } = await scanned('npm-vulnerable')
    expect(buildReport({ ...BASE, graph, findings })).not.toContain('<h2>Suppressed')
  })
})

describe('buildReport — resolution notes', () => {
  it('shows every shape the parser could not state exactly', async () => {
    const { graph, findings } = await scanned('npm-edge-cases')
    const html = buildReport({ ...BASE, graph, findings })

    expect(html).toContain('Resolution notes')
    // Each note reaches the page, message and hint both. Truncating to a count
    // would leave the reader knowing something was odd and not what. Compared
    // through escapeHtml, because that is the one path anything rendered has to
    // take - an apostrophe arriving unescaped would mean this text bypassed it.
    for (const note of graph.notes) {
      expect(html, note.kind).toContain(escapeHtml(note.subject))
      expect(html, note.kind).toContain(escapeHtml(note.message))
      expect(html, note.kind).toContain(escapeHtml(note.hint))
    }
  })

  it('omits the section entirely for an ordinary project', async () => {
    // Its presence has to mean something, so an empty heading is worse than none.
    const { graph, findings } = await scanned('npm-basic')
    expect(graph.notes).toEqual([])
    expect(buildReport({ ...BASE, graph, findings })).not.toContain('Resolution notes')
  })

  it('places the notes ahead of the component table', async () => {
    // Everything above is a count, and a count cannot say that one of the things
    // counted is not quite what it looks like.
    const { graph, findings } = await scanned('npm-edge-cases')
    const html = buildReport({ ...BASE, graph, findings })
    // The heading, not the summary card that is also labelled "Components".
    expect(html.indexOf('Resolution notes')).toBeLessThan(html.indexOf('<h2>Components'))
  })
})

describe('buildReport — hostile input', () => {
  const hostile = (findings: Finding[], graph: DependencyGraph): string =>
    buildReport({ ...BASE, graph, findings })

  function poisoned(overrides: Partial<Finding>): Finding {
    return {
      id: 'GHSA-x',
      aliases: [],
      summary: '',
      severity: 'high',
      severitySource: 'cvss',
      component: {
        bomRef: 'pkg:npm/x@1.0.0',
        name: 'x',
        version: '1.0.0',
        purl: 'pkg:npm/x@1.0.0',
        direct: true,
      },
      path: ['root', 'x'],
      dependents: [],
      references: [],
      osvUrl: 'https://osv.dev/vulnerability/GHSA-x',
      ...overrides,
    }
  }

  it('escapes an advisory summary that contains markup', async () => {
    // Summaries come from third-party databases and land in a file people open.
    const { graph } = await scanned('npm-basic')
    const html = hostile([poisoned({ summary: '<img src=x onerror="alert(1)">' })], graph)
    expect(html).not.toContain('<img src=x')
    expect(html).toContain('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;')
  })

  it('drops a reference URL that is not http or https', async () => {
    const { graph } = await scanned('npm-basic')
    const html = hostile(
      [
        poisoned({
          references: [
            { type: 'WEB', url: 'javascript:alert(1)' },
            { type: 'ADVISORY', url: 'https://example.test/ok' },
          ],
        }),
      ],
      graph,
    )
    // It must not become a link. It does still appear inside the embedded JSON,
    // which is deliberate: that block is a faithful record of what the advisory
    // said, and it is inert data. Rewriting it there would make the report
    // disagree with findings.json.
    expect(html).not.toMatch(/href="javascript:/i)
    expect(html).not.toMatch(/<a[^>]*javascript:/i)
    expect(html).toContain('href="https://example.test/ok"')

    const block = html.match(
      /<script type="application\/json" id="cradle-data">\n([\s\S]*?)\n<\/script>/,
    )
    const data = JSON.parse(block?.[1] ?? '') as { findings: { references: unknown[] }[] }
    expect(data.findings[0]?.references).toHaveLength(2)
  })

  it('cannot be broken out of the embedded JSON block', async () => {
    const { graph } = await scanned('npm-basic')
    const html = hostile([poisoned({ summary: '</script><script>alert(1)</script>' })], graph)
    // Exactly two script blocks: the data and the behaviour.
    expect(html.match(/<script/g) ?? []).toHaveLength(2)
    expect(html.match(/<\/script>/g) ?? []).toHaveLength(2)
  })
})
