import { existsSync } from 'node:fs'
import { link, mkdir, readdir, readFile, rename, stat, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { cli, scratch } from '../support/cli.js'
import { copyProject, fixture } from '../support/fixtures.js'

async function monorepo() {
  const dir = await scratch()
  await copyProject(fixture('npm-vulnerable-workspaces'), dir)
  return dir
}

describe('preserving user inputs and previous reports', () => {
  it.each(['scan', 'check', 'history', 'plan', 'notify', 'suppress'])(
    'rejects a linked default directory before %s uses it',
    async (command) => {
      const dir = await scratch()
      const outside = await scratch()
      await copyProject(fixture('npm-vulnerable'), dir)
      const scan = await cli(['scan', dir, '--history', '--output-dir', outside])
      expect(scan.code, scan.err).toBe(0)
      await symlink(outside, join(dir, '.cradle'), 'junction')
      const args =
        command === 'suppress'
          ? [
              command,
              'CVE-2020-8203',
              dir,
              '--justification',
              'vulnerable_code_not_present',
              '--author',
              'auditor@example.test',
            ]
          : command === 'notify'
            ? [command, 'CVE-2020-8203', dir, '--stage', 'early-warning']
            : [command, dir]
      const result = await cli(args)
      expect(result.code, result.err).toBe(2)
      expect(result.err).toMatch(/symbolic link/i)
      expect(result.calls).toEqual([])
      expect(existsSync(join(outside, 'vex.json'))).toBe(false)
      const explicit = await cli([
        ...args,
        '--output-dir',
        outside,
        ...(command === 'check' ? ['--fail-on', 'never'] : []),
      ])
      expect(explicit.code, explicit.err).toBe(0)
    },
  )

  it.each([
    'npm-shrinkwrap.json',
    'yarn.lock',
    '.cradle/config.json',
    '.cradle/vex.json',
    '.cradle/baseline.json',
  ])('does not turn a comment into a future input at %s', async (destination) => {
    const dir = await scratch()
    await copyProject(fixture('npm-basic'), dir)
    await mkdir(join(dir, '.cradle'))
    const path = join(dir, destination)
    const result = await cli(['check', dir, '--comment-file', path, '--fail-on', 'never'])
    expect(result.code, result.err).toBe(2)
    expect(result.err).toContain('overwrite')
    expect(result.calls).toEqual([])
    expect(existsSync(path)).toBe(false)
    expect((await cli(['scan', dir, '--offline'])).code).toBe(0)
  })

  it('does not let a notification create a VEX input with Markdown content', async () => {
    const dir = await scratch()
    await copyProject(fixture('npm-vulnerable'), dir)
    expect((await cli(['scan', dir])).code).toBe(0)
    const result = await cli([
      'notify',
      'CVE-2020-8203',
      dir,
      '--stage',
      'early-warning',
      '--output',
      '.cradle/vex.json',
    ])
    expect(result.code, result.err).toBe(2)
    expect(result.err).toContain('VEX')
    expect(existsSync(join(dir, '.cradle/vex.json'))).toBe(false)
  })

  it('preflights an invalid final report before lookup, SBOM or history writes', async () => {
    const dir = await scratch()
    await mkdir(join(dir, 'report.html'))
    const previous = join(dir, 'sbom.cdx.json')
    await writeFile(previous, 'archived')
    const result = await cli([
      'scan',
      fixture('npm-vulnerable'),
      '--history',
      '--sbom-format',
      'both',
      '--output-dir',
      dir,
    ])
    expect(result.code, result.err).toBe(2)
    expect(result.err).toContain('report.html')
    expect(await readFile(previous, 'utf8')).toBe('archived')
    expect((await readdir(dir)).sort()).toEqual(['report.html', 'sbom.cdx.json'])
    expect(result.calls).toEqual([])
  })

  it('checks regular files for every member before replacing the first report', async () => {
    const dir = await monorepo()
    const output = join(dir, 'packages/web/.cradle')
    await mkdir(join(output, 'findings.json'), { recursive: true })
    const result = await cli(['scan', dir, '--workspace', 'all', '--history', '--offline'])
    expect(result.code, result.err).toBe(2)
    expect(result.err).toContain('findings.json')
    expect(existsSync(join(dir, 'packages/api/.cradle/report.html'))).toBe(false)
    expect(await readdir(output)).toEqual(['findings.json'])
  })

  it.skipIf(process.platform === 'win32')(
    'does not partially refresh reports when the last output is a broken symlink',
    async () => {
      const dir = await scratch()
      const linkPath = join(dir, 'report.html')
      await symlink('gone.html', linkPath)
      const result = await cli(['scan', fixture('npm-basic'), '--offline', '--output-dir', dir])
      expect(result.code, result.err).toBe(2)
      expect(result.err).toContain('report.html')
      expect(await readdir(dir)).toEqual(['report.html'])
    },
  )

  it('checks only files this invocation will actually write', async () => {
    const dir = await scratch()
    for (const name of ['plan.json', 'licenses.json', 'sbom.spdx.json', 'vex.csaf.json'])
      await mkdir(join(dir, name))
    const result = await cli([
      'scan',
      fixture('npm-basic'),
      '--offline',
      '--vex-format',
      'both',
      '--output-dir',
      dir,
    ])
    expect(result.code, result.err).toBe(0)
    expect(result.out).toContain('vex.csaf.json is from a previous run')
    expect(existsSync(join(dir, 'sbom.cdx.json'))).toBe(true)
    expect((await stat(join(dir, 'vex.csaf.json'))).isDirectory()).toBe(true)
  })

  it.each(['package.json', 'package-lock.json', 'packages/api/package.json'])(
    'preserves %s when a comment file targets the input project',
    async (file) => {
      const dir = await monorepo()
      const path = join(dir, file)
      const original = await readFile(path, 'utf8')
      const result = await cli(['check', dir, '--workspace', '@acme/api', '--comment-file', path])
      expect(result.code, result.err).toBe(2)
      expect(result.err).toContain('overwrite')
      expect(await readFile(path, 'utf8')).toBe(original)
      if (!file.includes('/')) expect(result.calls).toEqual([])
    },
  )

  it('preflights all workspace outputs before writing the first report', async () => {
    const dir = await monorepo()
    const web = join(dir, 'packages/web/.cradle')
    await mkdir(web)
    const policy = join(web, 'licenses.json')
    const original = JSON.stringify({ deny: ['MIT'] })
    await writeFile(policy, original)
    const result = await cli([
      'scan',
      dir,
      '--offline',
      '--workspace',
      'all',
      '--license-policy',
      policy,
    ])
    expect(result.code, result.err).toBe(2)
    expect(result.err).toContain('license policy')
    expect(await readFile(policy, 'utf8')).toBe(original)
    expect(existsSync(join(dir, 'packages/api/.cradle/report.html'))).toBe(false)
  })

  it('keeps build evidence supplied from a workspace output folder', async () => {
    const dir = await monorepo()
    await mkdir(join(dir, 'dist'))
    await writeFile(join(dir, 'dist/app.js'), 'console.log(1)')
    const workspace = ['--workspace', '@acme/api']
    const build = await cli([
      'analyze-build',
      dir,
      ...workspace,
      '--production',
      '--format',
      'json',
    ])
    expect(build.code, build.err).toBe(0)
    const folder = join(dir, 'packages/api/.cradle')
    await mkdir(folder)
    const source = join(folder, 'findings.json')
    await writeFile(source, build.out)
    const args = ['scan', dir, ...workspace, '--offline', '--build-analysis', source]
    const result = await cli(args)
    expect(result.code, result.err).toBe(2)
    expect(result.err).toContain('build analysis')
    expect(await readFile(source, 'utf8')).toBe(build.out)
    const alternate = await cli([...args, '--output-dir', 'other'])
    expect(alternate.code, alternate.err).toBe(0)
    expect(await readFile(join(dir, 'other/sbom.cdx.json'), 'utf8')).toContain(
      'cradle:build:inventory',
    )
  })

  it.each(['--baseline', '--comment-file'])(
    'protects a supplier SBOM during check %s',
    async (flag) => {
      const dir = await scratch()
      const source = join(dir, 'baseline.json')
      const original = JSON.stringify({
        bomFormat: 'CycloneDX',
        metadata: { component: { name: 'example' } },
        components: [],
      })
      await writeFile(source, original)
      const args = flag === '--baseline' ? [flag] : [flag, source, '--no-baseline']
      const result = await cli(['check', dir, '--from-sbom', source, '--output-dir', dir, ...args])
      expect(result.code, result.err).toBe(2)
      expect(result.err).toContain('overwrite')
      expect(result.calls).toEqual([])
      expect(await readFile(source, 'utf8')).toBe(original)
    },
  )

  it('rejects a policy aliased by an output file before contacting advisory services', async () => {
    const dir = await scratch()
    const policy = join(dir, 'policy.json')
    const original = JSON.stringify({ deny: ['MIT'] })
    await writeFile(policy, original)
    await link(policy, join(dir, 'report.html'))
    const result = await cli([
      'scan',
      fixture('npm-vulnerable'),
      '--license-policy',
      policy,
      '--output-dir',
      dir,
    ])
    expect(result.code).toBe(2)
    expect(result.err).toContain('overwrite')
    expect(result.calls).toEqual([])
    expect(await readFile(policy, 'utf8')).toBe(original)
  })

  it('replaces reports independently of old hard links and preserves private permissions', async () => {
    const dir = await scratch()
    const file = join(dir, 'report.html')
    const archived = join(dir, 'archive.html')
    await writeFile(file, 'archived', { mode: 0o600 })
    await link(file, archived)
    const result = await cli(['scan', fixture('npm-basic'), '--offline', '--output-dir', dir])
    expect(result.code, result.err).toBe(0)
    expect(await readFile(archived, 'utf8')).toBe('archived')
    expect(await readFile(file, 'utf8')).toContain('<html')
    if (process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o600)
    expect((await readdir(dir)).filter((name) => name.endsWith('.tmp'))).toEqual([])
  })

  it('refuses to infer report destinations through a workspace directory link', async () => {
    const dir = await monorepo()
    const outside = await scratch()
    const member = join(dir, 'packages/api')
    const moved = join(outside, 'api')
    await rename(member, moved)
    await symlink(moved, member, 'junction')
    const result = await cli(['scan', dir, '--offline', '--workspace', 'all'])
    expect(result.code).toBe(2)
    expect(result.err).toMatch(/symbolic link|outside/i)
    expect(existsSync(join(moved, '.cradle'))).toBe(false)
    expect(existsSync(join(dir, 'packages/web/.cradle'))).toBe(false)
  })
})
