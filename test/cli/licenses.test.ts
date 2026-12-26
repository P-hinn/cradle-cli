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
