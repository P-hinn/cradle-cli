import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cli, scratch } from '../support/cli.js'
import { copyProject } from '../support/fixtures.js'

// Never inspect the developer's Git identity or depend on Git being installed.
const gitConfig = vi.hoisted(() => vi.fn<() => string>())
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  execFileSync: gitConfig,
}))

async function project() {
  const dir = await scratch()
  await copyProject('test/fixtures/npm-vulnerable', dir)
  const scan = await cli(['scan', dir])
  expect(scan.code, scan.err).toBe(0)
  return {
    args: [
      'suppress',
      'GHSA-p6mc-m468-83gw',
      dir,
      '--justification',
      'vulnerable_code_not_present',
    ],
    vex: join(dir, '.cradle', 'vex.json'),
  }
}

describe('suppress author selection', () => {
  beforeEach(() => {
    gitConfig.mockReset()
  })

  it('uses the trimmed Git email when no author is supplied', async () => {
    const { args, vex } = await project()
    gitConfig.mockReturnValue('  auditor@example.test\n')
    const result = await cli(args)
    expect(result.code, result.err).toBe(0)
    expect(gitConfig).toHaveBeenCalledWith(
      'git',
      ['config', '--get', 'user.email'],
      expect.objectContaining({ encoding: 'utf8' }),
    )
    expect(JSON.parse(await readFile(vex, 'utf8')).author).toBe('auditor@example.test')
  })

  it('avoids Git entirely when --author is explicit', async () => {
    const { args, vex } = await project()
    const result = await cli([...args, '--author', 'reviewer@example.test'])
    expect(result.code, result.err).toBe(0)
    expect(gitConfig).not.toHaveBeenCalled()
    expect(JSON.parse(await readFile(vex, 'utf8')).author).toBe('reviewer@example.test')
  })

  it.each(['blank', 'unavailable'])('leaves no VEX when Git identity is %s', async (mode) => {
    const { args, vex } = await project()
    gitConfig.mockImplementation(() => {
      if (mode === 'blank') return '  \n'
      throw new Error('Git unavailable')
    })
    const result = await cli(args)
    expect(result.code, result.err).toBe(2)
    expect(result.err).toContain('--author')
    await expect(readFile(vex)).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
