# An offline analysis example

The two minified JavaScript files under `output/` are an esbuild 0.28.2
build of [a synthetic test project](../../research/lab/development.mjs).
Their source maps and the corresponding metafile are included. Treat these
as data. The example uses invented package identities and an external
runtime import. It needs no package installation or execution.

With the Cradle CLI already built, run from the repository root.

```sh
node dist/cli/index.js analyze-build examples/artifact-analysis --artifact output --sbom-format both
node dist/cli/index.js verify-artifact examples/artifact-analysis --artifact output --sbom .cradle/build/artifact.cdx.json
node dist/cli/index.js sbom-quality examples/artifact-analysis/.cradle/build/artifact.spdx.json --analysis examples/artifact-analysis/.cradle/build/analysis.json
```

Open `.cradle/build/report.html` inside the example directory. There are nine
resolved package versions. The following five have mapped contributions.

| Output | Package versions |
| --- | --- |
| `main.js` | `@cradle-study/active@1.2.0`, `real-dependency@3.2.1` via `local-alias`, `small-lib@1.0.0` |
| `later-RCXCD6VY.js` | `@cradle-study/later@2.0.1`, its nested `small-lib@2.0.0` |

The declaration of `build-tool`, an unused module, an external import and
a re-export leave four delivery decisions open. The fixture has no registry
tarball integrity values. The quality review therefore reports zero package
checksums even though the analysis hashes all four artifact files.

## Review a deployment without public maps

Use the development build for the following example. Run these commands
from the repository root in a POSIX shell. They copy the sample to a new
directory and move only the copied maps. The original filenames in the
metafile still match the emitted files.

```sh
sample=$(mktemp -d)
cp examples/artifact-analysis/package*.json examples/artifact-analysis/metafile.json "$sample/"
cp -R examples/artifact-analysis/output "$sample/output"
mkdir "$sample/private-maps"
mv "$sample"/output/*.map "$sample/private-maps/"
node dist/cli/index.js analyze-build "$sample" --artifact output --map-dir private-maps --sbom-format both
node dist/cli/index.js verify-artifact "$sample" --artifact output --sbom .cradle/build/artifact.cdx.json --require-binding
node dist/cli/index.js sbom-quality "$sample/.cradle/build/artifact.spdx.json" --analysis "$sample/.cradle/build/analysis.json" --require-binding
```

The same five package versions are confirmed. The two JavaScript files
form the measured deployment. The two maps appear in the evidence inputs.
Adding `--strict` to verification returns exit 1 because four package
decisions are still open. The SBOM binding alone does not close those gaps.

To recreate the fixture after installing the separate research dependencies,
run `node research/lab/example.mjs` from the repository root. It prints a new
sample path under `research/lab/out/` and leaves this directory untouched.

## Check individual releases

From the repository root, use the development build to analyze this
fixture with its complete esbuild export. Use a separate output directory
to preserve the default open-inventory analysis.

```sh
node dist/cli/index.js analyze-build examples/artifact-analysis --artifact output \
  --complete-metadata --output-dir .cradle/closed
node dist/cli/index.js verify-artifact examples/artifact-analysis --artifact output \
  --analysis .cradle/closed/analysis.json \
  --require-confirmed 'pkg:npm/%40cradle-study/active@1.2.0' \
  --require-excluded 'pkg:npm/runtime-external@4.0.1' --format json
```

Both rules return `met`. The external package can still be required
outside the bundle. Two other versions remain unresolved. The following
command exits with code 1. The input table mentions the unused module
but gives no explicit zero-byte contribution or other proof of exclusion.

```sh
node dist/cli/index.js verify-artifact examples/artifact-analysis --artifact output \
  --analysis .cradle/closed/analysis.json \
  --require-excluded 'pkg:npm/%40cradle-study/unused@1.0.1' --format json
```
