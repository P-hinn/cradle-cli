import { execFileSync } from 'node:child_process'
import { readdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { development } from './development.mjs'
import { digest } from './scoring.mjs'

export const lab = fileURLToPath(new URL('.', import.meta.url))
export const repo = resolve(lab, '../..')
export const out = join(lab, 'out')
export const repetitions = 3
export const methods = ['A', 'B', 'C', 'D', 'D+']
export const native = ['full', 'readable', 'no-maps']
export const sampleKeys = ['caseId', 'method', 'run', 'ms', 'maxRssKiB', 'sha256']
export async function projects(split) {
  if (split === 'development') return [development()]
  if (split === 'validation') return (await import('./validation.mjs')).validation()
  throw Error('Expected development or validation')
}
export async function fingerprints() {
  async function files(folder) {
    return (await readdir(join(repo, folder), { recursive: true }))
      .filter((f) => f.endsWith('.ts'))
      .map((file) => `${folder}/${file.replaceAll('\\', '/')}`)
  }
  async function sum(files) {
    const hashes = []
    for (const path of files.toSorted())
      hashes.push([path, digest(await readFile(join(repo, path)))])
    return digest(JSON.stringify(hashes))
  }
  const code = [
    'package-lock.json',
    ...(await files('src/core/build')).filter(
      (file) => !/(?:compare|document|quality|verify)\.ts$/.test(file),
    ),
    'src/core/resolve/npm.ts',
    'src/core/resolve/manifest.ts',
    'src/core/resolve/graph.ts',
    'src/core/errors.ts',
    'src/core/sbom/hash.ts',
    'src/core/sbom/bomref.ts',
    'src/core/sbom/purl.ts',
    'src/core/sbom/license.ts',
  ]
  const protocol = [
    'bundlers.mjs',
    'cases.mjs',
    'fixture.mjs',
    'package-lock.json',
    'protocol.mjs',
    'scoring.mjs',
    'study.mjs',
    'worker.mjs',
  ]
  return {
    engine: await sum(code),
    protocol: await sum(protocol.map((file) => `research/lab/${file}`)),
  }
}
export function run(entry, method) {
  const stdout = execFileSync(
    process.execPath,
    [join(lab, 'worker.mjs'), entry.dir, method, JSON.stringify(entry.metadata)],
    { encoding: 'utf8', timeout: 30000 },
  )
  return JSON.parse(stdout)
}
export function csv(samples) {
  return `${[sampleKeys.join(','), ...samples.map((sample) => sampleKeys.map((key) => sample[key]).join(','))].join('\n')}\n`
}
export function parseCsv(text) {
  const [header, ...lines] = text.trim().split(/\r?\n/)
  if (header !== sampleKeys.join(',')) throw Error('Unexpected sample header')
  return lines.map((line) => {
    const [caseId, method, run, ms, maxRssKiB, sha256] = line.split(',')
    return {
      caseId,
      method,
      run: Number(run),
      ms: Number(ms),
      maxRssKiB: Number(maxRssKiB),
      sha256,
    }
  })
}
