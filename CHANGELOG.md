# Changelog

Notable changes, newest first. Versions follow [semantic versioning](https://semver.org).

## 1.2.0 — 2026-12-28

Cradle 1.2 lets you check which version reached each shipped file. Run
`npx cradle-cli@1.2.0 analyze-build --artifact dist --review-versions`
to check competing installations against local source bytes or module
contributions. Add `--map-dir private-maps` to keep source maps outside
the deployment.

For CI, `verify-artifact --require-confirmed <purl>` checks a specific
release and `compare-builds --fail-on-output-loss` catches a lost
confirmation in one chunk even when another chunk still contains the
package. Review the [artifact analysis guide](https://github.com/P-hinn/cradle-cli/blob/v1.2.0/docs/artifact-analysis.md)
for examples and limits, including stale metadata and identical sources.

### Added

- `compare-builds --fail-on-output-loss` checks retained files individually.
  `compareBuilds` reports attribution changes even when a package remains
  confirmed in another chunk and the shipped bytes are unchanged.
- Select scan history by project, dependency scope, source and date range.
  Deltas include the last comparable online scan before the chosen window.
- `verify-artifact --require-confirmed <purl>` and `--require-excluded <purl>`
  check individual npm releases. The `verifyArtifact` API accepts the same
  requirements as optional lists. File matching remains a separate result.
- `notify --component <purl>` selects one affected package version. An
  unqualified draft lists the choices when an advisory has several matches.
- `analyze-build --map-dir` reads a private mirror of the deployed tree.
  The analysis records each map's path, logical destination and checksum.
  `compare-builds` reports changes to those inputs.
- `analyze-build --review-reexports` treats mappings to pure ESM re-exports
  in embedded sources as possible generated interop code. The optional
  review preserves the evidence and leaves delivery open on that basis alone.
- `analyze-build --review-versions` requires a unique byte match or a
  matching module contribution for mapped sources with competing
  installations. The library option is `analyzeBuildWithSources({ ...input,
  reviewVersions: true })`. The setting travels with snapshots and SBOMs.
- `verify-artifact --sbom … --require-binding` and
  `sbom-quality … --analysis … --require-binding` gate the inventory and
  each installation's provenance against a trusted build analysis. The
  JSON comparison exposes `inventoryMatches` for bound documents.
- Preserve source resolution notes across CLI SBOM conversions, including
  checks with `--require-complete`. Library writers support the optional
  `includeResolutionNotes` setting.
- Include the artifact analysis guide in the npm package for offline use.
- Extend `--match-sources` and `analyzeBuildWithSources` to hoisted and
  aliased pnpm and Yarn releases and local pnpm store directories.
- Confirm byte-identical plugin copies without maps when Rollup or
  Webpack names a single source and `--match-sources` verifies its
  installation, package identity and file digest. Follow renamed scripts,
  stylesheets and Wasm resources, including separate Wasm outputs from
  Vite and esbuild. Check Wasm payloads in shipped `node_modules` trees
  directly, without running any module.
- Identify distributed packages that provide JSON data through a literal
  root export, `main` or a default `index.json`. Record the selection in
  `dataEntry` in the analysis and both SBOM formats.

### Fixed

- Detect a conflicting mapped or inferred version when embedded bytes
  match several other installations and none of them is the selected
  release. Keep positive build contributions separate from delivery.
- Include the security guide and demo image in the npm package. Check
  links in installed Markdown files and point repository examples and
  research references to GitHub.
- Check the recorded demo against the package version without writing
  files. Synchronize full action tags when moving from a local prerelease
  to a stable version, and detect missing pins before updating files.

- Reject malformed CycloneDX occurrence lists when checking an inventory
  binding, including on components without confirmed locations.
- Write schema-valid CycloneDX 1.6 for mixed license lists and keep
  their SPDX expressions on re-import. `toCycloneDx` accepts an optional
  target version. Retain free-text license names on SPDX products and
  avoid nesting the same expression on every conversion.
- Reject conflicting license fields within a single supplier entry.
  Preserve unfamiliar license identifiers as text on export.
- Include optional dependency changes in `diff --fail-on relationship`
  and `scan --compare`, including changes limited to some installations of
  the same release. Preserve optional scope when converting a flat
  CycloneDX inventory to SPDX without inventing a dependency edge.
- Preserve the nested installation path when `--artifact` selects
  `node_modules` or a package directory within it. Keep the required
  manifest inside the verification boundary.
- Handle npm installation prefixes through known checkout links. Reject
  conflicting records for the same location and report a workspace link
  whose target is absent from the lockfile.
- Resolve Yarn Berry local requests in the issuing workspace or package.
  Read portal manifests, retain separate copies with the same version
  and avoid reporting `0.0.0-use.local` as a release. Check local directory
  copies against Yarn's installation state and the source and installed
  manifests before assigning physical slots or expanding an alias.
- Keep exclusions open for unaccounted binary and extensionless resources.
  Bind loader copy claims in saved analyses to the original output record.
- Reject duplicate JSON property names in input text, including escaped
  variants. A second value could otherwise change an artifact decision.
  Ignore upgrade targets with an invalid npm deprecation field.
- Detect conflicting Cradle scope and package properties on SBOM import.
  Read SPDX flags on separate comment lines, including CRLF, and preserve
  multi-valued CycloneDX development edges.
- Avoid selecting the root installation from an absolute path on another
  build machine. Keep unique nested chains as lower-confidence evidence.
  Check conflicting contributions after identifying the installation.
- Refuse corrupted inline maps and invalid UTF-8 in text inputs and network
  responses. Preserve binary measurements. Support padded and unpadded
  Base64 and recognize a leading byte order mark in JSON and Yarn lockfiles.
- Preserve case-sensitive npm release identities across SBOMs, VEX and
  artifact requirements. Reject conflicting npm product identities, mixed
  document formats and invalid or ambiguous references before lookup.
  Use `exactNpmPurl` for the spelling recorded in the inventory. The v1
  `npmPurl` helper retains its lowercase behavior.
- Keep missing product versions distinct from explicit `0.0.0` releases
  through export, import and build checks. The graph API marks its
  existing fallback with `root.versionMissing`.
- Keep descriptive application names and version labels in both SBOM
  formats without assigning an invalid npm URL. Reject unrepresentable
  dependency identities before writing a report.
- Scope optional, development and required relationships to the selected
  workspace. Preserve optional edges across CycloneDX and SPDX round
  trips, including shared releases with several declaring members.
- Mark skipped vulnerability checks as unassessed in the readiness report.
  Distinguish missing coverage from a clean lookup and use the same project,
  scope and severity rules as `check` when describing accepted findings.
- Reject empty positional arguments, paths and workspace names. An empty
  shell variable could previously select the working directory or write
  reports to the project root.
- Validate saved history before replacing a report, reject impossible
  calendar dates and omit private extension fields from history exports.
- Select workspace graphs before OSV and prioritization requests. Reuse
  the graph index across member reports, query shared releases once and
  reject ambiguous workspace names before writing any member report.
- Validate every selected workspace's configuration and baseline before
  replacing reports. Reuse the repository policy and selected lockfile.
- Bind recorded digests to the lockfile, workspace, manifest and metadata
  bytes actually analyzed. Refuse conflicting local export contents and
  avoid following a replaced final symlink where supported.
- Require an exclusion to account for every relevant output. A zero in
  one file cannot settle another file's Rollup or source-map entry.
- Distinguish Webpack chunk membership from individual file evidence.
  Record `candidateArtifacts` for multi-file chunks and avoid using the
  group to infer a specific installation from an ambiguous map.
- Keep incomplete import lists, hidden Webpack modules, malformed records
  and conflicting output descriptions from supporting exclusions.
  Explain partial exports and name uncovered files in `open-inventory`.
- Report overlapping module inventories in a single document and retain
  contradictory observations during automatic detection. Keep exclusions
  open for opaque JavaScript or CSS assets in Rollup and Webpack exports.
- Match output files independently of the caller's working directory.
  Preserve literal filenames with special characters and handle Webpack
  query and fragment suffixes when looking up emitted files.
- Check conflicting digests consistently for output directories with and
  without trailing separators, including existing API snapshots.
- Avoid exceeding the JavaScript argument limit when comparing large
  groups of releases or resolving an alias with many possible targets.
- Reject inconsistent evidence in saved analyses, including exclusions
  without an eligible metadata export and observations from absent providers.
- Keep local source matching optional when an API caller no longer has
  the checkout. Preserve other evidence.
- Ignore empty and comment-only files when identifying copied packages.
  Reject encoded absolute map links and conflicting file digests across
  evidence providers.
- Withhold confirmations from source entries whose original positions
  fall outside `sourcesContent`. Keep independent evidence in the same map.
- Preserve VEX statement order within each file and give the workspace
  decision precedence. Warn when an existing CSAF file was left untouched.
- Check saved findings before drafting notifications or recording VEX.
  Escape package and advisory text in Markdown drafts.
- Apply `check --sort exploit` in each output format. Include signals and
  feed warnings in the PR comment before limiting it to ten new findings.
- Preserve fractional EPSS thresholds in terminal and pull request messages.
  Show small nonzero scores accurately in terminal, HTML and SARIF reports.
- Scope OSV scores to the npm package and applicable version branches.
  Skip fixes still covered by another range or listed as affected in
  the same advisory. Preserve the finding when no candidate remains.
  Ignore invalid hints and downgrades in upgrade recommendations. Reject
  malformed CVSS vectors, invalid advisory details and inconsistent feed
  counts. Refetch damaged cache entries.
- Reject impossible support dates. Check populated SBOM fields, timestamps,
  SHA-512 digest shape and dependency references in the BSI profile.
- Report incomplete maintenance checks when npm metadata is unavailable.
  Keep local, aliased and patched resolutions out of install commands.
- Compare the distribution of checksums, license declarations and
  relationships across copies of a package even if aggregate sets match.
  Distinct combinations are recorded in the optional `variants` field.
- Show license gate failures in terminal output during offline checks and
  when vulnerability thresholds also fail.
- Replace cache files atomically. Skip linked project cache directories
  and linked cache buckets.
- Check all planned report destinations before replacing the first file.
  A directory or dangling link at a later destination no longer leaves
  partially refreshed SBOMs and history.
- Apply the same default directory checks to `plan`, `history`, `notify`
  and `suppress`. Protect reserved input paths from Markdown output even
  when the input file does not exist yet.
- Keep conflicting workspace aliases, unresolved required dependencies,
  ambiguous external imports and impossible esbuild totals from justifying
  exclusions. Distinguish Webpack chunk listings from generated code.
- Check esbuild input, entry point and CSS bundle references. A stylesheet
  with zero bytes in a JavaScript importer can still ship in a CSS file.
  Keep its status open when the relevant CSS contribution is missing.
- Resolve map links before trailing license comments and JavaScript
  `sourceURL` lines. Keep broken links from selecting stale sidecars and
  ignore directive examples embedded in other comments or templates.
  Exclude the trailer from mapped output positions.
- Keep mappings to license notices, inline comments and shebangs as
  weak evidence when no generated code position supports the module.
  Apply nonempty `sourceRoot` prefixes before resolving source paths.
  Check symbol names and embedded section fields before attribution.
- Resolve npm shrinkwrap precedence, installed root peers and nested workspace
  installations. Anchor transitive SARIF results to the detected lockfile.
  Report missing required npm edges. Omit sibling development declarations
  from workspace build analysis.
- Preserve workspace dependency paths when npm omits a linked name or a
  member lacks a version. Skip advisory lookup for unversioned members
  across npm, pnpm and Yarn. Preserve them in both SBOM formats.
- Resolve pnpm and Yarn Classic registry aliases under the published
  identity. Match local npm and pnpm file links relative to each importer.
  Distinguish pnpm workspaces from registry copies of the same release.
- Follow pnpm peer snapshots before merging releases in the SBOM. Keep
  their edges scoped to the selected workspace and match virtual store
  paths against the selected peer installations.
- Read licenses from the selected pnpm peer installations. Missing or
  contradictory declarations keep the shared release under review.
  Preserve observed terms through CycloneDX, SPDX and policy reports so
  `unknown: warn` cannot hide a blocked license on a selected copy.
- Resolve transitive pnpm `link:` overrides and report missing link targets.
  Keep `file:` copies distinct from workspaces at the same source path.
  Identify pnpm patches, reject mismatched snapshot suffixes and include
  patch notices in the affected packages' build provenance.
- Report missing required pnpm and Yarn dependencies in the affected
  scopes. Honor Yarn optional dependencies and keep development-only
  notices out of production checks. Include the requester in diagnostics
  for missing edges when running `check --require-complete`.
- Distinguish a missing pnpm dependency snapshot from an empty one.
  Identify invalid pnpm and Yarn Berry records in parser errors, and
  reject unsupported pnpm lockfile versions with misleading prefixes.
- Keep pnpm directory lookups inside the checkout. Avoid taking a license
  from a different installation with the same name and version.
- Check map destinations, generated positions, conflicting file records
  and snapshot decisions. Recognize trailing map links on minified lines.
  Resolve project-relative paths across a linked checkout and its real
  directory. Report conflicts between a mapped file and embedded bytes.
- Preserve distinct root, tool and component references. Reject malformed
  digest values and count nested CycloneDX evidence in SBOM quality checks.
- Respect OpenVEX product identifiers, subcomponent scope and calendar
  expiration. Escape profile details in Markdown and workflow annotations.
- Protect project inputs and measured trees from overlapping output paths.
  Replace reports individually without truncating older hard-linked files.

### Performance

- Read workspace manifests with bounded concurrency while preserving
  their order. Reuse a single capture for pnpm importers and directory
  dependencies at equivalent paths. An installed copy can still supply
  a different license from its source directory.

- Index versions on demand for repeated pnpm store paths and avoid
  splitting the full module path on each installation lookup.
- Avoid rescanning every assigned SPDXID suffix for repeated installations.
  Preserve the exporter’s ID order when names and version suffixes collide.
  Allocate package IDs and index development edges in the same pass.
- Keep bounded file reads busy across large directories and drain in-flight
  work after a failure. Parse scan dates once when sorting history.
- Limit directory enumeration and check both size budgets before reading
  build outputs. Read sibling directories and explicit maps with bounded
  concurrency. Preserve deterministic file order and reuse shared inputs.
- Read generated text one line at a time during map validation and
  index embedded source lengths only as needed.
- Share one registry lookup per installed version and one publication
  history per direct package name. Cache only the selected maintenance
  facts and refresh them on the next UTC day.
- Index detached maps and OpenVEX statements, decode dense mappings with
  less repeated work and build dependency paths only for findings.
  Compute each sort key once for packages with many mapped modules.
- Stream large assets and file verification in blocks, bound concurrent
  reads and reuse parsed SBOM documents. No new runtime dependencies.
- Read local licenses only for packages reached by a pnpm or Yarn scan.

## 1.1.0 — 2026-12-27

Cradle 1.1 traces npm package versions into the files you ship. In a project
with an existing build, run `npx cradle-cli@1.1.0 analyze-build --artifact dist --sbom-format both`
and open `.cradle/build/report.html`. Missing evidence leaves delivery open.

### Added

- `analyze-build` reads local Vite, esbuild, Rollup and Webpack exports,
  source maps, lockfiles, manifests and distributed files. The offline
  report and JSON snapshot retain observations, conflicts and uncertainty
  for each installation. Optional `--match-sources` compares duplicate npm
  installations with embedded source bytes.
- `verify-artifact` checks the complete file set and optional SBOM binding.
  `compare-builds` gates selected changes to files, versions and supporting
  evidence. `sbom-quality` reports field coverage, graph connections and
  coverage of confirmed package versions.
- Two SBOM views distinguish resolved packages from confirmed occurrences.
  CycloneDX 1.6/1.7 and SPDX 2.3 carry build provenance when requested.
  `scan --build-analysis` attaches a matching analysis without filtering
  existing vulnerability or compliance checks.
- Typed ESM exports for analysis, snapshot parsing, verification, comparison
  and SBOM quality. The existing public signatures continue to work.
- A [prebuilt example](https://github.com/P-hinn/cradle-cli/tree/v1.1.0/examples/artifact-analysis), an
  [analysis guide](https://github.com/P-hinn/cradle-cli/blob/v1.1.0/docs/artifact-analysis.md) and a separate, reproducible
  [experimental study](https://github.com/P-hinn/cradle-cli/blob/v1.1.0/research/RESULTS.md). No runtime dependencies added.

### Fixed

- Installed license lookup rejects package manifests reached through
  symlinks outside the selected project.
- SPDX input preserves existing Cradle dependency flags when a separate
  line in a package comment records build provenance.

## 1.0.0 — 2026-12-26

Cradle 1.0 adds four commands for reviewing a release. Start with
`npx cradle-cli scan --plan --history --sbom-format both` and open
`.cradle/report.html`.

### Added

- **`plan`** groups active findings, checks candidate versions against OSV
  and verifies published, non-deprecated npm targets before suggesting an
  exact install command. It identifies parents for transitive updates, retains
  rejected candidates and never changes the project. `scan --plan` saves
  `plan.json`.
- **`diff`** compares CycloneDX and SPDX 2.3 inventories offline. Gate selected
  additions, removals, version changes, downgrades, license changes, checksum
  changes and dependency relationships. `scan --compare` adds a release diff
  to the report.
- **`licenses`** reviews dependency declarations offline. JSON policies support
  SPDX alternatives, conjunctions, exceptions and explicit handling of missing
  data. `check --license-policy` enforces them even offline. The matching
  `scan` option adds the report section and `licenses.json`.
- **`history`** reads local aggregate snapshots saved with `scan --history`.
  The report shows the last 12 comparable scans and marks offline gaps.
- **Yarn Classic and Berry workspaces** join npm and pnpm. The HTML report
  links packages to their parents and dependencies, with English and German
  navigation. Finding details remain available without JavaScript.
- **CI and library support** adds `--require-complete`, `--comment-file`,
  expanded GitHub Action inputs, ESM exports and TypeScript declarations for
  the new operations. Releases include CycloneDX and SPDX for both production
  and development-inclusive inventories.

### Fixed

- OSV lookups follow per-package pagination and reject malformed or partial
  responses. Workspace checks retain KEV and EPSS data and use the correct
  manifest for annotations.
- The GitHub Action preserves the policy exit code under Bash error handling
  so it can upload evidence and update the PR before failing the job.
- The release workflow installs and exercises the npm archive as a separate
  consumer and compares both SBOM formats before publication. Updated runtime
  and development dependencies without adding a direct runtime dependency.

### Upgrading from 0.4

- The minimum Node.js version stays at 22.9. Existing schema 1 baselines for
  the same project and scope still work. Use separate output directories for
  production and development-inclusive baselines.
- Production scans now exclude workspace development tools. Compare the
  inventory with the last shipped release before updating accepted findings.
- Invalid or mismatched baselines, conflicting SBOM identities and an
  unavailable feed required for a new finding's explicit KEV or EPSS gate
  now cause exit 2. Without a required feed, enrichment remains optional.
- Use `--sbom-format both` for SPDX alongside the CycloneDX BSI profile.
  Re-scanning a supplied file must preserve the original. Select a separate
  `--output-dir` if an output filename would collide.
- In offline checks, `vulnerabilityStatus` is `skipped`. A blocked license can
  still set overall `status` to `failed` and produce exit 1.

## 0.4.0 — 2026-12-26

- Added `check --format json` for CI consumers, including the baseline diff and
  the thresholds responsible for each failure.
- Offline checks explicitly report a skipped lookup. Combining `--baseline`
  with `--offline` or `--no-baseline` now exits 2 before writing the file.

## 0.3.0 — 2026-10-07

Two additions, both about the inputs a gate is allowed to have. `--from-sbom`
lets `check` and `scan` read the dependency graph from a CycloneDX document
rather than a lockfile, which is the only description a shipped product or a
supplier's component usually has. And the gate can now fail on active
exploitation — KEV, EPSS — not only on a CVSS score. Nothing changes for an
existing invocation: both are opt-in flags.

### Added

- **`--from-sbom <file>`: check a CycloneDX document instead of a lockfile.**
  A lockfile describes what the repository resolves today. A product that has
  shipped has a frozen tree, and the SBOM in its technical documentation is what
  was placed on the market — the thing the support period obliges someone to keep
  watching. A supplier's SBOM is often the only description of their component
  that exists. Neither has a lockfile to read.

  The graph is the same shape a lockfile produces, so findings, VEX, the baseline
  and the report work on it unchanged. `scan` takes the flag too, which doubles
  as a converter from CycloneDX to SPDX.

  What a supplied document cannot support is reported rather than guessed:
  a component from another ecosystem, or one with no package URL, becomes a
  resolution note with advice specific to which of the two it is. Output says
  `from <file>` where it would otherwise name a package manager, and the Article
  14 draft says *read from the supplied software bill of materials* rather than
  *resolved from the npm lockfile* — a false provenance sentence in a regulatory
  document is not a detail. The purl is rebuilt from name and version rather than
  trusted, since every later advisory match depends on it.

- **The gate can fail on active exploitation, not only on severity.**
  `--fail-on-kev` fails on anything in CISA's Known Exploited Vulnerabilities
  catalogue whatever its score, and `--fail-on-epss <0-1>` on an exploitation
  probability. Both are additive to `--fail-on`, so a finding fails on any
  threshold it crosses and the output names which one — a KEV hit is an upgrade
  today, a severity hit may be a decision to record. `--fail-on never
  --fail-on-kev` is the gate that reacts to nothing else.

  The signals were already fetched, shown and sortable; what was missing was the
  ability to *stop a build* on the one that Article 14's 24-hour clock actually
  starts on. The README keeps its warning that EPSS re-scores daily, now scoped
  to the flag it applies to: KEV only grows, EPSS can turn a passing build red
  overnight.

  Asking to gate on a signal that `--offline` or `--no-priority` switches off is
  refused with exit 2. A gate that cannot see would otherwise report a clean run
  rather than an unanswerable one.

## 0.2.0 — 2026-09-27

Four areas: the repository's own CI and release integrity, robustness of the
lockfile parsers under real input, the exports and profiles German and EU teams
are asked for, and a translated report. Nothing here changes the default output
of `cradle scan` except two additional SBOM fields and a resolution-notes section
that is absent for an ordinary project.

### Added

- **Continuous integration.** `.github/workflows/ci.yml` runs the full gate —
  lint, typecheck, test, build — on Node 22 and 24 across Linux, macOS and
  Windows, then runs the freshly built CLI against `examples/express-service`
  from its lockfile with `--offline` and asserts both sides of the exit-code
  contract: `0` for a clean run and `2` for a path that cannot be read. Six
  matrix combinations rather than a sample, because the lockfile parsers join
  paths and a separator bug that only shows on Windows is the one that reaches a
  user before it reaches us.
- **CodeQL** with the `security-extended` query pack, and **OpenSSF Scorecard**
  publishing its result so the badge is verifiable by someone who does not trust
  the badge. Both have a badge in the README.
- **Dependabot** for npm and the workflow actions, weekly and grouped. The
  example project is deliberately excluded: it is pinned to dated dependencies
  so that it produces findings, and updating it would defeat it.
- **`CONTRIBUTING.md`**, **`CODE_OF_CONDUCT.md`** (Contributor Covenant 2.1),
  issue templates for bugs, features and **false-positive findings** — the last
  asking for the package manager, lockfile version and advisory ID, without
  which a false positive cannot be reproduced — and a pull-request template.

- **A lockfile corpus** under `test/corpus/`: real lockfiles at real size from a
  Next.js app, a Nuxt app, an Angular CLI app, a four-package pnpm workspace and
  a Yarn Berry project — between 184 and 1088 components each. Every entry is
  held to the same invariants, so adding one costs a table row: the scan
  completes, the component count equals an **independent count of the lockfile**
  derived from that format's own rules, every component has a purl, every
  dependency edge points at a `bom-ref` that exists, every component is reachable
  from the root, and the SBOM validates against both vendored CycloneDX schemas.
  A committed component count catches a parser change that quietly drops a shape
  while satisfying every other invariant.

- **Resolution notes.** A lockfile carries shapes an SBOM cannot state exactly —
  a package installed under an alias, built from a git commit, vendored from a
  directory, patched by the package manager, or declared and then absent. cradle
  now reports each one instead of dropping it: in the console, in `findings.json`
  so a machine sees the same caveats a human does, and in the report as its own
  section ahead of the component table. An ordinary project gets no notes at all,
  so their presence means something. The rule is not "handle everything", it is
  **never skip anything in silence** — a dropped dependency leaves a component
  count that still looks complete.

- **`.cradle/vex.json` is validated against the official OpenVEX JSON Schema**,
  vendored under `schema/` alongside the CycloneDX ones. Every justification the
  standard defines, multi-statement documents and the bytes `serializeDocument`
  actually writes are all covered.
- **A fuzz fixture for the report** — 30 payloads and 9 hostile URLs driven through
  every text-bearing field at once: script and attribute breakouts, unclosed tags,
  comment and style breakouts, `javascript:`/`data:`/`vbscript:` schemes, and the
  Unicode cases an angle-bracket escaper misses (U+2028/U+2029 line separators,
  bidirectional overrides, zero-width characters, fullwidth homoglyphs, an
  ideographic space, a BOM, astral-plane characters). Each payload is named, so a
  failure says which technique got through. Nothing executable survives, nothing
  is silently dropped, and the embedded JSON stays parseable.

- **`--workspace <name|all>` for monorepos.** One report per deliverable, written
  into that package's own directory so it sits with the code it describes. The
  package becomes the product, only its own dependencies appear, and the route
  starts where a team can act on it: `@acme/api › fastify › find-my-way` rather
  than `acme-monorepo › @acme/api › fastify › find-my-way`.

  The per-package graph is **sliced out of the repository-wide one**, never
  resolved separately. A monorepo has one lockfile and therefore one resolution; a
  package resolved on its own could pick different versions, and two cradle
  reports about the same code that disagree are worse than one. That also means
  one OSV query for the whole repository rather than one per package.

  VEX statements are read from the repository root **and** the package, the package
  winning a conflict — reading only the package's own file would re-report findings
  the team had already ruled on. `--workspace all` refuses `--output-dir`, which
  would quietly make every package overwrite the last.

  `cradle check --workspace <name>` gates a single package, with its baseline in
  that package's directory, so a sibling's backlog no longer reddens your gate.
  `check --workspace all` is deliberately refused: a gate has one exit code and one
  pull-request comment, and neither can honestly speak for several packages. Run
  one check per package.

- **`--timestamp <iso>` and `--serial-number <urn>` for reproducible builds.** Two
  runs over the same lockfile with the same values produce byte-identical
  `sbom.cdx.json`, `findings.json` **and** `report.html`. Both defaults stay as they
  were — a report should say when it was made, and a fresh serial number is what
  lets a reader tell two BOMs apart — so these override rather than replace them.

  Neither value is passed through unchecked. A timestamp is normalised to ISO UTC,
  because `2026-09-26T14:00:00+02:00` and `2026-09-26T12:00:00Z` are the same
  instant and reproducibility would be a lie if the spelling leaked into the
  output; an unparseable one is an error, since `new Date('2026')` would otherwise
  be accepted as midnight on New Year in the field an auditor reads as "when was
  this scanned". A serial number must be the UUID URN CycloneDX requires.
  `--serial-number` refuses `--workspace all`, because one serial number across
  several packages would produce several documents claiming to be the same
  document.

- **`--profile bsi-tr-03183`**, on both `scan` and `check`: the SBOM checked field
  by field against **BSI TR-03183-2 version 2.1.0 (2025-08-20)**, the German
  Federal Office for Information Security's SBOM guideline. Eighteen data fields
  from §4, §5.2.1–§5.2.4 and §6.1, each citing the section it comes from and the
  place the guideline's own mapping table puts it in CycloneDX 1.6. It appears as
  its own report section and in `check --format github` (as notices) and
  `--format markdown` (as a collapsed table).

  It never changes the exit code. Several fields the guideline requires are
  statements about your delivery — whether the shipped artefact is executable, an
  archive, a structured file — and cradle will not guess them; a build that is
  permanently red gets switched off. Those come back `not assessable` with the
  reason, as does the component creator, which a lockfile simply does not record.
  The verdict it is willing to give is "no required field is open", never
  "compliant".

  Two fields moved from unreachable to reachable: `metadata.manufacturer` is now
  written from `contactEmail` in `.cradle/config.json` (§5.2.1), and
  `bsi:component:filename` is derived from the resolved tarball URL (§5.2.2).

- **`--sbom-format cyclonedx|spdx|both`** — SPDX 2.3 JSON as `sbom.spdx.json`,
  from the same graph, with the same timestamp and the CycloneDX serial number in
  its document namespace, so the two are visibly one scan. Validated against the
  official SPDX 2.3 schema. Unknown fields say `NOASSERTION` and `filesAnalyzed`
  is `false`, both honestly: cradle reads a lockfile and never the files inside a
  package. A licence it could not map onto SPDX is `NOASSERTION` rather than an
  invented `LicenseRef`.
- **`--vex-format openvex|csaf|both`** — CSAF 2.0 in the VEX profile as
  `vex.csaf.json`, from the same suppressions that produce `vex.json`; a second
  rendering of one decision, never a second decision. The mapping is lossless
  where it matters: CSAF's `flags[].label` enumerates exactly the five
  justifications OpenVEX defines. Validated against the official CSAF schema, with
  FIRST's CVSS schemas vendored alongside it so no test reaches the network.

  With nothing suppressed, **no file is written**. The CSAF schema requires at
  least one vulnerability and one product, so an empty document is not a CSAF
  document — absent beats invalid, and the console says which.

- **`--lang en|de`.** The HTML report and the pull-request comment in German,
  with every string moved out to `src/report/i18n/` and the document's `lang`
  attribute set to match — a translated page that still says `lang="en"` is
  mispronounced by a screen reader and hyphenated wrongly by the browser.

  The terminology follows the German text of Regulation (EU) 2024/2847 rather
  than a literal translation, so a reader holding the regulation finds the same
  words: **Schwachstelle**, **Komponente**, **Begründung**,
  **Unterstützungszeitraum**. The disclaimers hedge exactly as hard in German as
  in English, and a test checks each one — softening a caveat in translation would
  make the German report claim more than the English one.

  What stays English is deliberate: the `data-*` attributes the filter script
  matches on, the CSS class names, and the comment marker the GitHub Action finds
  its own comment by. Those are vocabulary for a machine, and translating them
  would break filtering in German and nowhere else. The embedded JSON block is
  byte-identical in both languages, because it is a record of the scan rather than
  prose.

- **`cradle notify <advisory-id> --stage early-warning|notification|final`** —
  Article 14 report drafts, one per stage, filled in from `.cradle/findings.json`
  and `.cradle/config.json`. Each cites its paragraph, its deadline and what
  starts the clock, and names both destinations: the ENISA single reporting
  platform **and** the coordinating CSIRT, simultaneously (Art. 14(1)).

  It reads the scan rather than the network, so a 24-hour clock never waits on an
  API, and the draft cannot disagree with the report it accompanies. Everything a
  lockfile cannot answer — the Member States the product is placed on, any
  malicious actors, the version of *your* product that carries the fix — is a
  visible `[TO BE COMPLETED]` placeholder, and the console says how many are left.

  **It does not decide that you have to report, and it never submits anything.**
  Article 14 concerns *actively exploited* vulnerabilities; cradle knows an
  advisory exists and that the lockfile resolves the affected version, and cannot
  know whether anyone is exploiting it. That sits at the top of every draft, not
  in a footnote.

- **EPSS and CISA KEV, as an ordering signal.** A CVSS base score answers "how bad
  would this be"; triage under a clock needs "is anyone doing it". EPSS (FIRST)
  estimates the probability of exploitation in the next 30 days, and the CISA
  Known Exploited Vulnerabilities catalogue is evidence that it is happening. Both
  appear as a column in the report and a line in `cradle check`, and
  `check --sort exploit` puts known-exploited first, then EPSS, then severity — a
  medium CISA has evidence about outranks a critical nobody has touched, which is
  the opposite of what sorting by severity says.

  **`--fail-on` stays CVSS-based.** A gate whose threshold moves daily with
  somebody else's model goes red overnight for reasons nobody on the team changed.
  These order the work; the threshold decides what blocks.

  Cached like the advisory lookup, re-keyed daily because both sources are, and
  skipped by `--offline` or `--no-priority`. An outage at either source is a named
  caveat rather than a failed scan — and a finding with no CVE alias (both sources
  are keyed on CVE) shows **no data** rather than a zero, because "no data" and "no
  risk" are different answers. Only CVE identifiers leave the machine: no package
  name, no version, nothing about the project. `SECURITY.md` records both new
  destinations.

- **`check --format sarif`** — SARIF 2.1.0, which GitHub Code Scanning and
  GitLab's security dashboard both ingest, so neither needs a cradle-specific
  integration. Validated against the official schema. A direct dependency anchors
  to its line in `package.json`, where an annotation sits next to something you
  can change; a transitive one anchors to the lockfile rather than guessing a
  line. Fingerprints are advisory plus package name **without** the version, the
  same identity the baseline uses, so a patch bump of a still-vulnerable package
  does not reopen a dismissal.

  `security-severity` carries the computed CVSS base score where one exists and
  the band's midpoint where it does not — with the help text saying which, because
  a midpoint is a stand-in and 7.4 would look like a measurement. An offline run
  reports `executionSuccessful: false`, so a dashboard can tell "we looked and
  found nothing" from "we did not look".
- **`examples/gitlab-ci.yml`** — evidence, gate and merge-request comment, with the
  SBOM and SARIF uploaded as GitLab reports. It separates the scan from the gate
  because GitLab only ingests a security report from a job that passed, and it
  distinguishes exit 1 from exit 2 explicitly so a broken pipeline never reads as
  a vulnerability. Linked from the README next to the GitHub Action.

### Changed

- **The Article 14 final-report deadline is stated correctly now.** The README and
  `SPEC.md` both said "a final report within 14 days", omitting what the clock runs
  from. Art. 14(2)(c) ties it to a **corrective or mitigating measure becoming
  available**, not to becoming aware — the Commission says so explicitly. The
  difference matters in both directions, and a reporting template must not blur it.
- **The documentation overstated OpenVEX conformance, and now says what is true.**
  `cradle:expires` was described as something "conforming tools ignore". They do
  not: OpenVEX has no extension point, its schema sets `additionalProperties:
  false` on a statement, and a strict validator therefore rejects the whole
  document rather than the unknown key. Remove that one key and the file validates
  exactly — a test pins both halves. The prefix makes the extension recognisable,
  not tolerated, and dropping `--expires` is the way to get a strictly conforming
  file.

### Fixed

- **A Windows checkout produced CRLF and failed the formatter** — 117 errors on a
  repository clean on macOS and Linux. `.gitattributes` pins LF. This matters
  beyond formatting: cradle reads lockfiles byte for byte, and a lockfile whose
  line endings changed on checkout is not the one the package manager wrote. The
  CI matrix found it on its first run.
- **`npm run build` failed on Windows**, in `scripts/sync-version.mjs`:
  `new URL(…).pathname` yields `/D:/a/project/x.mjs` there — a leading slash in
  front of the drive letter, which node cannot execute. A pre-existing bug that
  only ever surfaced once CI included Windows, which is the case the matrix was
  added for. A test now greps the build scripts for the pattern, since it is
  invisible on every other platform.
- **`ossf/scorecard-action@v2` does not resolve.** That action publishes no
  floating major tag, and the repo-wide test requiring `@vN` had forced the
  reference. The rule now accepts a major tag *or* a full version — both are
  pins, and a full version is the stronger one.
- **Yarn descriptors were split on the last `@` instead of the first.** A scope's
  `@` sits at position zero and everything after the separator is a range, free to
  contain more of them — so `typescript@patch:typescript@npm%3A5.9.3#…` parsed to a
  package named `typescript@patch:typescript`. Yarn's own built-in patches happened
  to be unreachable, which kept the damage invisible; a hand-written `patch:` or an
  alias would have produced a fabricated component.
- **Yarn Berry took a component's name from the descriptor rather than the
  resolution.** For an alias those differ: `is-alias@npm:@sindresorhus/is@^7.0.1`
  resolves to `@sindresorhus/is@npm:7.2.0`, and the descriptor gave a component
  called `is-alias` with a purl for a package that does not exist. Berry also
  treated `linkType: soft` as "this is a workspace" — which it also is for
  `portal:` and `link:`, so those were dropped from the SBOM and then reported as
  missing from a lockfile they were plainly in. Only an `@workspace:` resolution
  makes a workspace.
- **pnpm gave git and `file:` dependencies a location where a version belongs.**
  A git dependency became `pkg:npm/left-pad@https://codeload.github.com/…` and a
  directory dependency `pkg:npm/acme-local-lib@file:local-lib`. The real version
  comes from pnpm's own `version:` field for the former and from the directory's
  `package.json` for the latter; where neither can be read the component is left
  out **and reported**, rather than given a made-up identity.
- **An npm `file:` dependency was listed as a workspace.** Both are materialised
  outside `node_modules` and their lockfile entries are indistinguishable; only
  the declared range separates them. The effect was somebody else's vendored code
  appearing in the workspace list as one of the product's own packages.
- **Yarn Classic never detected a git or `file:` dependency at all**, because only
  Berry's `resolution` field was read. Classic has no such field; the descriptor's
  range is the only place a protocol appears.
- **A root optional dependency was labelled `prod`.** The `optional` kind applied
  only to a package's own edges, never to the root's, and CycloneDX has a
  `scope: optional` that was going unused.
- **pnpm monorepos were flattened and their members left unreachable.** Every
  workspace member's dependencies were attached to the root rather than to the
  member, so the route read `root › fastify` instead of `@acme/api › fastify` —
  and the members themselves had no incoming edge at all, which is the broken
  `dependencies` block SPEC.md §5c exists to prevent. `link:` edges, which is how
  pnpm records a `workspace:*` range, were dropped entirely: the most interesting
  edge in a monorepo is one of your own packages depending on another, and it was
  missing. The npm resolver already did this correctly; pnpm now matches it, and a
  test pins the two together because the parsers are required to agree. The corpus
  found this.
- **The release workflow could attach evidence from the wrong commit.** With
  `0.1.3` the publish succeeded and the run then failed uploading the second
  SBOM: release assets are keyed by filename, both SBOMs are written as
  `sbom.cdx.json`, and the duplicate name came back as `HTTP 404`. Making the
  names distinct fixed the upload, and making the workflow re-runnable meant a
  partial failure no longer burns a version number — but the two together left a
  gap. A re-run skips the publish when the version is already on the registry
  while still rebuilding the assets, so if the tag had moved in between, the SBOM
  and report on the release would describe a different commit than the published
  tarball. It now compares npm's recorded `gitHead` against the commit being
  built and refuses rather than publishing evidence about something other than
  what shipped. A published version is final: bump and tag again instead of
  moving a tag.
- **A failed scan is no longer discovered after the publish.** Both scans run
  with `|| true`, because a finding over the threshold is not a broken release —
  but a crash looks the same from the exit code. The evidence files are now
  checked for existence in the scan step, ahead of the publish.

## 0.1.0 — 2026-08-28

First release.

### Added

- **`cradle scan`** — resolves the dependency tree from the lockfile and writes a
  CycloneDX SBOM, a findings file and a self-contained HTML report to `.cradle/`.
  Production dependencies only by default; `--include-dev` widens it.
- **Four package managers** — npm, pnpm, Yarn Classic and Yarn Berry, all parsed
  from the lockfile, all producing the same graph for the same dependencies.
- **Vulnerability lookup** via OSV.dev, batched and cached under
  `node_modules/.cache/cradle`. `--offline` skips it and says so in the output.
  CVSS v3 base scores are computed from the vector rather than taken on trust,
  and every finding records where its severity came from.
- **`cradle suppress`** — records an OpenVEX statement in `.cradle/vex.json`, with
  one of the five standard justifications, attributed and optionally dated.
- **`cradle check`** — a CI gate that reports only what is new since
  `.cradle/baseline.json`. Exit 0 clean, 1 new findings above the threshold,
  2 could not run. `--format github` emits workflow annotations anchored to the
  line in `package.json`; `--format markdown` renders a pull-request comment.
- **A CRA readiness checklist** — six checks covering the documentation and
  process the regulation asks for, each with a status and a concrete next step.
  Where cradle cannot tell, it reports `not assessable` rather than guessing.
- **A composite GitHub Action** that scans, checks, uploads the report and edits
  one pull-request comment in place.
- The package is usable as a library; everything under `core/` takes its input as
  arguments and returns values.

### Notes

- Requires Node.js 22.9 or newer. Node 20 reached end of life in April 2026.
- Four runtime dependencies, six including transitives.
- Yarn Berry SBOMs carry no hashes: its `checksum` is Yarn's own cache key over
  its own archive format, not the npm tarball digest, and emitting it as a
  CycloneDX SHA-512 would be a plausible-looking lie.
- pnpm lockfiles before version 9 and npm lockfiles before version 2 are refused
  rather than half-read — both predate the data cradle needs and would otherwise
  resolve into an empty or licence-less tree.
