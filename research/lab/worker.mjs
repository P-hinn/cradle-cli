// Fresh process per method and repetition. No access to the oracle or fixture spec.
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { analyzeBuild, analyzeBuildWithSources, resolveNpm } from '../../dist/index.js'
import { digest, unique } from './scoring.mjs'

const [dir, id, files] = process.argv.slice(2)
const method = {
  A: 'lockfile',
  B: 'metadata',
  C: 'sourcemap',
  D: 'combined',
  'D+': 'combined',
  closed: 'combined',
}[id]
if (!method) throw Error('Unknown method')
const maps = ['sourcemap', 'combined'].includes(method)
const build = ['metadata', 'combined'].includes(method)
const read = (path) => readFile(join(dir, path))
const start = performance.now()
const graph = await resolveNpm({ projectDir: dir, includeDev: true })
const artifacts = []
if (method !== 'lockfile') {
  const list = (await readdir(join(dir, 'dist'), { recursive: true })).sort()
  for (const path of list) {
    if (path.endsWith('.js') || (maps && path.endsWith('.js.map'))) {
      artifacts.push({ path: path.replaceAll('\\', '/'), content: await read(join('dist', path)) })
    }
  }
}
const metadata = []
if (build)
  for (const path of JSON.parse(files)) {
    const bytes = await read(path)
    metadata.push({ path, data: JSON.parse(bytes.toString('utf8')), sha256: digest(bytes) })
  }
const input = {
  graph,
  directory: 'dist',
  artifacts,
  lockfile: 'package-lock.json',
  manifests: [
    { path: 'package.json', manifest: JSON.parse((await read('package.json')).toString('utf8')) },
  ],
  metadata,
  method,
  completeMetadata: id === 'closed',
}
const result = id === 'D+' ? await analyzeBuildWithSources(input) : analyzeBuild(input)
const ms = Number((performance.now() - start).toFixed(4))
const maxRssKiB = process.resourceUsage().maxRSS
const ids = (predicate) =>
  unique(
    result.components.filter((c) => c.version && predicate(c)).map((c) => `${c.name}@${c.version}`),
  )
const predicted = ids((c) =>
  method === 'lockfile'
    ? c.state === 'RESOLVED'
    : ['BUILD_INCLUDED', 'ARTIFACT_CONFIRMED'].includes(c.state),
)
const decisions = {
  predicted,
  confirmed: ids((c) => c.delivery === 'confirmed'),
  excluded: ids((c) => c.delivery === 'excluded'),
  conflicts: ids((c) => c.conflicts.length),
  issues: unique(result.issues.map((i) => i.code)),
  closed: result.completeMetadata,
}
const sha256 = digest(JSON.stringify(result))
console.log(JSON.stringify({ decisions, sha256, ms, maxRssKiB }))
