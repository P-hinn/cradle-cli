/**
 * Test the npm archive as a consumer would. The temporary project lives
 * outside this checkout, so imports cannot find local sources or dev dependencies.
 */
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const { name, version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const npm = process.env.npm_execpath
assert(npm, 'Run with npm run test:package')
const dir = mkdtempSync(join(tmpdir(), 'cradle-package-'))
const project = join(dir, 'example')
const output = join(project, '.cradle')
const cdx = join(output, 'sbom.cdx.json')
const spdx = join(output, 'sbom.spdx.json')
const consumer = join(dir, 'node_modules', name)

function node(args, cwd = dir) {
  return execFileSync(process.execPath, args, { cwd, encoding: 'utf8' })
}

function cradle(args, expected = 0) {
  const result = spawnSync(process.execPath, [join(consumer, 'dist/cli/index.js'), ...args], {
    cwd: project,
    encoding: 'utf8',
  })
  assert.equal(
    result.status,
    expected,
    `cradle ${args.join(' ')}\n${result.stderr}\n${result.stdout}`,
  )
  return result.stdout.trim()
}

try {
  const [pack] = JSON.parse(
    node([npm, 'pack', '--json', '--ignore-scripts', '--pack-destination', dir], root),
  )
  assert.equal(pack.version, version)
  assert.equal(pack.name, name)
  for (const file of pack.files) {
    assert(
      file.path.startsWith('dist/') ||
        ['package.json', 'README.md', 'CHANGELOG.md', 'LICENSE', 'NOTICE'].includes(file.path),
      file.path,
    )
  }
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ private: true, type: 'module' }))
  node([
    npm,
    'install',
    '--prefix',
    dir,
    '--no-fund',
    '--no-audit',
    '--ignore-scripts',
    join(dir, pack.filename),
  ])
  const bin = join(
    dir,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'cradle.cmd' : 'cradle',
  )
  assert(existsSync(bin), 'npm did not install the cradle executable')
  if (process.platform !== 'win32') {
    assert.equal(execFileSync(bin, ['--version'], { cwd: dir, encoding: 'utf8' }).trim(), version)
  }
  mkdirSync(project)
  for (const file of ['package.json', 'package-lock.json', 'license-policy.json']) {
    copyFileSync(join(root, 'examples/express-service', file), join(project, file))
  }
  assert.equal(cradle(['--version']), version)
  assert.match(cradle(['plan', '--help']), /cradle plan/)
  cradle([
    'scan',
    '--offline',
    '--history',
    '--sbom-format',
    'both',
    '--license-policy',
    'license-policy.json',
    '--lang',
    'de',
  ])
  assert.match(readFileSync(join(output, 'report.html'), 'utf8'), /Scanverlauf/)
  const diff = JSON.parse(cradle(['diff', cdx, spdx, '--fail-on', 'any', '--format', 'json']))
  assert.equal(diff.unchanged, 4)
  assert.deepEqual(diff.kinds, [])
  const policy = JSON.parse(
    cradle([
      'licenses',
      '--policy',
      'license-policy.json',
      '--from-sbom',
      spdx,
      '--format',
      'json',
    ]),
  )
  assert.deepEqual(policy.counts, { allowed: 4, blocked: 0, review: 0 })
  assert.equal(JSON.parse(cradle(['history', '--format', 'json'])).scans[0].vulnerabilities, null)
  writeFileSync(join(project, 'deny.json'), JSON.stringify({ deny: ['MIT'] }))
  const check = JSON.parse(
    cradle(
      [
        'check',
        '--from-sbom',
        cdx,
        '--offline',
        '--license-policy',
        'deny.json',
        '--format',
        'json',
      ],
      1,
    ),
  )
  assert.equal(check.status, 'failed')
  assert.equal(check.vulnerabilityStatus, 'skipped')
  assert.equal(check.licenses.counts.blocked, 4)
  cradle(['check', '--offline', '--from-sbom', 'missing.json'], 2)

  // The consumer gets the packed CLI and declarations, with no lab or bundler dependencies.
  const artifacts = join(project, 'dist')
  const analysisPath = join(output, 'build', 'analysis.json')
  const artifactBom = join(output, 'build', 'artifact.cdx.json')
  mkdirSync(artifacts)
  const code = 'globalThis.sample=42;\n//# sourceMappingURL=app.js.map\n'
  writeFileSync(join(artifacts, 'app.js'), code)
  writeFileSync(
    join(artifacts, 'app.js.map'),
    JSON.stringify({
      version: 3,
      file: 'app.js',
      sources: ['../node_modules/debug/index.js'],
      names: [],
      mappings: 'AAAA',
    }),
  )
  const analysis = JSON.parse(
    cradle(['analyze-build', '--production', '--format', 'json', '--sbom-format', 'both']),
  )
  assert.equal(analysis.summary.confirmed, 1)
  assert.deepEqual(analysis, JSON.parse(readFileSync(analysisPath, 'utf8')))
  const verified = JSON.parse(
    cradle(['verify-artifact', '--sbom', artifactBom, '--format', 'json']),
  )
  assert.equal(verified.status, 'match')
  assert.equal(verified.comparison.binding, 'match')
  const compared = JSON.parse(
    cradle(['compare-builds', analysisPath, analysisPath, '--fail-on', 'any', '--format', 'json']),
  )
  assert.deepEqual(compared.kinds, [])
  const quality = JSON.parse(
    cradle(['sbom-quality', artifactBom, '--analysis', analysisPath, '--format', 'json']),
  )
  assert.equal(quality.comparison.covered, 1)
  assert.equal(quality.counts.documented, 1)
  cradle(['scan', '--offline', '--build-analysis', analysisPath, '--sbom-format', 'both'])
  assert.match(readFileSync(join(output, 'report.html'), 'utf8'), /id="build"/)
  writeFileSync(join(artifacts, 'app.js'), code.replace('42', '43'))
  cradle(['verify-artifact'], 1)
  writeFileSync(join(artifacts, 'app.js'), code)

  // Exercise the runtime and the declaration bundle through package exports.
  node([
    '--input-type=module',
    '--eval',
    `
    import assert from 'node:assert/strict'
    import { readFileSync } from 'node:fs'
    import { TOOL_VERSION, readSbom, diffSboms, evaluateLicenses, analyzeBuild,
      analyzeBuildWithSources, parseBuildAnalysis, compareBuilds, verifyArtifact, sbomQuality, resolveNpm } from 'cradle-cli'
    const read = path => readSbom(readFileSync(path,'utf8'),{ path, projectDir:'.' })
    const graph = read(process.argv[1])
    assert.equal(TOOL_VERSION,process.argv[3])
    assert.equal(diffSboms(graph,read(process.argv[2])).unchanged,4)
    assert.equal(evaluateLicenses(graph).counts.allowed,4)
    const snapshot=parseBuildAnalysis(readFileSync(process.argv[4],'utf8'))
    const artifacts=snapshot.artifacts.map(({path})=>({path,content:readFileSync(process.argv[5]+'/'+path)}))
    assert.equal(verifyArtifact(snapshot,artifacts).status,'match')
    assert.deepEqual(compareBuilds(snapshot,snapshot).kinds,[])
    const input={graph:await resolveNpm({projectDir:process.argv[6],includeDev:false}),directory:'dist',artifacts}
    assert.equal(analyzeBuild(input).summary.confirmed,1)
    assert.equal((await analyzeBuildWithSources(input)).summary.confirmed,1)
    assert.equal(sbomQuality(readFileSync(process.argv[1],'utf8'),snapshot).comparison.binding,'match')
  `,
    cdx,
    spdx,
    version,
    analysisPath,
    artifacts,
    project,
  ])
  writeFileSync(
    join(dir, 'consumer.mts'),
    `
    import { analyzeBuild, analyzeBuildWithSources, compareBuilds, parseBuildAnalysis, verifyArtifact,
      sbomQuality, type BuildAnalysis, type BuildInput, type BuildState, type SbomQuality,
      readSbom, diffSboms, evaluateLicenses, failingFindings, buildSarif, planUpgrades, buildHistory, type SbomDiff } from 'cradle-cli'
    const graph = readSbom('{}',{ projectDir:'.',path:'input.json' })
    const result: SbomDiff = diffSboms(graph,graph)
    evaluateLicenses(graph)
    failingFindings([], {severity:'high',kev:true})
    buildHistory([])
    declare const input: BuildInput
    const snapshot: BuildAnalysis = analyzeBuild(input)
    const state: BuildState = snapshot.components[0].state
    const quality: SbomQuality = sbomQuality('{}', snapshot)
    compareBuilds(snapshot, parseBuildAnalysis('{}'))
    verifyArtifact(snapshot, input.artifacts)
    void [result,buildSarif,planUpgrades,state,quality,analyzeBuildWithSources]
  `,
  )
  node([
    join(root, 'node_modules/typescript/bin/tsc'),
    '--strict',
    '--noEmit',
    '--module',
    'NodeNext',
    '--target',
    'ES2023',
    'consumer.mts',
  ])
  console.log(
    `Verified ${name}@${version} · ${pack.files.length} files · ${pack.size} bytes · CLI, ESM and TypeScript`,
  )
} finally {
  rmSync(dir, { recursive: true, force: true })
}
