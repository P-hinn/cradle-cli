import { spawnSync } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { scratch } from './support/cli.js'

function compare(before: string, after: string) {
  const script = fileURLToPath(new URL('../scripts/benchmark.mjs', import.meta.url))
  return spawnSync(process.execPath, [script, '--compare', before, after], { encoding: 'utf8' })
}

describe('benchmark comparisons', () => {
  it('checks workspace output equality and all eight sets of timing samples', () => {
    const file = (name: string) =>
      fileURLToPath(new URL(`../research/qa/benchmark-workspaces-${name}.json`, import.meta.url))
    const result = compare(file('before'), file('after'))
    expect(result.status, result.stderr).toBe(0)
    for (const manager of ['npm', 'pnpm', 'yarn-classic', 'yarn-berry']) {
      expect(result.stdout).toContain(`${manager}/resolve`)
      expect(result.stdout).toContain(`${manager}/analyze-build`)
    }
  })

  it('can still compare the original engineering workloads', () => {
    const file = (name: string) =>
      fileURLToPath(new URL(`../research/qa/benchmark-${name}.json`, import.meta.url))
    const result = compare(file('baseline'), file('current'))
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('large/verify-artifact')
  })

  it('compares samples and digests before showing the SPDX results', async () => {
    const dir = await scratch()
    const before = join(dir, 'before.json')
    const after = join(dir, 'after.json')
    const results = ['spdx-unique', 'spdx-four', 'spdx-identical'].map((id) => ({
      id,
      size: 4000,
      msMedian: 3,
      rssMiBMedian: 1,
      sha256: 'a'.repeat(64),
      samples: [5, 1, 4, 3, 2].map((ms) => ({ ms, maxRssKiB: 1024 })),
    }))
    const report = {
      suite: 'spdx',
      runs: 5,
      results,
      cpu: 'test',
      node: 'test',
      arch: 'test',
      platform: 'test',
      largeFileBytes: 32 * 1024 * 1024,
      script: 'b'.repeat(64),
    }
    const save = (path: string, change = {}) =>
      writeFile(path, JSON.stringify({ ...report, ...change }))
    await save(before)
    await save(after)
    expect(compare(before, after).status).toBe(0)
    const first = results[0]
    if (!first) throw new Error('Empty fixture')
    for (const change of [
      { sha256: '0'.repeat(64) },
      { msMedian: 2 },
      { samples: first.samples.slice(1) },
      { samples: first.samples.with(1, { ms: -1, maxRssKiB: 1024 }) },
      { id: 'spdx-four' },
    ]) {
      await save(after, { results: [{ ...first, ...change }, ...results.slice(1)] })
      const result = compare(before, after)
      expect(result.status, JSON.stringify(change)).toBe(1)
      expect(result.stdout).toBe('')
    }
    // Both sides can agree on the wrong shape, sample or ID.
    for (const change of [
      { results: [first, first, first] },
      { results: results.map((r) => ({ ...r, sha256: 'invalid' })) },
      { script: '' },
      { cpu: null },
      { largeFileBytes: 0 },
    ]) {
      await save(after, change)
      expect(compare(after, after).status, JSON.stringify(change)).toBe(1)
    }
  })
})
