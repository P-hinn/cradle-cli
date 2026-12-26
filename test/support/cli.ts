import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import { afterEach } from 'vitest'
import { main } from '../../src/cli/main.js'
import { MemoryCache } from '../../src/core/vulns/cache.js'
import { fakeOsv } from './osv.js'

const dirs: string[] = []
export async function scratch() {
  const dir = await mkdtemp(join(tmpdir(), 'cradle-review-'))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

export async function cli(args: string[], server = fakeOsv()) {
  let out = ''
  let err = ''
  const code = await main(
    args,
    new Writable({
      write(chunk, _encoding, done) {
        out += String(chunk)
        done()
      },
    }),
    new Writable({
      write(chunk, _encoding, done) {
        err += String(chunk)
        done()
      },
    }),
    { fetch: server.fetch, cache: new MemoryCache(), now: () => new Date('2026-10-01T10:00:00Z') },
  )
  return { code, out, err, calls: server.calls }
}
