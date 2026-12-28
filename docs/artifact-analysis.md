# From an installation to an artifact

Use these commands on a project that has already been built. Cradle reads
JSON and local files. It does not import a project, run a bundler, execute a
bundle, resolve URLs over the network or inspect the semantics of functions.

## A release review

Start in the project directory with a local Cradle CLI. The
[prebuilt example][artifact-example] works without any build
tool or dependency installation. Its artifact directory is `output`. Use
`--artifact output` in the first two commands when running that example.
For the last command, save a prior snapshot as `previous/analysis.json`.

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
| `--map-dir <dir>` | Read a private tree of `.map` files that mirrors the output directory. |
| `--match-sources` | Compare embedded sources and named plugin assets with installed npm, pnpm or Yarn files. |
| `--review-versions` | Require additional evidence for mappings with competing installations. Includes `--match-sources`. |
| `--review-reexports` | Review mapped modules in embedded source text for pure ESM re-exports. |
| `--complete-metadata` | Assert one export fully describes the build. Only use this with a complete, unfiltered export for this exact directory. |
| `--sbom-format`, `--spec-version` | Select `cyclonedx`, `spdx` or `both`, and CycloneDX `1.6` or `1.7`. Defaults are CycloneDX 1.6. |
| `--timestamp`, `--serial-number` | Fix the timestamp and resolved BOM UUID URN for reproducible output. The artifact BOM receives a distinct serial. |

Cradle looks for `.vite/manifest.json` or a Vite-shaped `manifest.json`
inside the artifact directory. It checks the project and artifact directory
for `metafile.json`, `meta.json`, `esbuild-meta.json`, `rollup-output.json`,
`rollup.json`, `webpack-stats.json` and `stats.json`. Use explicit paths to
avoid unrelated or stale exports. Inputs must be regular files. The CLI
limits a file to 64 MiB, the artifact tree to 256 MiB, 20,000 entries
(including the root and subdirectories) and 64 levels. Metadata and
detached maps share a separate 256 MiB limit. The map tree has the same
depth and entry limits. Cradle checks the tree sizes before opening their
payloads, then checks the lengths again while reading. It rejects symlinks
in both trees. It fingerprints all shipped files, including sidecars and
non-code assets. Verification hashes large files in blocks. Analysis
also streams assets such as images and video, retaining code, package
manifests and source maps for interpretation. It can validate a small
[Wasm file](#webassembly) in a shipped package during the initial read
and discard its bytes. The limits apply in both modes.

Build metadata, project files and saved analyses must be UTF-8. Invalid
UTF-8 in emitted JavaScript or CSS prevents source-map and copied-code
attribution for that file. The file's size and digest still participate
in verification. A malformed linked or inline map is reported as
`invalid-map`. Standard Base64 is accepted with or without padding when
the final unused bits are zero. Binary assets are hashed as bytes.

JSON can start with one UTF-8 byte order mark. The marker is included in
the file digest. Properties must be unique within each object. Two `bytesInOutput`
values in one module, even with the same value or an escaped name, stop
analysis of a supplied metafile. A duplicate property in a source map
produces `invalid-map`. Cradle cannot recover duplicate names from objects
that a caller has already parsed.

The CLI hashes the same bytes it uses to resolve the lockfile, interpret
package manifests and parse metadata inside the shipped tree. A second
read cannot silently attach a newer file to an older digest. The reader
also rejects a detected size change and stops at the expected length
plus one byte for buffered inputs. This is a per-file check. Stop writers
or provide a read-only copy of a completed build because different files
can still change between reads. Verification checks the shipped tree.
It does not re-run the build or fetch the original private inputs.

#### Keep source maps private

Suppose CI stores maps under `private-maps/` and only deploys `dist/`.
Keep the paths below those two directories aligned. For example, save
`dist/assets/main.js.map` as `private-maps/assets/main.js.map` and leave
`dist/assets/main.js` unchanged.

```sh
cradle analyze-build --artifact dist --map-dir private-maps --sbom-format both
cradle verify-artifact --artifact dist --sbom .cradle/build/artifact.cdx.json --require-binding
cradle sbom-quality .cradle/build/artifact.spdx.json \
  --analysis .cradle/build/analysis.json --require-binding
```

The directories must be disjoint and inside the project. Only `.map` files
are read from the mirror. An empty mirror, a duplicate logical map path or a
conflict with a shipped map is an input error. A linked map is resolved
where the emitted code expects it. A hidden map without a link needs a
matching `file` field and the adjacent logical name, such as `main.js.map`.
Use `--map` for individual files with other names. A broken or remote link
keeps the affected output unresolved even if there is another nearby map.

The analysis records the physical map path and SHA-256 in `inputs` and the
logical path in `artifactPath`, for example `assets/main.js.map`. Private
maps are absent from `artifacts` and are unnecessary at verification time.
Verification checks the shipped bytes against the saved analysis. To
recheck the maps themselves, analyze again and compare the two snapshots.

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

Keep each bundler export in a separate file. If one JSON document matches
multiple module inventories, automatic detection records each provider
and reports `ambiguous-metadata`. A forced `--bundler` reads only the
selected format. Both modes keep a mixed inventory open, even with
`--complete-metadata`. A `file` field in a nested source map does not
count as another manifest.

Cradle matches output paths against the project and the selected artifact
directory. A relative name that points to two different files stays
unbound. An absolute path or a local `file:` URL must identify a file
under the selected output directory in the current checkout. The shell's
working directory is irrelevant. Ordinary output names are literal,
including `!` and percent escapes. Only Webpack strips the query and
fragment from asset and chunk names when writing files. Source map
links in the generated code follow URL rules separately.

**Vite.** The [production manifest](https://vite.dev/guide/backend-integration)
connects entries, static and dynamic imports, CSS and assets. For example,
`{"src/main.ts":{"file":"assets/main-A.js","isEntry":true}}` identifies an
output. An entry can re-export another module. A manifest by itself does
not establish which packages supplied emitted code. Supply maps when available.
For a separate Wasm resource, keep the manifest record with both `src`
and `file` for [local source matching](#plugin-copies).

**esbuild.** Use a JSON [metafile](https://esbuild.github.io/api/#metafile).
Only `outputs[...].inputs[...].bytesInOutput` describes a per-output
contribution. Cradle checks output paths and reported sizes. If contributions
sum to more than the local file size, the whole record stays unbound,
including any zero contributions. The top-level
input table alone cannot establish inclusion. An external import in an
output describes that edge only. A parsed import might disappear during
tree-shaking. Broken import lists, missing input records, unknown entry
points and missing internal chunk or `cssBundle` references keep the
inventory open.

For a file loader, one input may contribute to a generated JavaScript
reference and a separate Wasm file. Only the separate output is eligible
for [byte comparison](#plugin-copies). A partial byte total on a possible
code resource keeps the inventory open. The JavaScript wrapper can still
carry build evidence of its own.

An imported `.css` file can appear with zero bytes in the JavaScript
output and a positive contribution in a separate stylesheet. A zero in
JavaScript alone cannot prove exclusion, even if the CSS file or its
link is missing. A zero in a different stylesheet cannot fill a gap in
the linked bundle. Keep the whole output tree, including CSS, when
checking `--require-excluded`.

**Rollup.** Supply an existing [output export](https://rollupjs.org/plugin-development/#generatebundle)
as `{"output":[...]}`, an array, a single chunk or a file dictionary.
Include `fileName`, `modules` with `renderedLength`, and the imports and
dynamic imports. `moduleIds` and `facadeModuleId` can explain weak evidence.
If a chunk includes its original `code`, its bytes must match the local
output exactly. Cradle checks local references in `referencedFiles` and
`implicitlyLoadedBefore` as well. Rendered length can be measured before
later transformations. A string `source` on an asset must match its
local bytes. A script, stylesheet or possible binary module emitted as an
asset lacks a chunk module inventory. Cradle reports `opaque-output` and
keeps exclusions open. A source map can still confirm a script or stylesheet.

**Webpack.** Supply [stats JSON](https://webpack.js.org/api/stats/)
with chunk IDs and files, assets, modules and nested modules. Cradle reads
child compilations and propagates chunk membership into concatenated
modules. A direct chunk entry with `codeGenerated: false` supplies only
input evidence. Original module size and `usedExports` alone cannot establish
output bytes. A record without chunk IDs can also appear under a parent.
Export complete statistics to assert coverage. Cradle checks for filters
in child compilations, chunks, nested modules and asset groups. A group
label does not identify a module or an emitted file. If two asset records
disagree about the size of one local file, neither can establish a module
contribution there. The same rule applies to conflicting descriptions of
one output in esbuild or Rollup. An independent map can still confirm it.
An unassociated script, stylesheet or possible binary module also keeps
the inventory open (`opaque-output`). These checks include extensionless
files, `.bin`, `.node`, `.wasm` and renamed assets with a reported code
source. A plugin might copy the implementation of an external import
into a separate file.

Webpack can associate one chunk with several outputs, for example a
script and an extracted stylesheet. A module in that chunk can reach
`BUILD_INCLUDED`. The observation records the verified `candidateArtifacts`
instead of naming one `artifact`. The file table leaves each candidate
unresolved until independent evidence identifies the actual file. A group
of candidates cannot select a version for an ambiguous map. Conflicting
file lists for the same chunk ID, or a missing output in a group, prevent
attribution through that group.

**Source maps.** External linked maps, JSON data URLs, adjacent maps with a
matching `file` and explicitly supplied detached maps are supported. Indexed
maps must embed their sections. Cradle checks source and name indexes,
section boundaries and generated UTF-16 positions in JS or CSS. It ignores
source-list entries without usable positions, end-of-line sentinels and
ambiguous shared sidecars as proof. It never follows a remote URL or
loads a source file by dereferencing a map URL. Counts are positions, not
estimated bytes. An optimized constant can survive without a usable
position. A mapped wrapper may contain only bundler-generated glue.

Cradle looks through trailing comments for the last
[`sourceMappingURL` directive](https://tc39.es/ecma426/#sec-linking-generated-code).
It recognizes JavaScript line and block comments and CSS block comments.
A trailing license notice or `sourceURL` line can follow the directive.
When a footer or competing delimiter makes the link ambiguous, Cradle
checks the comment boundaries. Text inside a template literal or a
documentation example such as `// Example: //# sourceMappingURL=old.map`
does not select that map.
An empty or unavailable link does not fall back to a nearby map. Positions
in the directive or a later notice do not count. This is a conservative
text scan. It cannot resolve every ambiguous string or comment sequence
in JavaScript, or a link followed by additional program statements.

Cradle [prepends a nonempty `sourceRoot`](https://tc39.es/ecma426/#sec-DecodeSourceMapSources)
before normalizing each source. A source beginning with `/` cannot discard
the prefix and select a different installation. Every name in `names`
must be a string. Missing original text and null `sourcesContent` entries
are allowed. An invalid embedded section makes the entire map unusable.
Debugger ignore lists do not remove third-party code from the inventory.

A mapped comment or opening shebang alone cannot confirm a package. For
example, esbuild can produce `before();/*! license */after()` when the
middle module contributes only a notice. Cradle retains the listing and
build evidence. A separate position on the code following the comment
still counts. Review notices and separate license files independently.

The filter scans generated text in order and skips common quoted strings,
CSS URLs, template literals and regular expression literals. It uses
lexical heuristics for slashes and nested delimiters. Unusual syntax,
ambiguous expressions and nesting beyond 128 template substitutions or
control conditions can still lead to missed or misclassified comments.

When a [source map](https://tc39.es/ecma426/#sec-source-map-format)
embeds `sourcesContent`, Cradle also checks the original line and
UTF-16 column. A column at the end of the original line is valid.
A position beyond it or beyond the last line yields
`source-position-mismatch`. That source entry remains listed, all its
positions lose their evidentiary value, and the inventory stays open.
Other source entries and independent build contributions still count.
Missing or null content supplies no extra check. Matching coordinates
alone cannot establish that the text and artifact came from the same build.

**Identity.** Exact installation paths take priority. Workspace roots,
npm aliases, scoped names, pnpm virtual-store versions, Webpack paths
and loader prefixes are handled at module level. For a shortened ambiguous
map path, a unique rendered contribution can supply the installation only
for the same output, package and full package-relative file. The report
keeps both identifiers. Otherwise the observation stays unbound.

An absolute path beneath the selected logical or physical checkout can
identify an exact installation. For another checkout Cradle retains the
suffix beginning at `/node_modules/`. The leading slash indicates that
the original root is unknown. A single package name in such a path cannot
select one of several versions. A nested installation chain can identify
a single matching copy at reduced reliability. After identifying the same
installation, the conflict check compares both spellings of its module path.
It still keeps observations for different outputs separate.


Logical package-manager locations and substitutions can leave a name-only
inference. It has lower reliability. A bare external import carries no
issuer path. Several possible installations or competing workspace aliases
leave it unbound. Within npm workspace manifests Cradle searches the
[parent installation directories](https://nodejs.org/api/modules.html#all-together)
before the project root. With `--workspace` the selected member retains
its own development scope. Development tools of sibling workspaces do
not become declarations of the selected build.

For a registry alias such as `"logger": "npm:debug@4.3.7"`, the resolved
component keeps its published name, version and package URL. Cradle
records the requested name and uses the declaring importer to match
ambiguous logical dependencies. A pnpm store path for a registry release
and a workspace of the same name and version have separate installation
references. Comparing only the purls would merge them.

pnpm can resolve one release against multiple sets of peer dependencies.
For example, the installation directory `react-dom@18.2.0_react@18.3.1`
identifies a different peer selection from `react-dom@18.2.0_react@18.2.0`.
The workspace analysis follows the selected snapshot. A path naming the
other peer selection cannot confirm delivery in this workspace. Truncated
or hashed store paths may remain unresolved. The repository SBOM still
groups the reachable peer snapshots under the published release. Generate
member SBOMs from the lockfile when that distinction matters.

An empty pnpm snapshot records a package with no outgoing dependencies.
A missing snapshot leaves those dependencies unknown. Cradle retains
the resolved package, reports the gap and leaves coverage open.

For pnpm overrides, a `link:` in a dependency snapshot is relative to
the lockfile. A link in an importer is relative to that member. Cradle
follows links to known workspace members and records an unresolved
local link against the requester. A directory on disk alone does not
give Cradle the edges needed to add another workspace to the graph.

An npm or pnpm `file:` dependency can have several install links. A map
can identify either an install link or the recorded local directory.
The link target is checked relative to the declaring manifest. A stale
or conflicting target is reported. The scanner does not load the
referenced implementation. A registry copy and a private copy can have
different licenses even when their names and versions match.

When a pnpm `file:` dependency copies a workspace, the member and the
copy have separate references. For example, a mapping to
`packages/ui/index.js` can identify the workspace while
`node_modules/.pnpm/ui@file+packages+ui/node_modules/ui/index.js`
identifies the installed copy. The graph exposes the source directory
as `localDirectory`. The two installations can share a purl.

pnpm snapshots with a patch hash and Yarn patch resolutions retain the
published package identity for advisory lookup. Cradle records the patch
as an uncertainty in the affected installation's analysis and SBOM
provenance. A patch on a peer does not imply a patch on its parent.
Cradle does not apply the patch or infer whether it fixes a vulnerability.
When an explicitly requested pnpm patch or peer suffix conflicts with
the available snapshot, the dependency remains unresolved.

After updating Cradle, regenerate an analysis when the resolver finds
additional installations or records new alias or peer information. The
graph fingerprint binds those details when attaching an analysis to a
fresh scan. Verifying a previously saved snapshot against the same files
does not require a new dependency resolution.

An unversioned workspace can still own dependencies. A linked npm member
can take its name from an unambiguous installation link. Cradle retains
the member with an unversioned purl, an empty graph version, a null build
version and a resolution note. Its own delivery remains unknown. Versioned
children can still be confirmed and checked for advisories. A missing
member version in the inventory prevents a closed-world exclusion.

With `--match-sources`, a mapped `sourcesContent` entry can also be compared
with the same relative module in every competing release. The reader
uses the recorded npm installations, conventional hoisted or aliased
paths for pnpm and Yarn, and readable physical paths in the project's
`node_modules/.pnpm` store. It does not open Yarn PnP archives or follow
installation symlinks. Missing files, transformed sources or identical
matches in multiple copies leave the version undecided by this check.

Every competing release must have a matching manifest and readable
module. A single matching file can identify an installation. If the
bytes match several files, they can still contradict a path. For example,
when only 2.0.0 and 3.0.0 match, a path selecting 1.0.0 triggers
`source-version-conflict`. This also applies to a path inferred from a
rendered module. Neither matching release wins by default.
Rebuild or restore the original
installation before relying on this evidence. A shortened path and stale
embedded bytes can still mislead a comparison. The check considers up to
32 candidate locations per package, 4,096 files, 4 MiB per file and
64 MiB overall. Analysis files contain digests and paths, never the source
text. When an API client retains a graph after moving its checkout,
`analyzeBuildWithSources` records `installation-unavailable` if a local
comparison needs that directory. The other evidence remains available.

Some bundlers compute paths relative to a checkout link while writing
the physical project path into the map. The CLI recognizes both names
of the same checkout without opening paths from the map. The synchronous
`analyzeBuild` API uses only the supplied project path.

#### Review competing installations

Use `--review-versions` when a path such as `node_modules/lib/index.js`
may have lost its installation prefix during a build or relocation.
Run both analyses against the same checkout and emitted files.

```sh
cradle analyze-build --match-sources --output-dir .cradle/ordinary
cradle analyze-build --review-versions --output-dir .cradle/reviewed
cradle compare-builds .cradle/ordinary/analysis.json .cradle/reviewed/analysis.json
```

The option includes local source and asset comparisons. When the selected
graph contains more than one installation of a package, a mapped path
needs at least one of the following to confirm delivery.

- A complete comparison finds one matching installed file for the
  embedded source, consistent with the selected installation.
- One unambiguous positive module contribution identifies that installation
  in the same output. It must match the published package name and full
  package-relative filename. Workspace paths must match in full. An entry
  in another chunk, a zero-byte contribution or a chunk with several
  possible outputs cannot supply this support.

With an otherwise concrete path and neither form of support, the observation
becomes weak `unbound` evidence. The issue `uncorroborated-version` keeps
the inventory open. The same rule applies when source text or installed
files are missing. An already ambiguous path stays ambiguous. A separate
confirmed module can still establish delivery. A conflicting byte comparison
always takes priority over an inferred path.

This review covers competing installations, including two copies of one
release, within the selected graph. It cannot discover a version missing
from that graph. A Vite manifest alone cannot supply module contributions.
If a map and build export agree on a stale path and that installation has
the same bytes, both can lead to the same wrong answer. Keep trusted records
from the original build. Compare lost confirmations before using this in CI.

The library call is `analyzeBuildWithSources({ ...input, reviewVersions: true })`.
It can be combined with `reviewReexports`. Synchronous `analyzeBuild`
rejects the option because it cannot read local files. The analysis and
both SBOM inventory headers record `reviewVersions: true`. Changing the
setting produces a `scope` change in `compare-builds`.

#### Yarn local packages

When two workspaces request `file:./ui`, the spelling alone cannot
identify either package. Yarn Berry records the issuer in the locator.
Cradle matches the full parent resolution at each step, including the
hash and parent of a nested copy. Each local installation keeps its own
dependency edges, even when another copy has the same name and version.

- A [portal](https://yarnpkg.com/protocol/portal) points directly at a
  package. Cradle reads its in-project manifest for the real name,
  version and license and records the manifest digest. A map can select
  the linked directory. A path shared by several bindings stays ambiguous
  unless the selected workspace narrows it to a single candidate.
- A [link](https://yarnpkg.com/protocol/link) may point to a plain folder.
  Cradle never promotes Yarn's local placeholder to an npm release.
  Required requests without a resolved identity remain visible as gaps.
- A [file directory](https://yarnpkg.com/protocol/file) is copied during
  installation. With the `node-modules` linker, Cradle can also use
  `node_modules/.yarn-state.yml` (format version 1) to verify each
  installation path. It requires the exact lockfile locator, unique slots
  under the expected install name, matching names and locked versions
  in the source and installed manifests, and identical manifest bytes
  across multiple installed copies of the same locator. A verified alias
  takes the name from the installed package. `--match-sources` can compare
  mapped bytes across those verified slots.

The state file is optional. Its format was tested with Yarn 4.5.0. The
reader checks up to 4,096 manifest directories, 4 MiB per file and
64 MiB total including the state file. It skips symbolic links and
never loads `.pnp.cjs`. Unsupported or inconsistent state cannot supply
an installed path. A `file:` entry may then retain an alias as its lockfile
name. A module path through that alias alone cannot confirm the copy.
When the deployment itself includes `node_modules`, Cradle can still
check the shipped package manifest and payload. The name and version
must identify a single candidate. A matching source map path by itself
does not supply the missing package name.

For verified copies the resolved component exposes `localDirectory`,
`localLinks` and the measured `installationFiles`. Their paths and SHA-256
digests appear in `analysis.inputs` under `installation`. They support
the identity of an installation. Delivery still requires an observation
in a measured artifact. A backup of the installation from another build
can be stale, even if the package versions agree.

#### Plugin copies

The same `--match-sources` option can confirm a copied script,
stylesheet or WebAssembly module without a source map. Use the default combined analysis on
the build checkout. Keep the installation and the unmodified export.
For example, a plugin may copy `node_modules/vendor/theme.css` to
`dist/assets/theme.css` while imports of `vendor` remain external.

| Export | Source field for an otherwise opaque output |
| --- | --- |
| Rollup asset | A single `originalFileNames` entry or a matching legacy `originalFileName` |
| Webpack asset without a chunk | `info.sourceFilename` relative to the project root |
| Vite Wasm resource | The manifest key and `src` name the same `.wasm` file. The row has no entry flag set, imports or associated assets |
| esbuild Wasm file loader | The only input is a `.wasm` file. Its byte size, `bytesInOutput`, output size and local length agree. Neither record describes a module with imports, exports or an entry point |

Cradle only considers a literal path under an installation from the
graph. An absolute path must start inside the current checkout. Paths
from another machine, parent traversals, loaders, symlinks, conflicting
source names and empty or comment-only files cannot establish a copy.
The installed manifest must identify one expected package and version.
The source must match the shipped file byte for byte. Rollup and Webpack
can rename a script or stylesheet to an extensionless or binary filename.
Conflicting code types, native `.node` targets and package manifests are
ineligible.
Both checks share the local read limits above. A successful `copied`
observation records the export, `matchedSource`, the output and the hash.
Confirming a copy does not establish a complete module inventory. A
consistent esbuild export can still account for every output independently.

If `asset-source-mismatch` appears, check whether a plugin transformed
the file or the installation changed. For `asset-source-unavailable`,
check the manifest, source file, version and read limits. Restore a
trusted installation from the same build before comparing again. Equal
bytes prove equality of content. The association still depends on the
declared origin and cannot distinguish an incorrectly labelled identical
file. The synchronous API and metadata-only analyses skip this local check.

#### WebAssembly

Cradle checks separate `.wasm` sources up to 4 MiB. A named copy may be
renamed, for example to `static/codec.bin`. An installed source that only
contains a header, imports, data or custom sections cannot establish a
code contribution. Cradle uses Node's
[`WebAssembly.validate`](https://developer.mozilla.org/en-US/docs/WebAssembly/Reference/JavaScript_interface/validate_static)
and looks for a non-empty code section in the
[binary module](https://webassembly.github.io/spec/core/binary/modules.html).
It never instantiates a module or runs its start function. Support for new
Wasm features depends on the host's validator. If validation is disabled
or the module cannot be validated, the local comparison withholds the
confirmation (`asset-source-no-code`).

When the deployment includes `node_modules/pkg/package.json` and
`node_modules/pkg/lib/codec.wasm`, the combined analysis can confirm
the payload directly from those two files. The nearest package must have
its own manifest. A missing nested manifest never transfers credit to
the parent package. This check needs no installation reads. Cradle records
the binary as an asset and does not infer a runtime call, native addon
identity or the contents of inlined and transformed modules.

#### Distributed packages

For an unpacked service that includes production dependencies, inspect
the release directory. You can narrow both commands to `deploy/node_modules`,
`deploy/node_modules/@scope/lib` or a nested installation.

```sh
cradle analyze-build --artifact deploy --production --sbom-format both
cradle verify-artifact --artifact deploy --sbom .cradle/build/artifact.cdx.json --require-binding
```

Use the same root for both commands. The selected directory defines
the snapshot. A narrower check makes no claim about the rest of the
release. Cradle preserves the package chain when the selection starts
inside `node_modules`. Selecting only a library's `lib/` subdirectory
puts its manifest outside the measured tree and cannot confirm the
package by this method. The CLI rejects symlinks, including executable
links in `.bin`. Use the actual, regular-file deployment tree. A filtered
copy and the original installation are different verification targets.

Some packages distribute data rather than executable modules. Cradle
recognizes a limited subset of [Node's entry point rules](https://nodejs.org/api/modules.html#all-together).
It records `dataEntry` on the `copied` evidence in the analysis and in both
SBOM provenance records.

| `dataEntry` | What selected the file |
| --- | --- |
| `exports` | A literal root [package export](https://nodejs.org/api/packages.html#exports) such as `"./ids.json"` or `{".":"./ids.json"}`. An explicit `main` must agree. |
| `main` | A literal JSON path inside the package, for example `"lib/rules.json"`, with no `exports` override. |
| `index` | A root `index.json` without `main`, `exports` or a sibling `index.js`. |

The entry must be present in the measured files and contain a non-empty
JSON object or array of at most 4 MiB in UTF-8. Duplicate keys, malformed
data, conflicting or conditional root targets, `browser` and `module`
overrides, paths crossing a package boundary and unrelated JSON sidecars
cannot establish this evidence. Cradle never loads a path from the
manifest. It compares the entry with paths already enumerated in the tree.
This proves delivery of package data, without claiming that the application
read it.

#### Exclusions

Without the explicit completeness assertion the inventory
stays open. One suitable metadata export must cover every payload file
without known gaps, errors or contradictions. A Vite manifest alone
cannot close the inventory. A zero-byte or discarded module or an external
edge can justify an exclusion only when all relevant inputs are accounted
for and the package has no surviving contribution. A zero-byte record
for `main.js` cannot settle a listing in `lazy.js`. An orphan record
does not settle a second Webpack record for a particular chunk. The assertion remains
a trust assumption about the supplied build record. An external package
can still be needed by another deployment unit at runtime.

If `--complete-metadata` cannot be honored, check `open-inventory` and
the preceding issues. The explanation identifies partial Vite manifests,
filtered Webpack groups, the number of metadata exports or up to three
unverified output paths. An extra file such as a service worker, font or
image can keep an otherwise complete JavaScript export open. Supply the
matching full export or keep the decision open. Removing files from the
measurement would change what the analysis describes.

#### Review pure re-exports

A bundler may emit a CommonJS interoperability helper for an ESM module
whose entire source is `export {default as display} from "presenter"`.
The generated helper can receive both mapped positions and a positive
byte count. The two observations may describe the same transformation.

For a paired review, run both commands against the same immutable output.

```sh
cradle analyze-build --output-dir .cradle/standard
cradle analyze-build --review-reexports --output-dir .cradle/reviewed
cradle compare-builds .cradle/standard/analysis.json .cradle/reviewed/analysis.json
```

The option sets `reviewReexports: true` in the analysis and SBOM inventory.
Changing it counts as a scope change. In the API, use
`analyzeBuild({ ...input, reviewReexports: true })`. It can also be used
with `analyzeBuildWithSources`. It does not enable local source reads.

Cradle checks single or consecutive `export {…} from`, `export * from`
and `export * as name from` statements in `sourcesContent`. It also
recognizes a separate static import followed by a named export, as in
`import item from "catalog-source"; export {item as value};`. Default,
named and namespace imports qualify when every imported binding is
forwarded and every local export comes from an import. A side-effect
import, an unused import, an expression such as `export default item`
or a local implementation keeps the original mapping.

The check accepts
comments, ASCII identifiers and simple quoted specifiers. It inspects
at most 65,536 UTF-16 code units per source, skipping longer inputs.
Missing text, other statements, escaped specifiers and unsupported
syntax keep their ordinary map treatment. This limited check cannot
prove that a module has no effect at runtime.

Recognized positions retain the module path, source digest and count as
weak `facade` evidence. A positive bundler contribution still supports
`BUILD_INCLUDED`. A separate implementation in the same package or
copied code can still confirm it. A forwarding observation alone cannot
justify exclusion. Review the differences before gating a release.
An outdated map that omits an implementation can hide real evidence
in this mode. Keep the original inventory and the maps from the same build.

### 4. Use the SBOM that answers your question

`sbom.cdx.json` and `sbom.spdx.json` describe the resolved inventory in
the selected scope. `artifact.cdx.json` and `artifact.spdx.json` include
only confirmed versions. Each output preserves the product. The confirmed
view keeps graph edges only when both endpoints remain. It does not create
a direct dependency to bridge a removed re-export. An identified package
copied into a distributed `node_modules` tree can appear without a lockfile
entry. Cradle requires a valid package name and version plus JavaScript
or CSS content beyond whitespace, comments and an initial JavaScript
hashbang, a [Wasm module with code](#webassembly) or a
[supported data entry](#distributed-packages). A manifest alone
cannot confirm a package. Payload candidates that all fail these checks
produce `empty-copy`. Presence does not establish execution. Copied
packages without an installation record get no invented graph edge,
license or archive hash.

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

Both CLI inventories also carry `cradle:resolution:notes` when the input
graph has resolution warnings. These describe the source inventory.
They do not add packages to the confirmed subset. `sbom-quality` lists
the warnings independently of the comparison of individual build traces.
The strict quality gate still reports `resolution-notes`.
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

#### Gate one release without requiring every decision to be settled

Both options accept a versioned npm package URL. Repeat either option to
check several releases. Use the published package name for an npm alias.
Quote the selector, including the encoded scope for a scoped package.
Names and scopes are case-sensitive. Use the spelling in the package
manifest. The library function `exactNpmPurl(name, version)` encodes the
scope and preserves the spelling.

```sh
cradle verify-artifact --artifact dist \
  --require-confirmed 'pkg:npm/%40acme/core@2.1.0' \
  --require-excluded 'pkg:npm/legacy-renderer@1.4.3' \
  --format json
```

- `--require-confirmed` needs at least one confirmed installation of
  that exact version. `BUILD_INCLUDED` alone leaves the check unresolved.
- `--require-excluded` needs a closed inventory, at least one matching
  installation and an explicit exclusion for **every** matching copy.
  A same-name record with an unknown version prevents this conclusion.
  An omitted package, manifest or map cannot establish exclusion.
- The flags work without an SBOM. Add `--sbom … --require-binding` to
  check the SBOM too, or `--strict` to gate the rest of the analysis.
  An external import can still be required at runtime even when excluded
  from this artifact.

The top-level `status` describes the file comparison. With these flags
the JSON also includes `requirements`. Each result records the normalized
`purl`, the `expected` decision and a `matches` list with installation
references, locations, versions and states. Exact duplicate requests
are combined. Inspect every result or use the process exit code.

| Requirement status | Meaning |
| --- | --- |
| `met` | The verified tree has the requested evidence. |
| `contradicted` | The evidence establishes the opposite decision. |
| `unresolved` | Available evidence leaves this decision open. |
| `missing` | No matching release or unversioned candidate is recorded. |
| `unverified` | The files changed or the reference has no payload. Matches describe the reference only. |

A non-`met` result adds `component-requirements` to `failures` and exits
with code 1. Contradictory requests for one release, version ranges,
unversioned selectors, qualifiers or subpaths are usage errors (exit 2).
The result describes membership in the measured directory. It cannot
establish whether a package will execute or whether a vulnerability applies.

#### Compare two snapshots

`compare-builds <before.json> <after.json>` compares snapshots.
The `files` array tracks the measured file tree. The `inputs` array tracks
changes to individual evidence sources, including detached maps, metadata,
lockfiles and installed sources when supplied. For mirrored maps,
`beforeArtifactPath` and `afterArtifactPath` record changes to the logical
destination even when the map bytes stay the same. A metadata file in the
artifact directory can appear in both. The `settings` field records the
directory, method, dependency scope and completeness flag for each run.
The comparison pairs installations by name and location, then pairs a remaining relocation
only if it is unique on both sides. A lost confirmation may mean that a
map disappeared. It is not proof of package removal. Select a gate with
`--fail-on never` (default), `any` or comma-separated values from
`added`, `removed`, `version`, `state`, `confirmed`, `lost`, `conflict`,
`evidence`, `artifact`, `scope`, `project` and `issues`.

#### Detect the loss of evidence in one chunk

```sh
cradle compare-builds before/analysis.json after/analysis.json \
  --fail-on lost,conflict --fail-on-output-loss --format json
```

If a package remains confirmed in `lazy.js` while `app.js` loses its
private map, the overall `lost` rule need not fire. `--fail-on-output-loss`
adds `output-loss` to `failures` and exits 1 if any installation loses a
confirmation in a retained file. Neither output needs to have changed
on disk. The change can also reflect a different analysis policy.

The CLI and `compareBuilds` API add `components[].outputChanges` when
attribution changes for an output path present as payload in both
snapshots. Each entry has `path`, `before` and `after`. Values correspond
to `artifactCoverage` and are `confirmed`, `buildOnly`, `unresolved` or
`null` for no observation tied to that installation and file. A missing
observation cannot establish exclusion. A positive `outputLosses` count is
the number of affected installation/file pairs. Its absence means zero.

The comparison uses exact relative paths. For renamed or newly hashed
chunks, inspect the added and removed files or use `--fail-on artifact`.
Cradle does not pair outputs by filename similarity or equal bytes.

#### Review SBOM quality

`sbom-quality <file>` reviews npm identity coverage, licenses, checksums,
links from the root and documented evidence in CycloneDX or SPDX 2.3 JSON.
With `--analysis <file>` it also checks the product, version coverage,
unconfirmed claims and any recorded Cradle artifact, graph and evidence digests.
Component coverage uses exact published name and version. Two occurrences
of one version count once for coverage. Field counts remain per component.

The product's npm URL, when present, must agree with the reported name,
version and any explicit npm scope. Malformed or contradictory identities
stop both review commands with exit 2. A coherent but different product
produces `project-mismatch`. Missing product versions are shown as `?`
in the review title. They cannot establish a match to a release numbered
`0.0.0`. A document declaring both CycloneDX and SPDX is ambiguous.

Use `--strict` to gate an empty inventory, incomplete fields, missing
trace evidence, parser notes or a failed comparison. A complete field
set is no guarantee of authenticity, accuracy or regulatory conformity.

#### Choose how much evidence a gate needs

| Check | Default | With `--require-binding` | With `--strict` |
| --- | --- | --- | --- |
| `verify-artifact` | Check the measured tree and any supplied SBOM against the snapshot. An unbound supplier SBOM is allowed. | Require `--sbom`, a matching Cradle inventory and all associated installation traces. | Also reject unresolved decisions, conflicts, analysis issues, unverified claims and reader notes. |
| `sbom-quality` | Report field counts and optional comparison results. | Require `--analysis`, the same inventory and trace checks, product match, confirmed coverage and no excluded claims. | Gate the field and coverage checks above. |

Use both flags when you need both policies. Missing a required companion
option gives exit 2. A failed gate gives exit 1. In JSON, `comparison.binding`
describes the inventory header. A matching header enables the separate
`comparison.inventoryMatches` check. Cradle compares the expected resolved
or confirmed inventory, dependency scope, installation multiplicity and
per-component trace. For CycloneDX this includes the installation location,
state and reported occurrences. If a component has no recorded locations,
the occurrence list may be omitted or empty. A malformed occurrence list
still fails the binding check. A missing or mismatched binding produces
`build-binding` when required. An inconsistent trace under a matching
header produces `component-provenance` under either gate. A matching header
alone never verifies the component list.

The binding covers build evidence. It does not sign a release or compare
every license, dependency edge or descriptive field. An external SBOM
without a Cradle inventory remains `unreported`. Strict mode by itself
does not require a Cradle header.

For `compare-builds`, `sbom-quality` and `scan --build-analysis`, relative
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

The optional third parameter of `verifyArtifact` is an
`ArtifactRequirements` object. Supply `requireConfirmed` and
`requireExcluded` as arrays of exact npm purls. Test both file equality
and every policy result.

```ts
const verification = verifyArtifact(saved, artifacts, {
  requireConfirmed: ['pkg:npm/%40acme/core@2.1.0'],
})
const passed = verification.status === 'match' &&
  verification.requirements?.every(rule => rule.status === 'met') === true
```

For a private map, pass a `DetachedSourceMap` in `input.maps`, for example
`{ path: 'private-maps/assets/main.js.map', artifactPath: 'assets/main.js.map', content }`.
Paths are normalized before matching. Repeated equivalent file records are
deduplicated. Conflicting records for one origin are rejected. Supply
optional file hashes as 64 lowercase hexadecimal digits. The library's
`qualityFailures(quality, { requireBinding: true })` combines strict field
checks with the binding requirement.

## Trust boundaries

Collect build records, source maps and output files from the same clean build.
For example, a project can generate the same list of identifiers as a data
package. The two imports can produce byte-identical minified scripts, even
when the lockfile contains only one matching package. A previous build's
metadata could still name that package. Cradle does not treat the presence
of a list inside a script as proof of which module supplied it. See the
[controlled experiment][catalogue-experiment] and the rules for
[separately distributed packages](#distributed-packages).

Keep a known-good analysis with your release records. Parsing validates
structure and consistency. SHA-256 comparison detects a change since
measurement. Neither authenticates the initial snapshot. A stale map can
still point within a file of the same size, and a malicious supplier can
construct internally consistent false metadata. Avoid modifying a tree
during measurement. Analyze a read-only copy of untrusted artifacts.
Review paths, private package identities and diagnostics before sharing
a report. See the [security notes](../SECURITY.md) and
[experimental limitations][study-limitations].

[artifact-example]: https://github.com/P-hinn/cradle-cli/tree/main/examples/artifact-analysis
[catalogue-experiment]: https://github.com/P-hinn/cradle-cli/blob/main/research/QA_PAKETBUENDEL.md
[study-limitations]: https://github.com/P-hinn/cradle-cli/blob/main/research/LIMITATIONS.md
