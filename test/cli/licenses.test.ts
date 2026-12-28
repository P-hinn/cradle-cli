import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { cli, scratch } from '../support/cli.js'
import { fixture } from '../support/fixtures.js'
import { validateSarif } from '../support/schema.js'

async function setup() {
  const dir = await scratch()
  const policy = join(dir, 'policy.json')
  await writeFile(policy, '{"deny":["MIT"]}')
  return { dir, policy }
}

describe('license gates', () => {
  it('inventories only the selected workspace without a network or writes', async () => {
    const result = await cli([
      'licenses',
      fixture('npm-workspaces'),
      '--include-dev',
      '--workspace',
      '@acme/ui',
      '--format',
      'json',
    ])
    expect(result.code).toBe(0)
    expect(result.calls).toEqual([])
    expect(JSON.parse(result.out).project.name).toBe('@acme/ui')
    expect(JSON.parse(result.out).entries).toHaveLength(3)
  })
  it('uses the same decisions in the scan, report, and standalone gate from an SPDX file', async () => {
    const { dir, policy } = await setup()
    const scan = await cli([
      'scan',
      fixture('npm-basic'),
      '--lang',
      'de',
      '--offline',
      '--output-dir',
      dir,
      '--license-policy',
      policy,
      '--sbom-format',
      'both',
    ])
    expect(scan.code).toBe(0)
    const report = JSON.parse(await readFile(join(dir, 'licenses.json'), 'utf8'))
    expect(report.counts.blocked).toBe(3)
    expect(await readFile(join(dir, 'report.html'), 'utf8')).toContain('Lizenzrichtlinie')
    const gate = await cli([
      'licenses',
      '--policy',
      policy,
      '--from-sbom',
      join(dir, 'sbom.spdx.json'),
      '--format',
      'json',
    ])
    expect(gate.code).toBe(1)
    expect(gate.calls).toEqual([])
    expect(JSON.parse(gate.out).counts).toEqual(report.counts)
  })
  it('fails a policy even with no vulnerability gate or with a baseline', async () => {
    const { dir, policy } = await setup()
    const check = [
      'check',
      fixture('npm-basic'),
      '--license-policy',
      policy,
      '--output-dir',
      dir,
      '--format',
      'json',
    ]
    for (const extra of [['--offline'], ['--fail-on', 'never']]) {
      const result = await cli([...check, ...extra])
      expect(result.code).toBe(1)
      expect(JSON.parse(result.out)).toMatchObject({
        status: 'failed',
        failures: [],
        licenses: { counts: { blocked: 3 } },
      })
    }
    expect((await cli([...check, '--baseline'])).code).toBe(2)
    expect((await cli(['licenses', '--policy', join(dir, 'missing')])).code).toBe(2)
  })
  it('creates GitHub annotations and a matching PR comment in a single run', async () => {
    const { dir, policy } = await setup()
    const comment = join(dir, 'comment.md')
    const args = ['check', fixture('npm-basic'), '--license-policy', policy, '--lang', 'de']
    const result = await cli([...args, '--format', 'github', '--comment-file', comment])
    expect(result.code).toBe(1)
    expect(result.out.match(/::error title=License policy/g)).toHaveLength(3)
    const markdown = await readFile(comment, 'utf8')
    expect(markdown).toContain('Lizenzrichtlinie verletzt')
    expect(markdown).not.toContain('✅')
    expect(markdown).toBe((await cli([...args, '--format', 'markdown'])).out)
    const sarif = await cli([...args, '--format', 'sarif'])
    expect(sarif.code).toBe(1)
    expect(validateSarif(JSON.parse(sarif.out)).valid).toBe(true)
    expect(sarif.out).toContain('License policy')
  })
})

describe('license reviews in CI', () => {
  it.each([
    ['en', 'text', 'Denied'],
    ['de', 'markdown', 'Ausgeschlossen'],
  ])('filters %s %s output without losing totals', async (lang, format, reason) => {
    const { policy } = await setup()
    const args = ['licenses', fixture('npm-edge-cases'), '--policy', policy, '--lang', lang]
    const full = await cli([...args, '--format', format])
    const filtered = await cli([...args, '--format', format, '--issues-only'])
    expect(full.code).toBe(1)
    expect(filtered.code).toBe(full.code)
    expect(filtered.calls).toEqual([])
    expect(full.out).toContain('bundled-inner')
    expect(filtered.out).not.toContain('bundled-inner')
    expect(filtered.out).toContain('missing-from-lockfile')
    expect(filtered.out).toContain(reason)
    expect(filtered.out).toContain('debug')
    expect(filtered.out.split('\n').slice(0, 3)).toEqual(full.out.split('\n').slice(0, 3))
    const json = await cli([...args, '--format', 'json', '--issues-only'])
    expect(JSON.parse(json.out).counts.allowed).toBeGreaterThan(0)
    expect(json.out).toContain('bundled-inner')
  })

  it.each(['en', 'de'])(
    'preserves the full decision when truncating a long %s comment',
    async (lang) => {
      const { dir, policy } = await setup()
      const names = Array.from({ length: 20 }, (_, i) => `package-${String(i).padStart(2, '0')}`)
      const root = {
        name: 'app',
        version: '1.0.0',
        dependencies: Object.fromEntries([...names, 'absent'].map((name) => [name, '1.2.3'])),
      }
      await writeFile(join(dir, 'package.json'), JSON.stringify(root))
      await writeFile(
        join(dir, 'package-lock.json'),
        JSON.stringify({
          lockfileVersion: 3,
          packages: {
            '': root,
            ...Object.fromEntries(
              names.map((name) => [`node_modules/${name}`, { version: '1.2.3', license: 'MIT' }]),
            ),
          },
        }),
      )
      const args = ['check', dir, '--offline', '--license-policy', policy, '--lang', lang]
      const message = await cli([...args, '--format', 'markdown'])
      expect(message.calls).toEqual([])
      expect(message.code).toBe(1)
      expect(message.out.match(/package-\d\d/g)).toHaveLength(14)
      expect(message.out).toContain('absent')
      expect(message.out).toContain(lang === 'de' ? 'Blockiert 21' : 'Blocked 21')
      expect(message.out).toContain(lang === 'de' ? 'ersten 15' : 'first 15')
      expect(message.out).toContain(
        lang === 'de' ? 'Hinweise zur Paketauflösung' : 'resolution notes',
      )
      const result = await cli([...args, '--format', 'json'])
      expect(JSON.parse(result.out).licenses.entries).toHaveLength(21)
      expect(result.code).toBe(message.code)
    },
  )

  it.each([{ args: ['--offline'] }, { args: [] }, { args: ['--fail-on', 'never'] }])(
    'prints a failing license decision even for $args',
    async ({ args: extra }) => {
      const { policy } = await setup()
      const result = await cli([
        'check',
        fixture('npm-vulnerable'),
        '--license-policy',
        policy,
        ...extra,
      ])
      expect(result.code).toBe(1)
      expect(result.out).toContain('Failing: license policy violations.')
      expect(result.out).not.toContain('Passing:')
      if (extra.length === 0) expect(result.out).toContain('Failing: 4 new findings')
    },
  )
})
