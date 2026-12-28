import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { BuildAnalysis, BuildInput } from '../../src/core/build/types.js'
import { resolveNpm } from '../../src/core/resolve/npm.js'
import { scratch } from '../support/cli.js'
import { copyProject } from '../support/fixtures.js'

export const moduleId = 'node_modules/debug/node_modules/ms/index.js'
export const code = 'const a=1;\n//# sourceMappingURL=app.js.map\n'
export function sourceMap(changes: Record<string, unknown> = {}) {
  return {
    version: 3,
    file: 'app.js',
    sources: [`../${moduleId}`, '../node_modules/ms/index.js'],
    names: [],
    mappings: 'AAAA,CAAC',
    ...changes,
  }
}
export const metafile = (size = 8, output = 'dist/app.js') => ({
  inputs: { [moduleId]: { bytes: 24 } },
  outputs: {
    [output]: {
      bytes: Buffer.byteLength(code),
      inputs: { [moduleId]: { bytesInOutput: size } },
      imports: [],
    },
  },
})
export const graph = () =>
  resolveNpm({ projectDir: resolve('test/fixtures/npm-duplicates'), includeDev: true })
export async function buildInput(options: Partial<BuildInput> = {}): Promise<BuildInput> {
  return {
    graph: await graph(),
    directory: 'dist',
    lockfile: 'package-lock.json',
    metadata: [{ path: 'metafile.json', data: metafile() }],
    artifacts: [
      { path: 'app.js', content: code },
      { path: 'app.js.map', content: JSON.stringify(sourceMap()) },
    ],
    ...options,
  }
}
export function lookup(analysis: BuildAnalysis, location = 'node_modules/debug/node_modules/ms') {
  const item = analysis.components.find((c) => c.location === location)
  if (!item) throw new Error(`Missing component ${location}`)
  return item
}
export async function fixture() {
  const dir = await scratch()
  await copyProject('test/fixtures/npm-duplicates', dir)
  await mkdir(join(dir, 'dist'))
  await writeFile(join(dir, 'dist', 'app.js'), code)
  await writeFile(join(dir, 'dist', 'app.js.map'), JSON.stringify(sourceMap()))
  await writeFile(join(dir, 'metafile.json'), JSON.stringify(metafile()))
  return dir
}
