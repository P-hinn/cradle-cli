# Contributing to cradle

Issues and pull requests are welcome. [`SPEC.md`](SPEC.md) is the working
specification — what was decided and why — and it is the binding reference. It is
in German; the README is authoritative for users. **Read the relevant section
before changing behaviour**, and if a change extends the specification, extend
`SPEC.md` in the same pull request. Silently diverging from it is the one thing
that gets a pull request closed.

Security reports go through [`SECURITY.md`](SECURITY.md), not the issue tracker.

## Setup

Node.js 22.9 or newer. Node 20 reached end of life in April 2026 and is not
supported.

```bash
git clone https://github.com/P-hinn/cradle-cli
cd cradle-cli
npm ci
```

`npm ci` rather than `npm install`, so you get the lockfile's tree and not a
slightly different one.

## The gate

CI runs the following checks on Node 22 and 24 across Linux, macOS and Windows.
Use a current patch release of either major version for development. The CLI
runtime floor and the toolchain's Node requirements can differ. The action
tests on macOS and Linux also need Bash, including on Alpine images.

```bash
npm run lint        # biome check --error-on-warnings .
npm run typecheck   # tsc --noEmit
npm test            # vitest run
npm --prefix research/lab test  # verify local research data with Node alone
npm run build       # tsdown
npm run test:package
```

Use `npm run sync-version -- --check` to check generated version references
and the demo SVG without changing files. Run `npm run sync-version` to
refresh them after a local version change. If a pinned example is missing,
the command identifies the file before writing any updates.

The package check installs the npm archive outside the checkout with lifecycle
scripts disabled. npm needs access to its registry or cache. It verifies
links and images in the installed Markdown files. Use relative links for
files shipped in the archive and GitHub URLs for repository-only material.
The test checks those repository paths against the local checkout. It scans
the example offline, compares both SBOMs, exercises license decisions and
checks the ESM entry point and declarations as an external TypeScript consumer.
It also verifies the build commands against the installed package and checks
that changing a file without changing its size fails verification. The smoke
test covers private maps, required inventory bindings, both entry points
and TypeScript consumers of the original and extended signatures.
It also copies the installed packages without npm's `.bin` shims into a
test deployment and inspects it at two roots. It compares file hashes,
checks every expected installation against the consumer lockfile and
verifies JSON data entries in both SBOM formats.

### Artifact analysis and experiments

The normal test suite consumes local data and does not require bundlers.
Run `npm --prefix research/lab test` to validate the archived decisions,
measurements and scoring logic with Node alone. To regenerate the
synthetic projects and measurements, follow the
[research protocol](research/METHODOLOGY.md). Keep experimental tools in
the private lab package. Never run an untrusted target project's build,
load its configuration or execute its output to collect evidence.
Record method changes separately from held-out evaluations.

To replay all twelve targeted artifact checks from the repository root,
use a Node version supported by the lab and a filesystem that accepts
the output names below. The full set was exercised on macOS and Linux.

```sh
npm ci --ignore-scripts
npm --prefix research/lab ci --ignore-scripts
npm --prefix research/lab run recheck
```

This builds Cradle, runs the controlled examples with `--check` and
compares observations with `research/qa/`. It writes the raw results
and `recheck.json` to `research/lab/out/`. Run it in a separate checkout
if you need to keep an earlier run in that directory. The report lists
zero-based row numbers for differing Vite hashes or generated chunk
names in the output-loss and notice fixtures. File roles, paths within
each build and the actual decisions must still agree. Other differences
fail the comparison, including changes to the recorded lab inputs.
Inspect them before updating a fixture. The command leaves the archived
references untouched. These targeted checks complement the separate
study, alias and chunk experiments below.

To check how bundling affects the installed runtime packages, run these
additional controls after both clean installs. Keep the root lockfile and
its selected versions together. The first experiment checks text markers
in 20 builds and runs 600 fresh processes. The second pairs builds with
different suppliers of the same data and replays stale metadata.

```sh
npm run build
node research/lab/catalogues.mjs --build-only
node research/lab/catalogues.mjs
node research/lab/data-origin.mjs
```

The optional `--build-only` pilot checks the fixtures without timing them.
Both experiments write to `research/lab/out/`. The
[experiment notes](research/QA_PAKETBUENDEL.md) distinguish predictions
from delivery confirmations and explain the counterexamples.

For the [Yarn locator controls](research/QA_YARN.md), supply the local Yarn
4.5.0 executable and the installed `dist` directory from `cradle-cli@1.1.0`.
The runner checks their hashes and uses the existing lab dependencies.
Yarn runs offline with scripts disabled in new temporary fixtures.

```sh
npm run build
node research/lab/yarn-locators.mjs /path/to/yarn.js /path/to/node_modules/cradle-cli/dist
```

The runner generates 64 builds and verifies both SBOM bindings in
160 analyses. It writes `research/lab/out/yarn-locators.json`. The archived
checks in `npm --prefix research/lab test` need neither external executable.

The [paired compatibility check](research/QA_ABGLEICH.md) accepts the same
installed Cradle directory. Use a trusted installation with its dependencies
and build the candidate first. No Yarn executable is needed for this check.

```sh
node research/lab/compatibility.mjs /path/to/node_modules/cradle-cli/dist
```

The runner checks the release bundles against their recorded SHA-256 values.
It evaluates both producers on the same freshly generated inputs. For both
inventories it validates CycloneDX 1.6, CycloneDX 1.7 and SPDX 2.3, then
reads the documents and the saved analyses with the candidate. The report
in `research/lab/out/compatibility.json` separates changed inputs, changed
analysis fields and the decisions checked against the archive. The command
fails if a scored decision, schema or round trip fails. It never replaces
the recorded study.

The [version review controls](research/QA_VERSIONEN.md) use the same local
release and lab dependencies. The first command builds controlled projects
with three installations, two of which share a file. The second runs the
standard and optional reviews on the known development and validation cases.

```sh
node research/lab/shared-sources.mjs /path/to/node_modules/cradle-cli/dist --check
node research/lab/version-review.mjs
```

The reports go to `research/lab/out/shared-sources.json` and
`research/lab/out/version-review.json`. Inspect the remaining incorrect
versions as well as the correct confirmations lost to abstention.

After both study runs, use `node research/lab/replication.mjs --regression`
to check decisions against the archive when the implementation has changed.
The default replication mode continues to require the original engine hash.
See the [regression record](research/QA_PRUEFUNG.md) for the limits of
these comparisons.

After building, `node scripts/check-pnpm-contexts.mjs` generates 240
deterministic pnpm test graphs with peer overrides and cycles. It checks
the production and development views, each workspace, and the combined
release graph against direct traversal of the generated test data.
Pass `--roles` to assign optional and required edges with a second
seed while keeping the same graph structure. This also checks the
incoming roles and re-imports both SBOM formats for every selection.
It reads no external projects and does not run a package manager.

`node scripts/check-pnpm-licenses.mjs` constructs 54 graphs. It selects
all seven non-empty subsets of three peer installations with matching,
missing or conflicting licenses, in both lockfile orders. It checks the
common declaration, the observed terms and the policy decision before
and after reading CycloneDX 1.6, CycloneDX 1.7 and SPDX 2.3.

Run `node scripts/check-sbom-copies.mjs` after the build to test 10,000
generated SBOM pairs. It derives the expected license, integrity and
relationship changes from the input records, changes document-local IDs,
shuffles the component order and checks both directions of comparison.
Pass `--large` to also add and remove 131,072 distinct releases of a single
name in one comparison. This opt-in stress test allocates both inventories
in memory.

Add `--optional` to compare all 8,192 ordered pairs of optional edge
assignments across CycloneDX and SPDX. The two sets differ in whether
the declaring packages have distinct names or are copies of one release.
The expected changes come directly from the six input flags per graph.

Run `node scripts/check-osv-ranges.mjs` after the build to check 10,000
generated advisories, each with two installations and two record orders.
The expected fix and severity come from explicit sets of affected release
indices. The generator does not use a version parser or contact OSV.

After installing the lab dependencies, run
`node research/lab/webpack-multifile.mjs --check` to verify Webpack chunks
that emit both JavaScript and CSS. The test reads markers in the generated
files. It never executes the application.

Run `node research/lab/esbuild-css.mjs --check` to check missing CSS
contributions, broken `cssBundle` links and partial deployments. The
fixture reads markers from the emitted stylesheets and checks that a
zero in the JavaScript importer alone cannot exclude a CSS package.

Run `node research/lab/emitted-assets.mjs --check` to verify external
imports alongside plugin output. It includes scripts and styles copied
from an npm package as well as application-owned controls, with both
Rollup and Webpack. Repeat with `--named --check` to pair each build
with a local source comparison and test incorrect source names,
transformed files and stale installations.

Run `node research/lab/resource-assets.mjs --check` for renamed files,
including Wasm modules emitted as Rollup and Webpack assets. Run
`node research/lab/resource-loaders.mjs --check` for Vite URL imports
and esbuild file loaders with and without maps. Both commands compare
the same build with and without access to the matching installation.
Their fixtures contain small hand-encoded modules. No module is run.

On a filesystem that supports `?` and `#` in filenames, run
`node research/lab/output-paths.mjs --check` to check literal output
paths across all four bundlers. Webpack rejects `!` in an output name.
The experiment records those two rejected configurations separately.

`node research/lab/notices.mjs --check` compares 32 builds across all
four bundlers with and without embedded source text in the maps. It
checks for independent code and notice markers, including a declaration
that a bundler may preserve even though its export is unused.

Run `node research/lab/inline-notices.mjs --check` for 144 esbuild builds
of JavaScript and CSS with four legal comment settings. The command
`node research/lab/comment-positions.mjs --check` checks generated positions
against Acorn and PostCSS on 2,343 fixed samples. These reference parsers
come from the lab lockfile. Neither experiment executes the sample code.

Run `node research/lab/map-links.mjs --check` to compare which of two
maps is selected on 4,216 controlled inputs. Acorn and PostCSS provide
the comment boundaries independently of Cradle. Examples include real
links followed by license banners, misleading comments and string literals.

Run `node research/lab/output-loss.mjs --check` to test per-file
comparisons. Each of four bundlers emits two chunks containing the same
package. The test removes one private map at a time and checks both
comparison directions while keeping the deployed files unchanged.

For an end-to-end check of aliases, split chunks and private maps, run
`npm run build`, `npm --prefix research/lab ci --ignore-scripts` and
`node research/lab/alias-matrix.mjs` on a Node version supported by the lab.
This builds a controlled fixture with four bundlers and four synthetic
lockfile formats. It exercises missing and contradictory inputs and verifies
both SBOM formats against the artifact. Compare the cases in
`research/lab/out/alias-matrix.json` with the recorded
[control run](research/qa/alias-matrix.json). Keep new runs in `out/`.

The additional [chunk study](research/QA_CHUNKS.md) checks which
specific output files contain the expected package values. Run
`node research/lab/chunks.mjs` after the same setup. Each measured
process reads a fixed set of files. A separate process checks markers
in the emitted JavaScript without executing it.

### Measuring performance

Build each revision and run the same copy of `scripts/benchmark.mjs` on
the same machine and Node version. Store the JSON outside the checkout.

```sh
npm run build
node scripts/benchmark.mjs > /tmp/cradle-after.json
node scripts/benchmark.mjs --compare /tmp/cradle-before.json /tmp/cradle-after.json
```

Each of the ten workloads runs in five fresh processes. The API timings
exclude input creation. The CLI timings include loading the CLI and file
I/O. Peak resident memory covers the full process in both cases. The
comparison checks result digests and recomputes medians from the samples.
There is no timing threshold in CI. The generated inputs include sparse
files and synthetic worst cases. Repeat a comparison on representative
projects before estimating production costs.

For the SPDX exporter, use `node scripts/benchmark.mjs --spdx` in both
revisions. Save the two reports and compare them with the same `--compare`
command. These three workloads each generate 4,000 connected packages.
They use one copy per release, four copies per release and 4,000 copies of
a single release. Timings cover `buildSpdx` after graph construction and
exclude the subsequent checks for unique IDs and valid edge endpoints.

Use `node scripts/benchmark.mjs --workspaces` for the separate workspace
suite. Each synthetic project has 512 members sharing one dependency with
production, optional or development declarations. It measures resolution
and `analyze-build` for npm, pnpm and both Yarn formats. Use `--compare`
on the JSON files as above. The checks include graph and analysis digests
and a manifest count, independent of how fast the reads finish.

### Local checks

`npm run lint:fix` applies what Biome can fix on its own. Warnings are errors
here: a lint warning that nobody has to act on is a lint warning nobody reads.

While working on tests, `npm run test:watch`.

### Rules that the gate cannot check

- **Tests are never weakened to go green.** Fix the cause, or say in the pull
  request that you could not and why. A deleted assertion is a silent
  regression.
- **No new runtime dependency without a justification in `SPEC.md` §4.1.** There
  are four, six including transitives. For a tool about the size of dependency
  trees that number is a feature, and `@npmcli/arborist` was removed again
  before the first release for exactly this reason.
- **No telemetry.** Not now, not later. This is not negotiable and not a feature
  request.
- **`core/` takes its input as arguments and returns values.** It never writes a
  file and never prints. File access and output live in `cli/`. This is what
  makes the tests cheap.
- **Everything the report renders goes through `report/escape.ts`.** Package
  names, advisory summaries and reference URLs come off the network, and the
  report is opened from `file://` — an injected script would run with that
  origin.
- **No `any` without a comment saying why.**

## Commits and pull requests

[Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/), in
English, small, each one working on its own:

```
feat(resolve): read bundledDependencies from the lockfile
fix(report): escape advisory titles in the suppressed section
test(corpus): add a Yarn Berry workspace lockfile
docs: say what --workspace does
chore(deps): bump semver to 7.7.3
refactor(sbom): one place that decides a bom-ref
```

Scopes follow the source layout: `resolve`, `sbom`, `vulns`, `vex`, `readiness`,
`baseline`, `report`, `cli`, `release`.

Add a `CHANGELOG.md` entry under `## Unreleased` for anything a user would
notice. Internal refactors and test-only changes do not need one.

The code, comments, commit messages and documentation are in English. `SPEC.md`
is the one exception and stays German.

## Adding a lockfile fixture

This is the most common contribution, and the most useful one: a lockfile shape
that cradle gets wrong is a bug report with a fix attached.

There are two kinds, and they live in different places for a reason.

### A behaviour fixture — `test/fixtures/`

Use this when you are testing what cradle *does* with a shape: an alias, a `git+`
dependency, a package with no licence field. Small, hand-written, readable in a
diff.

1. Make a directory named after what it covers, not after its package manager
   alone: `test/fixtures/npm-aliases/`, `test/fixtures/pnpm-workspace/`.
2. Put in a `package.json` and the lockfile. **Nothing else, and no installed
   `node_modules`** — cradle reads the lockfile, and the tests have to run
   offline and deterministically without an install.
3. Hand-write the lockfile down to the minimum that reproduces the shape. A
   fixture copied out of a real project carries hundreds of irrelevant packages
   and nobody can see what it is for.
4. pnpm and Yarn lockfiles carry no licences (`SPEC.md` §6.1). If your test
   needs one, check in a minimal `node_modules` tree of **`package.json` files
   only, no code**, as `pnpm-basic` and `yarn-berry-basic` do.
5. Register it in `test/support/fixtures.ts` and write the test. Assert the
   thing you came for, not a whole snapshot.
6. Add a row to the fixture table in `SPEC.md` §9 saying what it covers.

### A corpus fixture — `test/corpus/`

Use this when you are testing that cradle survives a *real* lockfile at real
size: a Next.js app, an Angular CLI project, a pnpm workspace.

1. Generate it in a scratch directory with the real package manager, then copy
   **only the lockfile and the `package.json`** into
   `test/corpus/<name>/`. Delete `node_modules`.
2. Add the entry to the table in `test/corpus/corpus.test.ts`. The invariants —
   every component has a purl, every dependency edge points at a `bom-ref` that
   exists, the SBOM validates against the CycloneDX schema — apply to every
   corpus entry automatically; you do not write them again.
3. Run the tests once and commit the component-count snapshot along with the
   fixture. That number is a tripwire: when a parser change moves it, the diff
   says by how much.
4. Note in `test/corpus/<name>/README.md` which tool version generated it. A
   lockfile format changes, and in two years nobody remembers.

### Reporting a false positive instead

If cradle reports a finding that does not apply, you do not need a fixture to
tell us. Use the **false positive** issue template — it asks for the package
manager, the lockfile version and the advisory ID, which is what makes it
reproducible.

## Code of conduct

By participating you agree to the [Code of Conduct](CODE_OF_CONDUCT.md).

## Licence

Contributions are accepted under [Apache-2.0](LICENSE), the project's licence.
There is no separate contributor licence agreement.
