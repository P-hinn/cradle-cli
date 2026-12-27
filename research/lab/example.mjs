// Regenerate a reviewable, standalone CLI example in the ignored lab output.
// No scripts, dependency installation or code execution in the sample project.
import { copyFile, cp, mkdir, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { build } from 'esbuild'
import { development } from './development.mjs'
import { json, makeFixture, oracle } from './fixture.mjs'
import { out } from './protocol.mjs'

await mkdir(out, { recursive: true })
const root = await mkdtemp(join(out, 'example-'))
const dir = join(root, 'input')
const sample = join(root, 'sample')
const fixture = development()
await makeFixture(dir, fixture)
const result = await build({
  absWorkingDir: dir,
  entryPoints: ['main.js'],
  outdir: 'output',
  metafile: true,
  sourcemap: true,
  format: 'esm',
  splitting: true,
  minify: true,
  bundle: true,
  external: fixture.external,
})
await cp(join(dir, 'output'), join(dir, 'dist'), { recursive: true })
const answer = await oracle(dir, fixture)
await mkdir(sample)
for (const name of ['package.json', 'package-lock.json'])
  await copyFile(join(dir, name), join(sample, name))
await cp(join(dir, 'output'), join(sample, 'output'), { recursive: true })
await json(join(sample, 'metafile.json'), result.metafile)
console.log(answer)
console.log(sample)
