import { describe, expect, it } from 'vitest'
import { lowestFix } from '../../src/core/vulns/findings.js'
import type { OsvAffected, OsvRange, OsvVulnerability } from '../../src/core/vulns/osv-types.js'
import { failingFindings, normalizeSeverity, resolveFindings, resolveNpm } from '../../src/index.js'
import { fixture } from '../support/fixtures.js'

const pkg = { name: 'minimist', ecosystem: 'npm' }
const interval = (introduced: string, fixed: string, type = 'SEMVER'): OsvRange => ({
  type,
  events: [{ introduced }, { fixed }],
})
const ranges = (...ranges: OsvRange[]): OsvAffected => ({ package: pkg, ranges })
const listed = (...versions: string[]): OsvAffected => ({ package: pkg, versions })
const record = (...affected: OsvAffected[]): OsvVulnerability => ({
  id: 'local-range-control',
  affected,
})
const candidate = (affected: OsvAffected[], version = '1.2.0') =>
  lowestFix(record(...affected), { name: pkg.name, version })
const first = ranges(interval('0', '1.2.5'))

describe('fix event consistency with npm version lists and ranges', () => {
  it('does not present a fixed boundary that is listed as affected', () => {
    expect(candidate([first, listed('1.2.5')])).toBeUndefined()
    expect(candidate([{ ...first, versions: ['1.2.0', '1.2.5'] }])).toBeUndefined()
  })
  it('continues past overlapping release ranges in either order', () => {
    const later = ranges(interval('1.2.3', '1.2.7', 'ECOSYSTEM'))
    expect(candidate([first, later])).toBe('1.2.7')
    expect(candidate([later, first])).toBe('1.2.7')
    expect(candidate([first, later, listed('1.2.7')])).toBeUndefined()
  })
  it('includes the last affected version and respects exclusive limits', () => {
    const through = (last_affected: string) =>
      ranges({ type: 'SEMVER', events: [{ introduced: '1.2.4' }, { last_affected }] })
    expect(candidate([first, through('1.2.5')])).toBeUndefined()
    expect(candidate([first, through('1.2.4')])).toBe('1.2.5')
    const limited = (...values: string[]) =>
      ranges({
        type: 'SEMVER',
        events: [{ introduced: '1.2.4' }, ...values.map((limit) => ({ limit }))],
      })
    expect(candidate([first, limited('1.2.5')])).toBe('1.2.5')
    expect(candidate([first, limited('1.2.5', '2.0.0')])).toBeUndefined()
    expect(candidate([first, limited('1.2.5', '*')])).toBeUndefined()
    expect(candidate([first, limited()])).toBeUndefined()
  })
  it('uses semantic order for prereleases, unsorted events and a reintroduced release', () => {
    const row = ranges({
      type: 'SEMVER',
      events: [
        { fixed: '1.2.1-rc.11' },
        { introduced: '1.2.1-rc.10' },
        { fixed: '1.2.1-rc.2' },
        { introduced: '0' },
      ],
    })
    expect(candidate([row])).toBe('1.2.1-rc.2')
    expect(candidate([row], '1.2.1-rc.10')).toBe('1.2.1-rc.11')
    expect(candidate([row], '1.2.1-rc.11')).toBeUndefined()
    expect(candidate([row, ranges(interval('1.2.1-rc.2', '1.2.1-rc.10'))])).toBe('1.2.1-rc.11')
  })
  it('does not infer an upgrade from a record that contradicts the installed version', () => {
    expect(candidate([ranges(interval('2.0.0', '2.1.0'))])).toBeUndefined()
    expect(candidate([first], 'git-ref-1.0.0')).toBeUndefined()
    expect(candidate([first], 'unknown')).toBeUndefined()
  })
  it('does not transfer unrelated package, ecosystem or Git boundaries', () => {
    const other = interval('0', '1.2.1')
    expect(
      candidate([
        first,
        { ...ranges(other), package: { ...pkg, name: 'other' } },
        { ...ranges(other), package: { ...pkg, ecosystem: 'Go' } },
        ranges({ ...other, type: 'GIT' }),
        ranges({ ...other, type: 'unknown' }),
      ]),
    ).toBe('1.2.5')
  })
  it.each(
    [
      [{ introduced: 'bad' }, { fixed: '1.2.5' }],
      [{ introduced: '0', fixed: '1.2.5' }],
      [{ introduced: '0' }, { fixed: '1.2.5' }, { last_affected: '1.2.6' }],
      [{ introduced: '0' }, { fixed: '1.2.5' }, { limit: 'bad' }],
      [{ introduced: '0' }, { fixed: '1.2.5' }, { introduced: '1.2.5' }],
    ].map((events) => ({ events })),
  )('withholds inconsistent or ambiguous boundaries %j', ({ events }) => {
    expect(candidate([ranges({ type: 'SEMVER', events })])).toBeUndefined()
  })
  it('distinguishes SEMVER syntax from npm-specific release spelling', () => {
    expect(candidate([ranges(interval('0', 'v1.2.5'))])).toBeUndefined()
    expect(candidate([ranges(interval('v1.0.0', '1.2.5'))])).toBeUndefined()
    expect(candidate([ranges(interval('v1.0.0', '1.2.5', 'ECOSYSTEM'))])).toBe('1.2.5')
  })
  it('allows a fix at an exclusive limit and treats a wildcard limit as open', () => {
    const range = (limit: string) =>
      ranges({ type: 'SEMVER', events: [{ introduced: '0' }, { fixed: '1.2.5' }, { limit }] })
    expect(candidate([range('1.2.5')])).toBe('1.2.5')
    expect(candidate([range('1.2.*')])).toBe('1.2.5')
    expect(candidate([range('1.2.4')])).toBeUndefined()
  })
  it('retains a lone higher fix hint from a partial response for plan verification', () => {
    expect(candidate([ranges({ type: 'SEMVER', events: [{ fixed: '1.2.5' }] })])).toBe('1.2.5')
    expect(
      candidate([ranges({ type: 'SEMVER', events: [{ fixed: '1.2.5' }] })], '1.2.5'),
    ).toBeUndefined()
  })
})

const low = { type: 'CVSS_V3', score: 'CVSS:3.1/AV:P/AC:H/PR:H/UI:R/S:U/C:L/I:N/A:N' }
const high = { type: 'CVSS_V3', score: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H' }
async function findings(...rows: OsvAffected[]) {
  const graph = await resolveNpm({ projectDir: fixture('npm-vulnerable'), includeDev: false })
  return resolveFindings(graph, new Map([['minimist@1.2.0', [record(...rows)]]]))
}

describe('per-release severity in a multi-branch npm advisory', () => {
  it.each([
    listed('1.0.0'),
    ranges(interval('0', '1.2.0')),
    ranges(interval('2.0.0', '2.1.0')),
    ranges({ type: 'SEMVER', events: [{ introduced: '0' }, { limit: '1.2.0' }] }),
    ranges({ type: 'SEMVER', events: [{ introduced: '0' }, { last_affected: '1.1.9' }] }),
  ])(
    'does not apply the score for a different version to an exact affected row (%j)',
    async (row) => {
      const others = { ...row, severity: [high] }
      const current = { ...first, severity: [low] }
      expect(normalizeSeverity(record(current, others)).severity).toBe('critical')
      const results = await findings(others, current)
      expect(results).toMatchObject([{ severity: 'low', fixedIn: '1.2.5' }])
      expect(failingFindings(results, { severity: 'high', kev: false })).toEqual([])
    },
  )
  it.each([
    listed('1.2.0'),
    { ...ranges(interval('2.0.0', '2.1.0')), versions: ['1.2.0'] },
    ranges({ type: 'SEMVER', events: [{ introduced: '0' }, { last_affected: '1.2.0' }] }),
    ranges(interval('0', '1.2.0', 'GIT')),
    ranges(interval('not-a-version', '2.0.0')),
    { package: pkg },
  ])('retains the highest relevant or uncertain package score (%j)', async (row) => {
    const result = await findings({ ...row, severity: [high] }, { ...first, severity: [low] })
    expect(result).toMatchObject([{ severity: 'critical' }])
  })
  it('keeps the reported finding when no detailed range covers the installed version', async () => {
    const result = await findings({ ...ranges(interval('2.0.0', '2.1.0')), severity: [high] })
    expect(result).toMatchObject([{ severity: 'critical' }])
    expect(result[0]).not.toHaveProperty('fixedIn')
  })
})
