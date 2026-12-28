import { existsSync } from 'node:fs'
import { link, mkdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { fixture, lookup, metafile, moduleId, sourceMap } from '../build/support.js'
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
  it('carries conflicting inventories through reports, verification and an exclusion gate', async () => {
    const dir = await fixture()
    const code = 'const a=1;'
    await rm(join(dir, 'dist/app.js.map'))
    await writeFile(join(dir, 'dist/app.js'), code)
    const data = metafile(0)
    const exported = {
      ...data,
      outputs: { 'dist/app.js': { ...data.outputs['dist/app.js'], bytes: code.length } },
      chunks: [{ id: 1, files: ['app.js'] }],
      modules: [{ name: moduleId, codeGenerated: true, chunks: [1] }],
    }
    await writeFile(join(dir, 'metafile.json'), JSON.stringify(exported))
    const built = await cli(['analyze-build', dir, '--complete-metadata'])
    expect(built.code, built.err).toBe(0)
    const output = join(dir, '.cradle', 'build')
    const a = JSON.parse(await readFile(join(output, 'analysis.json'), 'utf8'))
    expect(lookup(a).state).toBe('UNKNOWN')
    expect(a.completeMetadata).toBe(false)
    for (const text of [built.out, await readFile(join(output, 'report.html'), 'utf8')])
      expect(text).toContain('Multiple inventory formats (esbuild, webpack)')
    const verify = [
      'verify-artifact',
      dir,
      '--sbom',
      join(output, 'sbom.cdx.json'),
      '--require-binding',
    ]
    const same = await cli(verify)
    expect(same.code, same.err).toBe(0)
    const excluded = await cli([...verify, '--require-excluded', 'pkg:npm/ms@2.1.3'])
    expect(excluded.code, excluded.err).toBe(1)
  })

  it('shows a bounded sample of uncovered payloads in the CLI and HTML without exposing the checkout', async () => {
    const dir = await fixture()
    for (const name of ['b.png', 'a.css', 'd.svg', 'c.woff'])
      await writeFile(join(dir, 'dist', name), 'x')
    const result = await cli(['analyze-build', dir, '--complete-metadata'])
    expect(result.code, result.err).toBe(0)
    const html = await readFile(join(dir, '.cradle', 'build', 'report.html'), 'utf8')
    for (const output of [result.out, html]) {
      expect(output).toContain('Unverified outputs (4): a.css, b.png, c.woff, …')
      expect(output).not.toContain(dir)
    }
  })
  it('binds re-export review to both SBOM formats and preserves the option in reports', async () => {
    const dir = await fixture()
    const map = sourceMap({ sourcesContent: ['export {default as main} from "lib";', null] })
    await writeFile(join(dir, 'dist/app.js.map'), JSON.stringify(map))
    const args = [
      'analyze-build',
      dir,
      '--review-reexports',
      '--match-sources',
      '--sbom-format',
      'both',
    ]
    const result = await cli(args)
    expect(result.code, result.err).toBe(0)
    expect(result.out).toContain('pure ESM re-exports')
    expect(result.calls).toEqual([])
    const output = join(dir, '.cradle/build')
    expect(await readFile(join(output, 'report.html'), 'utf8')).toContain('pure ESM re-exports')
    const saved = JSON.parse(await readFile(join(output, 'analysis.json'), 'utf8'))
    expect(saved).toMatchObject({ reviewReexports: true, summary: { confirmed: 0 } })
    for (const format of ['cdx', 'spdx']) {
      for (const kind of ['sbom', 'artifact']) {
        const file = join(output, `${kind}.${format}.json`)
        const raw = await readFile(file, 'utf8')
        const document = JSON.parse(raw)
        const schema = format === 'cdx' ? validateBom(document, '1.6') : validateSpdx(document)
        expect(schema.errors).toEqual([])
        const verify = ['verify-artifact', dir, '--sbom', file, '--require-binding']
        const ok = await cli(verify)
        expect(ok.code, ok.err).toBe(0)
        expect(raw).toContain('reviewReexports')
        await writeFile(file, raw.replace('reviewReexports', 'unused'))
        expect((await cli(verify)).code).toBe(1)
      }
    }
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
  it('uses a private map mirror for linked and hidden chunks without shipping the maps', async () => {
    const dir = await fixture()
    const mirror = join(dir, 'private maps')
    await mkdir(join(mirror, 'chunks'), { recursive: true })
    await rename(join(dir, 'dist', 'app.js.map'), join(mirror, 'app.js.map'))
    await mkdir(join(dir, 'dist', 'chunks'))
    await writeFile(join(dir, 'dist', 'chunks', 'app.js'), 'xyz')
    const hidden = join(mirror, 'chunks', 'app.js.map')
    await writeFile(
      hidden,
      JSON.stringify(sourceMap({ sources: ['../../node_modules/ms/index.js'] })),
    )
    await writeFile(join(mirror, 'README.md'), 'not part of the artifact or evidence')
    const args = ['analyze-build', dir, '--map-dir', 'private maps', '--format', 'json']
    const result = await cli(args)
    expect(result.code, result.err).toBe(0)
    expect(result.calls).toEqual([])
    const data = JSON.parse(result.out)
    expect(data.summary.confirmed).toBe(2)
    expect(data.artifacts).toMatchObject([{ path: 'app.js' }, { path: 'chunks/app.js' }])
    expect(data.inputs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: 'private maps/chunks/app.js.map',
          artifactPath: 'chunks/app.js.map',
        }),
      ]),
    )
    expect(result.out).not.toContain('README.md')
    const before = join(dir, '.cradle', 'build', 'analysis.json')
    const verify = ['verify-artifact', dir, '--sbom', '.cradle/build/artifact.cdx.json']
    expect((await cli(verify)).code).toBe(0)
    await writeFile(hidden, JSON.stringify(sourceMap({ file: 'wrong.js' })))
    expect((await cli(verify)).code).toBe(0)
    const next = await cli([...args, '--output-dir', 'review'])
    expect(JSON.parse(next.out).issues[0]?.code).toBe('map-file-mismatch')
    const diff = await cli([
      'compare-builds',
      before,
      join(dir, 'review/analysis.json'),
      '--format',
      'json',
      '--fail-on',
      'lost, evidence',
    ])
    expect(diff.code, diff.err).toBe(1)
    expect(JSON.parse(diff.out)).toMatchObject({
      files: [],
      inputs: [{ path: 'private maps/chunks/app.js.map', change: 'changed' }],
      failures: ['lost', 'evidence'],
    })
  })

  it('requires a separate, nonempty map directory and rejects shadowing a shipped map', async () => {
    const dir = await fixture()
    const args = ['analyze-build', dir, '--map-dir']
    await mkdir(join(dir, 'maps'))
    for (const path of ['maps', 'dist', 'package.json', '../maps'])
      expect((await cli([...args, path])).code).toBe(2)
    await writeFile(join(dir, 'maps/app.js.map'), JSON.stringify(sourceMap()))
    const conflict = await cli([...args, 'maps'])
    expect(conflict.code).toBe(2)
    expect(conflict.err).toContain('Conflicting source maps')
    expect(existsSync(join(dir, '.cradle/build'))).toBe(false)
  })
  it('keeps new reports out of a measured tree through filesystem case aliases', async () => {
    const dir = await fixture()
    const sameTree = existsSync(join(dir, 'DIST'))
    const result = await cli(['analyze-build', dir, '--output-dir', 'DIST/review'])
    expect(result.code, result.err).toBe(sameTree ? 2 : 0)
    expect(existsSync(join(dir, 'dist/review'))).toBe(false)
  })

  it('leaves old analyses intact when a later SBOM output is a directory', async () => {
    const dir = await fixture()
    const output = join(dir, 'reports')
    await mkdir(join(output, 'artifact.spdx.json'), { recursive: true })
    const previous = join(output, 'analysis.json')
    await writeFile(previous, 'archived')
    const result = await cli([
      'analyze-build',
      dir,
      '--output-dir',
      'reports',
      '--sbom-format',
      'both',
    ])
    expect(result.code, result.err).toBe(2)
    expect(result.err).toContain('artifact.spdx.json')
    expect(await readFile(previous, 'utf8')).toBe('archived')
    expect(existsSync(join(output, 'report.html'))).toBe(false)
  })

  it('preflights every destination before replacing an aliased build export', async () => {
    const dir = await fixture()
    const output = join(dir, 'reports')
    const source = join(dir, 'metafile.json')
    const contents = await readFile(source, 'utf8')
    await mkdir(output)
    await link(source, join(output, 'report.html'))
    const result = await cli(['analyze-build', dir, '--output-dir', 'reports'])
    expect(result.code).toBe(2)
    expect(result.err).toContain('overwrite')
    expect(existsSync(join(output, 'analysis.json'))).toBe(false)
    expect(await readFile(source, 'utf8')).toBe(contents)
    expect(await readFile(join(output, 'report.html'), 'utf8')).toBe(contents)
  })

  it('refuses symlinks inside a private map tree', async () => {
    const dir = await fixture()
    await mkdir(join(dir, 'maps'))
    await symlink(join(dir, 'dist'), join(dir, 'maps/alias'), 'junction')
    const result = await cli(['analyze-build', dir, '--map-dir', 'maps'])
    expect(result.code).toBe(2)
    expect(result.err).toContain('symlink')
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
