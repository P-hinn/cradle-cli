import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { fixture, metafile, sourceMap } from '../build/support.js'
import { cli, scratch } from '../support/cli.js'
import { validateBom, validateSpdx } from '../support/schema.js'

describe('analyze-build', () => {
  it('runs end to end offline, without loading config or project code', async () => {
    const dir = await fixture()
    const marker = join(dir, 'should-not-exist')
    const config = `require('node:fs').writeFileSync(${JSON.stringify(marker)},'executed')`
    for (const name of ['vite.config.js', 'rollup.config.js', 'webpack.config.cjs', 'esbuild.js'])
      await writeFile(join(dir, name), config)
    await writeFile(join(dir, 'dist', 'evil.cjs'), config)
    const args = [
      'analyze-build',
      dir,
      '--format',
      'json',
      '--spec-version',
      '1.7',
      '--sbom-format',
      'both',
      '--serial-number',
      'urn:uuid:11111111-2222-4333-8444-555555555555',
    ]
    const result = await cli(args)
    expect(result.code, result.err).toBe(0)
    expect(result.calls).toHaveLength(0)
    expect(existsSync(marker)).toBe(false)
    const output = join(dir, '.cradle', 'build')
    const read = (name: string) => readFile(join(output, name), 'utf8')
    const draft = await read('analysis.json')
    expect(result.out).toBe(draft)
    expect(draft).not.toContain(dir)
    expect(draft).not.toContain('writeFileSync')
    expect(JSON.parse(draft).summary.confirmed).toBe(1)
    const html = await read('report.html')
    expect(html).toContain('id="build"')
    expect(html).toContain('Evidence and uncertainty')
    const resolved = JSON.parse(await read('sbom.cdx.json'))
    const confirmed = JSON.parse(await read('artifact.cdx.json'))
    expect(resolved.serialNumber).not.toBe(confirmed.serialNumber)
    expect(resolved.components).toHaveLength(3)
    expect(confirmed.components).toHaveLength(1)
    for (const bom of [resolved, confirmed]) expect(validateBom(bom, '1.7').errors).toEqual([])
    for (const file of ['sbom.spdx.json', 'artifact.spdx.json'])
      expect(validateSpdx(JSON.parse(await read(file))).errors).toEqual([])
    const second = await cli(args)
    expect(second.out).toBe(draft)
    expect(await read('report.html')).toBe(html)
  })
  it('supports independent metadata and output paths with spaces and escaped HTML', async () => {
    const dir = await fixture()
    const data = metafile()
    const bad = '</script><img src=x onerror=alert(1)>'
    await writeFile(
      join(dir, 'meta file.json'),
      JSON.stringify({ ...data, inputs: { [`node_modules/ms/${bad}`]: {} } }),
    )
    const result = await cli([
      'analyze-build',
      dir,
      '--metadata',
      'meta file.json',
      '--output-dir',
      'other dir',
      '--format',
      'html',
      '--lang',
      'de',
    ])
    expect(result.code, result.err).toBe(0)
    expect(result.out).toContain('Artefaktanalyse')
    expect(result.out).not.toContain(bad)
    expect(result.out).toBe(await readFile(join(dir, 'other dir', 'report.html'), 'utf8'))
  })
  it('allows a missing lockfile without inventing a version', async () => {
    const dir = await fixture()
    await rm(join(dir, 'package-lock.json'))
    const result = await cli(['analyze-build', dir, '--format', 'json'])
    expect(result.code, result.err).toBe(0)
    const data = JSON.parse(result.out)
    expect(data.summary.confirmed).toBe(0)
    expect(data.issues).toContainEqual(expect.objectContaining({ code: 'no-lockfile' }))
    expect(data.components).toContainEqual(
      expect.objectContaining({ name: 'ms', version: null, state: 'UNKNOWN' }),
    )
  })
  it('allows explicit hidden maps without following arbitrary links', async () => {
    const dir = await fixture()
    await rm(join(dir, 'dist', 'app.js.map'))
    await writeFile(join(dir, 'dist', 'app.js'), 'abc')
    await mkdir(join(dir, 'outside'))
    await writeFile(join(dir, 'outside', 'detached.map'), JSON.stringify(sourceMap()))
    const result = await cli([
      'analyze-build',
      dir,
      '--map',
      'outside/detached.map',
      '--format',
      'json',
    ])
    expect(JSON.parse(result.out).summary.confirmed).toBe(1)
  })
  it.each([
    ['--output-dir', 'dist'],
    ['--output-dir', 'dist/inside'],
    ['--output-dir', '../outside'],
    ['--artifact', '../escape'],
    ['--metadata', 'package.json'],
    ['--spec-version', '3'],
    ['--format', 'pdf'],
    ['--lang', 'fr'],
    ['--bundler', 'none'],
  ])('rejects unsafe or invalid options %s %s', async (flag, value) => {
    const dir = await fixture()
    expect((await cli(['analyze-build', dir, flag, value])).code).toBe(2)
  })
  it.skipIf(process.platform === 'win32')(
    'does not let a parent symlink disguise writing into the measured tree',
    async () => {
      const dir = await fixture()
      await mkdir(join(dir, 'real'))
      await rename(join(dir, 'dist'), join(dir, 'real', 'dist'))
      await symlink(join(dir, 'real'), join(dir, 'alias'))
      const res = await cli([
        'analyze-build',
        dir,
        '--artifact',
        'alias/dist',
        '--output-dir',
        'real/dist/output',
      ])
      expect(res.code).toBe(2)
      expect(existsSync(join(dir, 'real', 'dist', 'output'))).toBe(false)
    },
  )
  it.skipIf(process.platform === 'win32')('does not follow input or output symlinks', async () => {
    const dir = await fixture()
    const outside = await scratch()
    await symlink(outside, join(dir, 'dist', 'extra'))
    expect((await cli(['analyze-build', dir])).code).toBe(2)
    await rm(join(dir, 'dist', 'extra'))
    await symlink(outside, join(dir, '.cradle'))
    expect((await cli(['analyze-build', dir])).code).toBe(2)
    expect(existsSync(join(outside, 'build'))).toBe(false)
  })
})
