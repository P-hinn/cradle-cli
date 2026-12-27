import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { lab } from './protocol.mjs'
import { digest } from './scoring.mjs'

// Preserve the original fingerprint algorithm without changing the measured
// harness. Only the archived lockfile is substituted, never installed.
export async function historicalProtocol() {
  const sums = []
  for (const file of [
    'bundlers.mjs',
    'cases.mjs',
    'fixture.mjs',
    'package-lock.json',
    'protocol.mjs',
    'scoring.mjs',
    'study.mjs',
    'worker.mjs',
  ]) {
    const source = file === 'package-lock.json' ? '../data/protocol-lock.json' : file
    sums.push([`research/lab/${file}`, digest(await readFile(join(lab, source)))])
  }
  return digest(JSON.stringify(sums))
}
