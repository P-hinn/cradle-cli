import { describe, expect, it } from 'vitest'
import {
  failingFindings,
  normalizeSeverity,
  type OsvVulnerability,
  resolveFindings,
  resolveNpm,
} from '../../src/index.js'
import { fixture } from '../support/fixtures.js'

const critical = 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H'
const low = 'CVSS:3.1/AV:P/AC:H/PR:H/UI:R/S:U/C:L/I:N/A:N'
const none = 'CVSS:3.1/AV:P/AC:H/PR:H/UI:R/S:U/C:N/I:N/A:N'
const vector = (score: string) => ({ type: 'CVSS_V3', score })

describe('advisory severity', () => {
  it.each([
    ['critical', 'critical'],
    ['hIgH', 'high'],
    ['moderate', 'medium'],
    ['Medium', 'medium'],
    ['LOW', 'low'],
  ])('uses the %s database label when no vector is scorable', (raw, expected) => {
    expect(
      normalizeSeverity({
        id: 'V',
        database_specific: { severity: raw },
        severity: [vector(`${critical}/AV:P`)],
      }),
    ).toEqual({ severity: expected, source: 'database' })
  })
  it.each(['unrated', 9.5, null, ''])('does not invent a severity for %j', (raw) => {
    expect(normalizeSeverity({ id: 'V', database_specific: { severity: raw } })).toEqual({
      severity: 'unknown',
      source: 'none',
    })
  })
  it.each([
    [low, 'low'],
    [none, 'none'],
  ])(
    'reports a scored base vector even when the database label is higher (%s)',
    (score, expected) => {
      expect(
        normalizeSeverity({
          id: 'V',
          database_specific: { severity: 'CRITICAL' },
          severity: [vector(score)],
        }),
      ).toMatchObject({ severity: expected, source: 'cvss', cvss: { vector: score } })
    },
  )

  it('keeps CVSS vectors with the affected npm package when one advisory covers multiple packages', async () => {
    const graph = await resolveNpm({ projectDir: fixture('npm-vulnerable'), includeDev: false })
    const advisory: OsvVulnerability = {
      id: 'shared',
      affected: [
        { package: { name: 'minimist', ecosystem: 'npm' }, severity: [vector(none), vector(low)] },
        { package: { name: 'lodash', ecosystem: 'npm' }, severity: [vector(critical)] },
        { package: { name: 'minimist', ecosystem: 'PyPI' }, severity: [vector(critical)] },
      ],
    }
    const items = resolveFindings(
      graph,
      new Map([
        ['minimist@1.2.0', [advisory]],
        ['lodash@4.17.15', [advisory]],
      ]),
    )
    expect(items.map((f) => [f.component.name, f.severity, f.cvss?.vector])).toEqual([
      ['lodash', 'critical', critical],
      ['minimist', 'low', low],
    ])
    const failures = failingFindings(items, { severity: 'high', kev: false })
    expect(failures.map((f) => f.finding.component.name)).toEqual(['lodash'])
    // The existing one-argument API still describes the advisory as a whole.
    expect(normalizeSeverity(advisory).severity).toBe('critical')
  })

  it('uses the database fallback if only another package has a vector', async () => {
    const graph = await resolveNpm({ projectDir: fixture('npm-vulnerable'), includeDev: false })
    const advisory = {
      id: 'other',
      database_specific: { severity: 'low' },
      affected: [{ package: { name: 'lodash', ecosystem: 'npm' }, severity: [vector(critical)] }],
    }
    const items = resolveFindings(graph, new Map([['minimist@1.2.0', [advisory]]]))
    expect(items).toMatchObject([{ severity: 'low', severitySource: 'database' }])
    expect(items[0]).not.toHaveProperty('cvss')
  })
})
