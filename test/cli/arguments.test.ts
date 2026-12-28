import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { cli, scratch } from '../support/cli.js'
import { copyProject, fixture } from '../support/fixtures.js'

const commands = [
  'scan',
  'plan',
  'check',
  'history',
  'licenses',
  'diff',
  'suppress',
  'notify',
  'analyze-build',
  'verify-artifact',
  'compare-builds',
  'sbom-quality',
]

describe('CLI contract', () => {
  it.each(commands)(
    'offers short and long help for %s before accessing a project',
    async (name) => {
      const help = await cli([name, '--help'])
      expect(help).toMatchObject({ code: 0, err: '', calls: [] })
      expect(help.out).toContain(`cradle ${name}`)
      expect(help.out).toContain('Usage:')
      expect(await cli([name, '-h'])).toEqual(help)
      const unknown = await cli([name, '--unknown-option'])
      expect(unknown).toMatchObject({ code: 2, out: '', calls: [] })
      expect(unknown.err).toContain('--unknown-option')
    },
  )

  it('distinguishes a missing advisory from a help request', async () => {
    const usage = await cli(['suppress'])
    expect(usage).toMatchObject({ code: 2, calls: [] })
    expect(usage.out).toBe((await cli(['suppress', '--help'])).out)
  })
  it.each([
    ['diff'],
    ['diff', 'a', 'b', 'c'],
    ['plan', 'a', 'b'],
    ['plan', 'a', '--workspace', 'all'],
    ['history', 'a', 'b'],
    ['compare-builds', 'a'],
    ['sbom-quality', 'a', 'b'],
  ])('stops %j with invalid argument counts or workspace selection', async (name, ...args) => {
    const result = await cli([name, ...args])
    expect(result).toMatchObject({ code: 2, calls: [], out: '' })
    expect(result.err).toContain(`cradle ${name}`)
  })
})

describe('empty environment variables used as paths', () => {
  it('preserves existing root reports when --output-dir expands to an empty string', async () => {
    const project = await scratch()
    await copyProject(fixture('npm-basic'), project)
    const report = join(project, 'report.html')
    await writeFile(report, 'previous')
    const before = (await readdir(project)).sort()
    const result = await cli(['scan', project, '--output-dir', ''])
    expect(result.code).toBe(2)
    expect(result.calls).toEqual([])
    expect(result.err).toContain('--output-dir')
    expect(await readFile(report, 'utf8')).toBe('previous')
    expect((await readdir(project)).sort()).toEqual(before)
    // An explicit dot still selects the project directory.
    const deliberate = await cli(['scan', project, '--offline', '--output-dir', '.'])
    expect(deliberate.code).toBe(0)
    expect(await readFile(report, 'utf8')).toContain('<!doctype html>')
  })
  it.each([
    ['scan', ''],
    ['check', ''],
    ['plan', ''],
    ['history', ''],
    ['notify', 'GHSA-id', '', '--stage', 'final'],
    ['suppress', 'GHSA-id', '', '--justification', 'component_not_present'],
  ])(
    'rejects an empty project path in %s even with a separate output directory',
    async (name, ...args) => {
      const dest = await scratch()
      const result = await cli([name, ...args, '--output-dir', dest])
      expect(result).toMatchObject({ code: 2, calls: [], out: '' })
      expect(result.err).toContain('Empty argument')
      expect(await readdir(dest)).toEqual([])
    },
  )
  it.each([
    ['analyze-build', '--map'],
    ['analyze-build', '--map-dir'],
    ['analyze-build', '--metadata'],
    ['verify-artifact', '--artifact'],
    ['verify-artifact', '--sbom'],
    ['verify-artifact', '--analysis'],
    ['licenses', '--policy'],
    ['check', '--comment-file'],
    ['check', '--from-sbom'],
    ['scan', '--compare'],
    ['scan', '--build-analysis'],
    ['plan', '--workspace'],
    ['history', '--output-dir'],
    ['notify', '--output'],
  ])('rejects an empty %s %s value before project access', async (command, flag) => {
    const result = await cli([command, 'absent', `${flag}=`])
    expect(result).toMatchObject({ code: 2, calls: [], out: '' })
    expect(result.err).toContain(flag)
    expect(result.err).toMatch(/empty/i)
  })
})
