/**
 * Test the npm archive as a consumer would. The temporary project lives
 * outside this checkout, so imports cannot find local sources or dev dependencies.
 */
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, posix } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const { name, version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const npm = process.env.npm_execpath
assert(npm, 'Run with npm run test:package')
// Keep npm's install prefix and its working directory on the same root.
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'cradle-package-')))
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

// Relative links in the checkout can point at examples and guides that
// npm leaves out. Check the installed files and verify repository links
// against this checkout without contacting GitHub.
function checkDocumentation(files) {
  const missing = []
  const paths = new Set(files.map((file) => file.path))
  for (const path of ['README.md', 'SECURITY.md', 'docs/artifact-analysis.md', 'assets/demo.svg']) {
    assert(paths.has(path), `Missing ${path} from the npm package`)
  }
  for (const path of paths) {
    if (!path.endsWith('.md')) continue
    const text = readFileSync(join(consumer, path), 'utf8')
    assert.equal(text, readFileSync(join(root, path), 'utf8'), path)
    for (const match of text.matchAll(/(?:\]\(|<img\s+src="|^\[[^\]\n]+\]:\s+)([^)\s"]+)/gm)) {
      const target = match[1].split('#')[0]
      if (!target) continue
      const repo = /^https:\/\/github\.com\/P-hinn\/cradle-cli\/(?:blob|tree)\/main\/(.+)$/.exec(
        target,
      )
      if (repo) {
        if (!existsSync(join(root, decodeURIComponent(repo[1]))))
          missing.push(`${path} -> ${target}`)
      } else if (!/^[a-z][a-z0-9+.-]*:/i.test(target)) {
        const local = posix.join(posix.dirname(path), decodeURIComponent(target))
        if (!paths.has(local) || !existsSync(join(consumer, local)))
          missing.push(`${path} -> ${target}`)
      }
    }
  }
  assert.deepEqual(missing, [], 'Broken documentation targets in the installed package')
}

// Compare the actual installation with the same files viewed at two roots.
// npm's command shims are a separate part of the consumer environment.
function checkDeployment() {
  const stage = 'deployment'
  cpSync(join(dir, 'node_modules'), join(dir, stage, 'node_modules'), {
    recursive: true,
    filter: (path) => basename(path) !== '.bin',
  })
  const read = (...path) => JSON.parse(readFileSync(join(dir, ...path), 'utf8'))
  const expected = Object.keys(read('package-lock.json').packages)
    .filter((location) => location.startsWith('node_modules/'))
    .sort()
  assert(expected.includes(`node_modules/${name}`))
  const catalogues = ['spdx-exceptions', 'spdx-license-ids']
  let first
  for (const [index, tree] of [stage, `${stage}/node_modules`].entries()) {
    const output = `.cradle/tree-${index}`
    cradle([
      'analyze-build',
      dir,
      '--artifact',
      tree,
      '--output-dir',
      output,
      '--production',
      '--sbom-format',
      'both',
    ])
    const snapshot = read(output, 'analysis.json')
    const confirmed = snapshot.components.filter((c) => c.delivery === 'confirmed')
    assert.deepEqual(confirmed.map((c) => c.location).sort(), expected)
    const measured = snapshot.artifacts.map((f) => [
      index ? `node_modules/${f.path}` : f.path,
      f.bytes,
      f.sha256,
    ])
    if (first) assert.deepEqual(measured, first)
    first = measured
    for (const id of catalogues) {
      const pkg = confirmed.find((c) => c.name === id)
      assert(pkg, id)
      const entries = pkg.evidence.filter((e) => e.dataEntry)
      assert.deepEqual(
        entries.map((e) => e.module),
        [`${pkg.location}/index.json`],
      )
    }
    for (const format of ['cdx', 'spdx']) {
      const path = `${output}/artifact.${format}.json`
      cradle([
        'verify-artifact',
        dir,
        '--artifact',
        tree,
        '--analysis',
        `${output}/analysis.json`,
        '--sbom',
        path,
        '--require-binding',
        '--require-confirmed',
        `pkg:npm/${name}@${version}`,
      ])
      const bom = read(path)
      const data = (bom.components ?? bom.packages).filter((c) => catalogues.includes(c.name))
      assert.equal(data.length, catalogues.length)
      for (const row of data) {
        const trace =
          format === 'cdx'
            ? row.properties.find((p) => p.name === 'cradle:build:provenance')?.value
            : row.comment
                .split('\n')
                .find((line) => line.startsWith('cradle:build:provenance='))
                ?.slice('cradle:build:provenance='.length)
        assert(
          JSON.parse(trace).evidence.some((e) => e.dataEntry === 'index'),
          row.name,
        )
      }
    }
  }
  console.log(
    `Verified deployment · ${expected.length} packages · ${first.length} files · both roots and SBOMs`,
  )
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
        [
          'package.json',
          'README.md',
          'CHANGELOG.md',
          'SECURITY.md',
          'assets/demo.svg',
          'LICENSE',
          'NOTICE',
          'docs/artifact-analysis.md',
        ].includes(file.path),
      file.path,
    )
  }
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({
      name: 'cradle-smoke-consumer',
      version: '1.0.0',
      private: true,
      type: 'module',
    }),
  )
  node([
    npm,
    'install',
    '--prefix',
    dir,
    '--no-fund',
    '--no-audit',
    '--package-lock',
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
  checkDocumentation(pack.files)
  if (process.platform !== 'win32') {
    assert.equal(execFileSync(bin, ['--version'], { cwd: dir, encoding: 'utf8' }).trim(), version)
  }
  mkdirSync(project)
  checkDeployment()
  for (const file of ['package.json', 'package-lock.json', 'license-policy.json']) {
    copyFileSync(join(root, 'examples/express-service', file), join(project, file))
  }
  assert.equal(cradle(['--version']), version)
  assert.match(cradle(['plan', '--help']), /cradle plan/)
  cradle([
    'scan',
    '--offline',
    '--history',
    '--timestamp',
    '2026-02-14T16:07:08Z',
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
  const range = [
    'history',
    '--project',
    'acme-express-service',
    '--scope',
    'production',
    '--source',
    'lockfile',
    '--format',
    'json',
  ]
  assert.equal(
    JSON.parse(cradle([...range, '--since', '2026-02-14', '--until', '2026-02-14'])).scans.length,
    1,
  )
  assert.equal(JSON.parse(cradle([...range, '--until', '2026-02-13'])).scans.length, 0)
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
  const maps = join(project, 'private-maps')
  mkdirSync(maps)
  const code = 'globalThis.sample=42;\n//# sourceMappingURL=app.js.map\n'
  writeFileSync(join(artifacts, 'app.js'), code)
  writeFileSync(
    join(maps, 'app.js.map'),
    JSON.stringify({
      version: 3,
      file: 'app.js',
      sources: ['../node_modules/debug/index.js'],
      sourcesContent: ['export { default as debug } from "implementation";'],
      names: [],
      mappings: 'AAAA',
    }),
  )
  const analysis = JSON.parse(
    cradle([
      'analyze-build',
      '--production',
      '--map-dir',
      'private-maps',
      '--format',
      'json',
      '--sbom-format',
      'both',
    ]),
  )
  assert.equal(analysis.summary.confirmed, 1)
  const reviewed = JSON.parse(
    cradle([
      'analyze-build',
      '--production',
      '--map-dir',
      'private-maps',
      '--review-reexports',
      '--output-dir',
      '.cradle/reviewed',
      '--format',
      'json',
    ]),
  )
  assert.equal(reviewed.reviewReexports, true)
  assert.equal(reviewed.summary.confirmed, 0)
  assert.deepEqual(
    analysis.artifacts.map((item) => item.path),
    ['app.js'],
  )
  assert(
    analysis.inputs.some(
      (item) => item.path === 'private-maps/app.js.map' && item.artifactPath === 'app.js.map',
    ),
  )
  assert.deepEqual(analysis, JSON.parse(readFileSync(analysisPath, 'utf8')))
  const verified = JSON.parse(
    cradle([
      'verify-artifact',
      '--sbom',
      artifactBom,
      '--require-binding',
      '--require-confirmed',
      'pkg:npm/debug@4.3.7',
      '--format',
      'json',
    ]),
  )
  assert.equal(verified.requirements[0].status, 'met')
  const absent = JSON.parse(
    cradle(['verify-artifact', '--require-excluded', 'pkg:npm/debug@4.3.7', '--format', 'json'], 1),
  )
  assert.equal(absent.requirements[0].status, 'contradicted')
  assert.deepEqual(absent.failures, ['component-requirements'])
  cradle(['verify-artifact', '--require-confirmed', 'pkg:npm/debug'], 2)
  assert.equal(verified.status, 'match')
  assert.equal(verified.comparison.binding, 'match')
  assert.equal(verified.comparison.inventoryMatches, true)
  const compared = JSON.parse(
    cradle(['compare-builds', analysisPath, analysisPath, '--fail-on', 'any', '--format', 'json']),
  )
  assert.deepEqual(compared.kinds, [])
  const fileReview = JSON.parse(
    cradle(
      [
        'compare-builds',
        analysisPath,
        join(output, 'reviewed', 'analysis.json'),
        '--fail-on-output-loss',
        '--format',
        'json',
      ],
      1,
    ),
  )
  assert.equal(fileReview.outputLosses, 1)
  assert.deepEqual(fileReview.files, [])
  assert.deepEqual(fileReview.failures, ['output-loss'])
  const quality = JSON.parse(
    cradle([
      'sbom-quality',
      artifactBom,
      '--analysis',
      analysisPath,
      '--require-binding',
      '--format',
      'json',
    ]),
  )
  assert.equal(quality.comparison.covered, 1)
  assert.equal(quality.comparison.inventoryMatches, true)
  assert.equal(quality.counts.documented, 1)
  cradle(['scan', '--offline', '--build-analysis', analysisPath, '--sbom-format', 'both'])
  for (const suffix of ['cdx', 'spdx']) {
    const result = JSON.parse(
      cradle([
        'sbom-quality',
        join(output, `sbom.${suffix}.json`),
        '--analysis',
        analysisPath,
        '--require-binding',
        '--format',
        'json',
      ]),
    )
    assert.equal(result.comparison.inventoryMatches, true)
  }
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
    import { TOOL_VERSION, npmPurl, exactNpmPurl, readSbom, diffSboms, evaluateLicenses, analyzeBuild,
      analyzeBuildWithSources, parseBuildAnalysis, compareBuilds, verifyArtifact, sbomQuality, resolveNpm } from 'cradle-cli'
    const read = path => readSbom(readFileSync(path,'utf8'),{ path, projectDir:'.' })
    const graph = read(process.argv[1])
    assert.equal(TOOL_VERSION,process.argv[3])
    assert.equal(npmPurl('Legacy','1.2.3'),'pkg:npm/legacy@1.2.3')
    assert.equal(exactNpmPurl('Legacy','1.2.3'),'pkg:npm/Legacy@1.2.3')
    assert.equal(diffSboms(graph,read(process.argv[2])).unchanged,4)
    assert.equal(evaluateLicenses(graph).counts.allowed,4)
    const snapshot=parseBuildAnalysis(readFileSync(process.argv[4],'utf8'))
    const artifacts=snapshot.artifacts.map(({path})=>({path,content:readFileSync(process.argv[5]+'/'+path)}))
    assert.equal(verifyArtifact(snapshot,artifacts).status,'match')
    assert.equal(verifyArtifact(snapshot,artifacts,{requireConfirmed:['pkg:npm/debug@4.3.7']}).requirements[0].status,'met')
    assert.deepEqual(compareBuilds(snapshot,snapshot).kinds,[])
    const input={graph:await resolveNpm({projectDir:process.argv[6],includeDev:false}),directory:'dist',artifacts}
    assert.equal(analyzeBuild(input).summary.confirmed,0)
    const maps=[{path:'private-maps/app.js.map', artifactPath:'app.js.map',content:readFileSync(process.argv[7])}]
    assert.equal(analyzeBuild({...input,maps}).summary.confirmed,1)
    assert.equal(analyzeBuild({...input,maps,reviewReexports:true}).summary.confirmed,0)
    assert.equal((await analyzeBuildWithSources({...input,maps})).summary.confirmed,1)
    assert.equal(sbomQuality(readFileSync(process.argv[1],'utf8'),snapshot).comparison.binding,'match')
  `,
    cdx,
    spdx,
    version,
    analysisPath,
    artifacts,
    project,
    join(maps, 'app.js.map'),
  ])
  writeFileSync(
    join(dir, 'consumer.mts'),
    `
    import { analyzeBuild, analyzeBuildWithSources, compareBuilds, parseBuildAnalysis, verifyArtifact,
      sbomQuality, qualityFailures, type ArtifactRequirements,type ArtifactRequirementResult, type BuildAnalysis, type BuildInput, type BuildState, type BuildOutputChange, type SbomQuality, type DetachedSourceMap,
      exactNpmPurl, readSbom, diffSboms, evaluateLicenses, failingFindings, buildSarif, planUpgrades, buildHistory, type SbomDiff } from 'cradle-cli'
    const graph = readSbom('{}',{ projectDir:'.',path:'input.json' })
    const result: SbomDiff = diffSboms(graph,graph)
    evaluateLicenses(graph)
    failingFindings([], {severity:'high',kev:true})
    buildHistory([])
    exactNpmPurl('Legacy','1.2.3')
    declare const input: BuildInput
    const snapshot: BuildAnalysis = analyzeBuild(input)
    const state: BuildState = snapshot.components[0].state
    const quality: SbomQuality = sbomQuality('{}', snapshot)
    const map: DetachedSourceMap = {path:'private/app.js.map', artifactPath:'app.js.map', content:'{}'}
    analyzeBuild({ ...input, maps:[map], reviewReexports:true })
    qualityFailures(quality, {requireBinding:true})
    ;[quality].map(qualityFailures)
    compareBuilds(snapshot, parseBuildAnalysis('{}'))
    const changes: BuildOutputChange[] | undefined = compareBuilds(snapshot, snapshot).components[0]?.outputChanges
    verifyArtifact(snapshot, input.artifacts)
    const policy:ArtifactRequirements={requireExcluded:['pkg:npm/debug@4.3.7']}
    const results:ArtifactRequirementResult[] | undefined=verifyArtifact(snapshot,input.artifacts,policy).requirements
    void results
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
