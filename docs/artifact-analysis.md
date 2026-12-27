# From an installation to an artifact

Use these commands on a project that has already been built. Cradle reads
JSON and local files. It does not import a project, run a bundler, execute a
bundle, resolve URLs over the network or inspect the semantics of functions.

## A release review

Start in the project directory with a local Cradle CLI. The
[prebuilt example](../examples/artifact-analysis/) works without any build
tool or dependency installation.

```sh
cradle analyze-build --artifact dist --sbom-format both --output-dir .cradle/release
cradle verify-artifact --artifact dist --analysis .cradle/release/analysis.json \
  --sbom .cradle/release/artifact.cdx.json
cradle sbom-quality .cradle/release/sbom.spdx.json \
  --analysis .cradle/release/analysis.json --format json
cradle compare-builds previous/analysis.json .cradle/release/analysis.json \
  --fail-on lost,conflict --format html > build-changes.html
```

All four commands accept `--format text` (default), `json`, `markdown`
and `html`. Use `--lang de` or `--lang en` for the report. Machine-readable
states and technical evidence use stable English identifiers.
Exit 0 means the requested checks passed, 1 means a rule failed and
2 indicates an invalid input, option or tool error.

### 1. Measure the files you intend to ship

```sh
cradle analyze-build [project] --artifact dist
```

The project needs a `package.json`. Cradle uses the existing npm, pnpm or
Yarn resolver when there is a supported lockfile. Without one it can still
report declarations and copied packages. A version range alone cannot
identify a delivered version. The default scope includes dev dependencies.
A development dependency can be compiled into production code. Use
`--production` for a narrower inventory or `--workspace <name>` for one
workspace. Select the corresponding artifact directory explicitly. Analyze
each workspace into its own output directory.

Artifact, map, metadata and output paths are relative to the project root.
The default output is `.cradle/build/`. Keep it outside the measured tree.
Preserve separate directories for separate runs. Each run replaces the files
it writes. Older files for formats you no longer request can remain.

| Input | Meaning |
| --- | --- |
| `--artifact <dir>` | The entire local file tree used for verification. Defaults to `dist`. |
| `--metadata <file>` | Repeat for JSON exports. Providing one or more files replaces automatic discovery. |
| `--bundler <name>` | Auto-detect each document by shape, or select `vite`, `esbuild`, `rollup` or `webpack` for all documents. |
| `--map <file>` | Repeat for detached maps, including hidden maps outside the output directory. |
| `--match-sources` | Opt into local, byte-for-byte checks for duplicate npm installations. |
| `--complete-metadata` | Assert one export fully describes the build. Only use this with a complete, unfiltered export for this exact directory. |
| `--sbom-format`, `--spec-version` | Select `cyclonedx`, `spdx` or `both`, and CycloneDX `1.6` or `1.7`. Defaults are CycloneDX 1.6. |
| `--timestamp`, `--serial-number` | Fix the timestamp and resolved BOM UUID URN for reproducible output. The artifact BOM receives a distinct serial. |

Cradle looks for `.vite/manifest.json` or a Vite-shaped `manifest.json`
inside the artifact directory. It checks the project and artifact directory
for `metafile.json`, `meta.json`, `esbuild-meta.json`, `rollup-output.json`,
`rollup.json`, `webpack-stats.json` and `stats.json`. Use explicit paths to
avoid unrelated or stale exports. Inputs must be regular files. The CLI
limits a file to 64 MiB, the artifact tree to 256 MiB, 20,000 entries and
64 levels, and additional metadata and detached maps to 256 MiB in total.
Symlinks in the artifact directory are rejected. The output tree is
fingerprinted in full, including its sidecars and non-code assets.

### 2. Read the observations

`analysis.json` is a schema 1 `cradle-build` document. It records the
project, scope, normalized dependency graph digest, input records, file
paths, sizes, SHA-256 hashes, component observations, issues and counts.
`report.html` presents the same analysis in the existing offline report.
The output table lists package evidence per payload file. It distinguishes
a confirmed occurrence from a build-only contribution in a different
chunk of the same package. A file with no positive attribution may contain
first-party code or unavailable provenance. This view cannot measure the
proportion of bytes explained.

Each installation has a stable reference, its published package identity,
a location when known and three related fields.

- **state** reports the strongest supported milestone, a specific exclusion
  or an unresolved decision.
- **stages** preserves earlier observations, including disputed steps.
- **delivery** answers the narrower question of membership in this artifact
  set. Only `confirmed` and `excluded` settle it. Treat `unknown` as open.

| State | Interpretation |
| --- | --- |
| `DECLARED` | A project or workspace manifest requests the dependency. |
| `RESOLVED` | An installation occurs in the resolved graph. |
| `BUILD_INCLUDED` | The bundler associates a positive contribution with a matching output. Final delivery remains open. |
| `ARTIFACT_CONFIRMED` | A non-disputed map position in a local output or a distributed package manifest with actual code supports this version. |
| `EXCLUDED` | Explicit negative evidence in a closed output inventory supports exclusion from this directory. |
| `UNKNOWN` | The evidence cannot identify a version, conflicts or is insufficient to settle an observed contribution. |

An ordinary lockfile entry can remain `RESOLVED` with `delivery: "unknown"`.
It does not become an exclusion when no map mentions the package.
A zero contribution for one module does not negate another module's
contribution. A package can be external in one output and bundled in
another. A confirmed package may still carry conflicts on other outputs.
Inspect `disputed`, `conflicts`, `uncertainties` and top-level `issues`.

Each observation records its provider, origin, signal, reliability and
explanation. When available, it also records the module and output,
esbuild bytes or the number of mapped positions. Strong, moderate and
weak describe the directness of that observation. They are qualitative
and are never multiplied or converted to probabilities.
A strong declaration establishes what was requested. It provides no
extra confidence that the code shipped.

### 3. Understand each input channel

**Vite.** The [production manifest](https://vite.dev/guide/backend-integration)
connects entries, static and dynamic imports, CSS and assets. For example,
`{"src/main.ts":{"file":"assets/main-A.js","isEntry":true}}` identifies an
output. An entry can re-export another module. A manifest by itself does
not establish which packages supplied emitted code. Supply maps when available.

**esbuild.** Use a JSON [metafile](https://esbuild.github.io/api/#metafile).
Only `outputs[...].inputs[...].bytesInOutput` describes a per-output
contribution. Cradle checks output paths and reported sizes. The top-level
input table alone cannot establish inclusion. An explicit external import
describes that edge only.

**Rollup.** Supply an existing [output export](https://rollupjs.org/plugin-development/#generatebundle)
as `{"output":[...]}`, an array, a single chunk or a file dictionary.
Include `fileName`, `modules` with `renderedLength`, and the imports and
dynamic imports. `moduleIds` and `facadeModuleId` can explain weak evidence.
If a chunk includes its original `code`, its bytes must match the local
output exactly. Rendered length can be measured before later transformations.

**Webpack.** Supply [stats JSON](https://webpack.js.org/api/stats/)
with chunk IDs and files, assets, modules and nested modules. Cradle reads
child compilations and propagates chunk membership into concatenated
modules. Original module size and `usedExports` alone cannot establish
output bytes. A record without chunk IDs can also appear under a parent.
Keep the complete statistics if you intend to assert coverage.

**Source maps.** External linked maps, JSON data URLs, adjacent maps with a
matching `file` and explicitly supplied detached maps are supported. Indexed
maps must embed their sections. Cradle checks source and name indexes,
section boundaries and generated UTF-16 positions in JS or CSS. It ignores
source-list entries without usable positions, end-of-line sentinels and
ambiguous shared sidecars as proof. It never follows a remote URL or
loads a source file by dereferencing a map URL. Counts are positions, not
estimated bytes. An optimized constant can survive without a usable
position. A mapped wrapper may contain only bundler-generated glue.

**Identity.** Exact installation paths take priority. Workspace roots,
npm aliases, scoped names, pnpm virtual-store versions, Webpack paths
and loader prefixes are handled at module level. For a shortened ambiguous
map path, a unique rendered contribution can supply the installation only
for the same output, package and full package-relative file. The report
keeps both identifiers. Otherwise the observation stays unbound.
Logical package-manager locations and substitutions can leave a name-only
inference. It has lower reliability.

With `--match-sources`, a mapped `sourcesContent` entry can also be compared
with the same relative module in all competing npm installations. The
manifests must match the graph and only one complete file may match. An
explicit conflicting path leads to a disputed attribution. Identical,
missing, transformed or unavailable copies supply no such disambiguation.
This opt-in reader requires ordinary local module paths and rejects
symlinks. It checks up to 32 copies of a package, 4,096 files, 4 MiB per
file and 64 MiB overall. It does not store raw sources in the analysis.

**Exclusions.** Without the explicit completeness assertion the inventory
stays open. One suitable metadata export must cover every payload file
without known gaps, errors or contradictions. A Vite manifest alone
cannot close the inventory. A zero-byte or discarded module or an external
edge can justify an exclusion only when all relevant inputs are accounted
for and the package has no surviving contribution. The assertion remains
a trust assumption about the supplied build record. An external package
can still be needed by another deployment unit at runtime.

### 4. Use the SBOM that answers your question

`sbom.cdx.json` and `sbom.spdx.json` describe the resolved inventory in
the selected scope. `artifact.cdx.json` and `artifact.spdx.json` include
only confirmed versions. Each output preserves the product. The confirmed
view keeps graph edges only when both endpoints remain. It does not create
a direct dependency to bridge a removed re-export. An identified package
copied into a distributed `node_modules` tree can appear without a lockfile
entry. Such a package gets no invented graph edge, license or archive hash.
An empty confirmed inventory is possible even for a non-empty program.
Keep the full inventory and analysis with it.

- CycloneDX 1.6 and 1.7 use component `evidence.occurrences` for actual
  locations and `cradle:build:state` and `cradle:build:provenance` properties
  for component decisions. The metadata property `cradle:build:inventory`
  records the inventory scope, resolution digest, artifact hashes and
  `analysisSha256`. The latter binds the full evidence snapshot, including
  detached maps and metadata. Cradle hashes compact UTF-8 JSON with sorted
  object keys and preserved array order. Formatting changes are harmless.
- SPDX 2.3 puts equivalent JSON in namespaced lines of the package
  `comment` fields. Existing Cradle flags remain readable. JSON inside a
  property or comment is a Cradle convention.
- Package checksum fields still refer to the resolved package archives.
  A JS file hash, a source hash and a registry tarball checksum identify
  three different objects.

To attach evidence to a regular inventory and its report, use a matching
lockfile graph, workspace and development scope. Imported SBOMs and
`--workspace all` cannot be combined with `--build-analysis`. Review the
original artifact snapshot separately. The scan checks graph identity
and does not re-read the build directory.

```sh
cradle analyze-build --artifact dist
cradle scan --include-dev --offline --build-analysis .cradle/build/analysis.json
```

A normal scan still includes all components in its selected scope.
Build evidence never creates VEX statements or suppresses findings.

### 5. Verify, compare and gate

`verify-artifact [project]` reads the actual file tree, then checks
both directions against `--analysis` (default
`.cradle/build/analysis.json`). Use `--artifact` again for a non-default
directory. These paths and `--sbom` are relative to the project. Changed
bytes, deletions, additions and snapshots with no payload fail. With an
SBOM, project mismatches, missing confirmed package versions, positively
excluded claims and inconsistent Cradle inventory hashes also fail. The JSON field
`referenceCoverage` describes the saved snapshot even if a file changed. An
external SBOM without a Cradle hash binding is marked `unreported`.
`--strict` additionally fails on unresolved decisions, conflicts, analysis
issues, unverified package claims and SBOM reader notes.

`compare-builds <before.json> <after.json>` compares snapshots.
The `files` array tracks the measured file tree. The `inputs` array tracks
changes to individual evidence sources, including detached maps, metadata,
lockfiles and installed sources when supplied. A metadata file in the
artifact directory can appear in both. The `settings` field records the
directory, method, dependency scope and completeness flag for each run.
The comparison pairs installations by name and location, then pairs a remaining relocation
only if it is unique on both sides. A lost confirmation may mean that a
map disappeared. It is not proof of package removal. Select a gate with
`--fail-on never` (default), `any` or comma-separated values from
`added`, `removed`, `version`, `state`, `confirmed`, `lost`, `conflict`,
`evidence`, `artifact`, `scope`, `project` and `issues`.

`sbom-quality <file>` reviews npm identity coverage, licenses, checksums,
links from the root and documented evidence in CycloneDX or SPDX 2.3 JSON.
With `--analysis <file>` it also checks the product, version coverage,
unconfirmed claims and any recorded Cradle artifact, graph and evidence digests.
Component coverage uses exact published name and version. Two occurrences
of one version count once for coverage. Field counts remain per component.
Use `--strict` to gate an empty inventory, incomplete fields, missing
trace evidence, parser notes or a failed comparison. A complete field
set is no guarantee of authenticity, accuracy or regulatory conformity.

For these last two commands and for `scan --build-analysis`, relative
document paths start at the current working directory.

## Library API

The following example uses the included esbuild sample as the current
working directory. The supplied paths are data. The caller chooses which
files to open. Use the CLI for discovery and directory limits.

```ts
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import {
  analyzeBuild, buildBom, compareBuilds, parseBuildAnalysis,
  resolveNpm, sbomQuality, verifyArtifact, type BuildInput,
} from 'cradle-cli'

const graph = await resolveNpm({ projectDir: process.cwd(), includeDev: true })
const directory = 'output'
const artifacts = await Promise.all((await readdir(directory)).sort().map(async path => ({
  path,
  content: await readFile(join(directory, path)),
})))
const input: BuildInput = {
  graph, directory, artifacts, lockfile: 'package-lock.json',
  metadata: [{
    path: 'metafile.json',
    data: JSON.parse(await readFile('metafile.json', 'utf8')),
  }],
  manifests: [{
    path: 'package.json',
    manifest: JSON.parse(await readFile('package.json', 'utf8')),
  }],
}
const analysis = analyzeBuild(input)
const saved = parseBuildAnalysis(JSON.stringify(analysis))
const verified = verifyArtifact(saved, artifacts)
const changes = compareBuilds(saved, analysis)
const bom = buildBom(graph, {
  timestamp: new Date().toISOString(),
  serialNumber: `urn:uuid:${crypto.randomUUID()}`,
  specVersion: '1.6',
  build: { analysis, confirmedOnly: true },
})
const quality = sbomQuality(JSON.stringify(bom), analysis)
console.log(verified.status, changes.kinds, quality.comparison)
```

`analyzeBuild(input)` is synchronous and uses the supplied bytes only.
`await analyzeBuildWithSources(input)` also reads bounded local sources.
Use project-relative metadata, manifest and detached map paths. Files in
`artifacts` are relative to `directory`. `artifactCoverage(analysis)` returns per-file
component references for programmatic lookup. Use a project graph from one of
the existing resolvers. The optional `method` field selects `combined`
(default), `lockfile`, `metadata` or `sourcemap` for controlled evaluations.
The API returns evidence states in all modes. Prediction rules used for
the experiments are separate from product decisions. `buildSpdx` accepts
the same optional `build` settings as `buildBom`.

## Trust boundaries

Keep a known-good analysis with your release records. Parsing validates
structure and consistency. SHA-256 comparison detects a change since
measurement. Neither authenticates the initial snapshot. A stale map can
still point within a file of the same size, and a malicious supplier can
construct internally consistent false metadata. Avoid modifying a tree
during measurement. Analyze a read-only copy of untrusted artifacts.
Review paths, private package identities and diagnostics before sharing
a report. See the [security notes](../SECURITY.md) and
[experimental limitations](../research/LIMITATIONS.md).
