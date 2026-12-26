import { describe, expect, it } from 'vitest'
import { evaluateLicenses, parseLicensePolicy, readSbom } from '../../src/index.js'

function graph(...expressions: string[]) {
  return readSbom(
    JSON.stringify({
      bomFormat: 'CycloneDX',
      metadata: { component: { name: 'example' } },
      components: [
        {
          purl: 'pkg:npm/demo@1.2.3',
          name: 'demo',
          version: '1.2.3',
          licenses: expressions.map((expression) => ({ expression })),
        },
      ],
    }),
    { projectDir: '.', path: 'input' },
  )
}

describe('license policies', () => {
  const policy = parseLicensePolicy(
    JSON.stringify({
      allow: ['MIT', 'ISC'],
      deny: ['GPL-2.0-only', 'UNLICENSED'],
      unknown: 'warn',
    }),
  )
  it.each([
    ['MIT', 'allowed', 'declared'],
    ['ISC OR GPL-2.0-only', 'allowed', 'declared'],
    ['(MIT AND GPL-2.0-only) OR ISC', 'allowed', 'declared'],
    ['MIT AND (GPL-2.0-only OR Apache-2.0)', 'blocked', 'denied'],
    ['Apache-2.0', 'blocked', 'not-listed'],
    ['GPL-2.0-only WITH Classpath-exception-2.0', 'blocked', 'denied'],
    ['UNLICENSED', 'blocked', 'denied'],
    ['LicenseRef-Proprietary', 'review', 'unknown'],
    ['SEE LICENSE IN LICENSE.md', 'review', 'unknown'],
    ['GPL-2.0-only OR LicenseRef-Custom', 'review', 'unknown'],
  ])('evaluates %s', (expr, decision, reason) => {
    const entry = evaluateLicenses(graph(expr), policy).entries[0]
    expect(entry?.decision).toBe(decision)
    expect(entry?.reasons).toContain(reason)
  })
  it('requires all separate licenses and distinguishes an exception from its base', () => {
    expect(evaluateLicenses(graph('MIT', 'GPL-2.0-only'), policy).counts.blocked).toBe(1)
    const expression = 'GPL-2.0-only WITH Classpath-exception-2.0'
    expect(
      evaluateLicenses(graph(expression), { allow: ['GPL-2.0-only'], unknown: 'fail' }).counts
        .blocked,
    ).toBe(1)
    expect(
      evaluateLicenses(graph(expression), { allow: [expression], unknown: 'fail' }).counts.allowed,
    ).toBe(1)
  })
  it('makes missing evidence visible even for skipped components', () => {
    const input = graph()
    input.notes.push({ subject: 'other', kind: 'non-npm-component', message: '', hint: '' })
    expect(evaluateLicenses(input).counts.review).toBe(2)
    expect(evaluateLicenses(input, parseLicensePolicy('{"allow":["MIT"]}')).counts.blocked).toBe(2)
  })
  it.each([
    '{',
    'null',
    '{}',
    '[]',
    '{"allow":[]}',
    '{"deny":["MIT OR ISC"]}',
    '{"allow":["MIT"],"deny":["MIT"]}',
    '{"denny":["ISC"]}',
    '{"unknown":"silent"}',
    '{"allow":[42]}',
    '{"deny":["MIS"]}',
  ])('refuses invalid policy %s', (raw) => {
    expect(() => parseLicensePolicy(raw, 'ci.json')).toThrow('ci.json')
  })
})
