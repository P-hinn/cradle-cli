import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FileCache } from '../../src/cli/cache.js'
import { detectPackageManager } from '../../src/core/resolve/detect.js'
import { cli, scratch } from '../support/cli.js'
import { copyProject, fixture } from '../support/fixtures.js'

function corrupt(text: string, marker: string) {
  const bytes = Buffer.from(text)
  const offset = bytes.indexOf(marker)
  expect(offset).toBeGreaterThanOrEqual(0)
  bytes[offset] = 0xff
  return bytes
}

async function project(name = 'npm-basic') {
  const dir = await scratch()
  await copyProject(fixture(name), dir)
  return dir
}

const sha = (text: string) => createHash('sha256').update(text).digest('hex')

describe('UTF-8 input files', () => {
  it.each([
    ['npm-basic', 'package.json'],
    ['npm-basic', 'package-lock.json'],
    ['pnpm-basic', 'pnpm-lock.yaml'],
    ['yarn-classic-basic', 'yarn.lock'],
    ['yarn-berry-basic', 'yarn.lock'],
  ])(
    'refuses invalid bytes before looking up an altered release in %s/%s',
    async (name, relative) => {
      const dir = await project(name)
      const file = join(dir, relative)
      await writeFile(file, corrupt(await readFile(file, 'utf8'), '4.3.7'))
      const result = await cli(['check', dir])
      expect(result).toMatchObject({ code: 2, out: '', calls: [] })
      expect(result.err).toContain('UTF-8')
      expect(result.err).toContain(relative)
    },
  )

  it.each(['cdx', 'spdx'])('preserves the original report on invalid %s input', async (format) => {
    const dir = await project()
    const first = await cli(['scan', dir, '--offline', '--sbom-format', 'both'])
    expect(first.code).toBe(0)
    const report = join(dir, '.cradle/report.html')
    const file = join(dir, `broken.${format}.json`)
    const text = await readFile(join(dir, `.cradle/sbom.${format}.json`), 'utf8')
    await writeFile(file, corrupt(text, '4.3.7'))
    await writeFile(report, 'previous')
    const result = await cli(['scan', dir, '--from-sbom', file])
    expect(result).toMatchObject({ code: 2, out: '', calls: [] })
    expect(result.err).toContain('UTF-8')
    expect(await readFile(report, 'utf8')).toBe('previous')
  })

  it.each([
    ['.cradle/vex.json', '{"author":"Alice","statements":[]}', 'Alice'],
    ['.cradle/config.json', '{"productName":"Alpha"}', 'Alpha'],
    ['policy.json', '{"deny":["MIT"]}', 'MIT'],
  ])('rejects invalid bytes in %s', async (name, raw, marker) => {
    const dir = await project()
    const file = join(dir, name)
    await mkdir(join(dir, '.cradle'))
    await writeFile(file, corrupt(raw, marker))
    const args = name === 'policy.json' ? ['--license-policy', file] : []
    const result = await cli(['scan', dir, '--offline', ...args])
    expect(result.code).toBe(2)
    expect(result.err).toContain('UTF-8')
    await expect(readFile(join(dir, '.cradle/report.html'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })

  it('distinguishes an actual replacement character from invalid bytes in a cache entry', async () => {
    const root = await scratch()
    const cache = new FileCache(root)
    const key = 'example'
    const text = '{"description":"Grüße 🙃 �"}'
    await cache.set(key, text)
    expect(await cache.get(key)).toBe(text)
    const digest = sha(key)
    await writeFile(join(root, digest.slice(0, 2), `${digest}.json`), corrupt(text, 'Gr'))
    expect(await cache.get(key)).toBeUndefined()
  })

  it('accepts a single JSON byte order mark and hashes the original file bytes', async () => {
    const dir = await project()
    await mkdir(join(dir, 'dist'))
    await writeFile(join(dir, 'dist/app.js'), 'code()')
    const inputs = [
      ['package.json', await readFile(join(dir, 'package.json'), 'utf8')],
      ['package-lock.json', await readFile(join(dir, 'package-lock.json'), 'utf8')],
      [
        'metafile.json',
        '{"inputs":{},"outputs":{"dist/app.js":{"bytes":6,"inputs":{},"imports":[]}}}',
      ],
    ] as const
    for (const [file, raw] of inputs) await writeFile(join(dir, file), `\ufeff${raw}`)
    const result = await cli(['analyze-build', dir, '--format', 'json'])
    expect(result.code, result.err).toBe(0)
    for (const [path, raw] of inputs) {
      expect(JSON.parse(result.out).inputs).toContainEqual(
        expect.objectContaining({ path, sha256: sha(`\ufeff${raw}`) }),
      )
    }
    const scan = await cli(['scan', dir, '--offline'])
    expect(scan.code, scan.err).toBe(0)
  })

  it.each(['yarn-classic', 'yarn-berry'])(
    'recognizes the first record in a marked %s lockfile',
    async (name) => {
      const dir = await project(`${name}-basic`)
      const file = join(dir, 'yarn.lock')
      const content = (await readFile(file, 'utf8')).replace(/^(?:#[^\n]*\n|\n)+/, '')
      await writeFile(file, `\ufeff${content}`)
      expect((await detectPackageManager(dir)).manager).toBe(name)
      const result = await cli(['check', dir, '--offline', '--require-complete'])
      expect(result.code, result.err).toBe(0)
    },
  )
})
