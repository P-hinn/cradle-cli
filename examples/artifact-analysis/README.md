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

To recreate the fixture after installing the separate research dependencies,
run `node research/lab/example.mjs` from the repository root. It prints a new
sample path under `research/lab/out/` and leaves this directory untouched.
