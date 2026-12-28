// Isolated analysis. This process receives an input directory, the metadata
// file name and the method. It has no access to the expected marker table.
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  analyzeBuild,
  analyzeBuildWithSources,
  artifactCoverage,
  resolveNpm,
} from '../../dist/index.js'
import { digest, unique } from './scoring.mjs'

const [dir, path, id, mirror] = process.argv.slice(2)
const method = {
  A: 'lockfile',
  B: 'metadata',
  C: 'sourcemap',
  D: 'combined',
  'D+': 'combined',
  R: 'combined',
}[id]
if (!method) throw Error('Unknown method')
const read = (file) => readFile(join(dir, file))
const start = performance.now()
const graph = await resolveNpm({ projectDir: dir, includeDev: true })
const artifacts = []
const maps = []
if (method !== 'lockfile') {
  for (const name of (await readdir(join(dir, 'dist'), { recursive: true })).sort()) {
    const file = name.replaceAll('\\', '/')
    if (file.endsWith('.js'))
      artifacts.push({ path: file, content: await read(join('dist', name)) })
    if (method === 'metadata' || !file.endsWith('.js.map')) continue
    const content = await read(join('dist', name))
    if (mirror) maps.push({ path: `private/${file}`, artifactPath: file, content })
    else artifacts.push({ path: file, content })
  }
}
const metadata = []
if (method === 'metadata' || method === 'combined') {
  const bytes = await read(path)
  metadata.push({ path, data: JSON.parse(bytes.toString('utf8')), sha256: digest(bytes) })
}
const input = {
  graph,
  directory: 'dist',
  artifacts,
  maps,
  lockfile: 'package-lock.json',
  manifests: [
    { path: 'package.json', manifest: JSON.parse((await read('package.json')).toString('utf8')) },
  ],
  metadata,
  method,
  reviewReexports: id === 'R',
}
const analysis =
  id === 'R' || id === 'D+' ? await analyzeBuildWithSources(input) : analyzeBuild(input)
const outputs = artifactCoverage(analysis).outputs
const ms = Number((performance.now() - start).toFixed(4))
const maxRssKiB = process.resourceUsage().maxRSS
const identity = (c) => `${c.name}@${c.version}`
const indexed = new Map(
  analysis.components.filter((c) => c.version).map((c) => [c.ref, identity(c)]),
)
const ids = (predicate) =>
  unique(analysis.components.filter((c) => c.version && predicate(c)).map(identity))
const decisions = {
  predicted: ids((c) =>
    method === 'lockfile'
      ? c.state === 'RESOLVED'
      : ['ARTIFACT_CONFIRMED', 'BUILD_INCLUDED'].includes(c.state),
  ),
  confirmed: ids((c) => c.delivery === 'confirmed'),
  excluded: ids((c) => c.delivery === 'excluded'),
  conflicts: ids((c) => c.conflicts.length),
  issues: unique(analysis.issues.map((i) => i.code)),
  closed: analysis.completeMetadata,
}
const files = outputs.map((o) => ({
  path: o.path,
  predicted: unique([...o.confirmed, ...o.buildOnly].map((ref) => indexed.get(ref))),
  confirmed: unique(o.confirmed.map((ref) => indexed.get(ref))),
}))
console.log(
  JSON.stringify({ decisions, files, sha256: digest(JSON.stringify(analysis)), ms, maxRssKiB }),
)
