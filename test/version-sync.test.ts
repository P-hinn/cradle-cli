import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { scratch } from './support/cli.js'

const tags = ['README.md', 'SPEC.md', 'examples/express-service/.github/workflows/cradle.yml']
const image = 'assets/demo.svg'
const references = [
  ...tags,
  image,
  'src/version.generated.ts',
  'action.yml',
  'examples/gitlab-ci.yml',
]

async function copyRelease() {
  const dir = join(await scratch(), 'copy with spaces')
  const path = (file: string) => join(dir, file)
  for (const file of [
    ...references,
    'package.json',
    'scripts/sync-version.mjs',
    'scripts/gen-demo-svg.mjs',
  ]) {
    mkdirSync(dirname(path(file)), { recursive: true })
    copyFileSync(new URL(`../${file}`, import.meta.url), path(file))
  }
  const read = (file: string) => readFileSync(path(file), 'utf8')
  const write = (file: string, text: string) => writeFileSync(path(file), text)
  return {
    read,
    write,
    setVersion: (version: string) =>
      write('package.json', JSON.stringify({ name: 'cradle-cli', version })),
    sync: (...args: string[]) =>
      spawnSync(process.execPath, [path('scripts/sync-version.mjs'), ...args], {
        cwd: dir,
        encoding: 'utf8',
      }),
    contents: () => references.map(read),
    render: () =>
      execFileSync(process.execPath, [path('scripts/gen-demo-svg.mjs')], {
        cwd: dir,
        encoding: 'utf8',
      }),
  }
}

describe('version references', () => {
  it('all match package.json', () => {
    const script = fileURLToPath(new URL('../scripts/sync-version.mjs', import.meta.url))
    expect(() =>
      execFileSync(process.execPath, [script, '--check'], { stdio: 'pipe' }),
    ).not.toThrow()
  })

  it('updates complete references once and removes the entire suffix on a stable release', async () => {
    const copy = await copyRelease()
    const floating = 'P-hinn/cradle-cli@v42'
    copy.write('README.md', `${copy.read('README.md')}\n${floating}\n`)
    for (const version of ['9.1.0-rc.3+build.7', '9.1.0']) {
      copy.setVersion(version)
      const result = copy.sync()
      expect(result.status, result.stderr).toBe(0)
      const files = copy.contents()
      for (const path of tags) expect(copy.read(path)).toContain(`P-hinn/cradle-cli@v${version}`)
      if (version === '9.1.0')
        for (const path of tags) expect(copy.read(path)).not.toContain('9.1.0-')
      expect(copy.read('README.md')).toContain(`\n${floating}\n`)
      expect(copy.read(image)).toContain(version)
      expect(copy.sync('--check').status).toBe(0)
      expect(copy.sync().status).toBe(0)
      expect(copy.contents()).toEqual(files)
    }
  })

  it('detects an outdated demo without changing it and regenerates the same SVG as the standalone script', async () => {
    const copy = await copyRelease()
    const original = copy.read(image)
    copy.write(image, 'stale')
    const check = copy.sync('--check')
    expect(check.status).toBe(1)
    expect(check.stderr).toContain(image)
    expect(copy.read(image)).toBe('stale')
    expect(copy.sync().status).toBe(0)
    expect(copy.read(image)).toBe(original)
    copy.write(image, 'stale')
    copy.render()
    expect(copy.read(image)).toBe(original)
  })

  it('refuses to rewrite other files if a pinned reference has disappeared', async () => {
    const copy = await copyRelease()
    copy.setVersion('9.2.0')
    copy.write('SPEC.md', 'This file no longer contains a pinned action.')
    const before = copy.contents()
    const result = copy.sync()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('SPEC.md')
    expect(copy.contents()).toEqual(before)
  })
})
