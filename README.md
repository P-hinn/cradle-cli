<div align="center">

# cradle

**Trace npm packages from a lockfile to a deployed build. Compare releases, generate CycloneDX and SPDX SBOMs and review dependency risks in a self-contained HTML report.**

[![npm](https://img.shields.io/npm/v/cradle-cli?color=1f4e79&label=npm)](https://www.npmjs.com/package/cradle-cli)
[![ci](https://github.com/P-hinn/cradle-cli/actions/workflows/ci.yml/badge.svg)](https://github.com/P-hinn/cradle-cli/actions/workflows/ci.yml)
[![codeql](https://github.com/P-hinn/cradle-cli/actions/workflows/codeql.yml/badge.svg)](https://github.com/P-hinn/cradle-cli/actions/workflows/codeql.yml)
[![scorecard](https://api.scorecard.dev/projects/github.com/P-hinn/cradle-cli/badge)](https://scorecard.dev/viewer/?uri=github.com/P-hinn/cradle-cli)
[![licence](https://img.shields.io/badge/licence-Apache--2.0-1f4e79)](LICENSE)
[![node](https://img.shields.io/badge/node-%E2%89%A5%2022.9-1f4e79)](#requirements)
[![CycloneDX](https://img.shields.io/badge/CycloneDX-1.6%20%C2%B7%201.7-1f4e79)](https://cyclonedx.org/)
[![OpenVEX](https://img.shields.io/badge/OpenVEX-v0.2.0-1f4e79)](https://github.com/openvex/spec)
[![runtime deps](https://img.shields.io/badge/runtime%20deps-4-1f4e79)](#requirements)
[![telemetry](https://img.shields.io/badge/telemetry-none-1f4e79)](#what-it-does-not-do)

<img src="assets/demo.svg" alt="Recorded scan with two checked upgrade suggestions and matching SPDX and CycloneDX inventories." width="660">

</div>

---

## Quickstart

```bash
cd your-project
npx cradle-cli scan
```

Three files land in `.cradle/`:

| File | What it is |
| :-- | :-- |
| **`report.html`** | One self-contained page. No external requests, prints cleanly, sends by email |
| **`sbom.cdx.json`** | CycloneDX 1.6, with real dependency edges rather than a flat list |
| **`findings.json`** | Known vulnerabilities, each with the route from your product to it |

To try the v1 workflow, run these from the same directory.

```bash
npx cradle-cli scan --plan --history --sbom-format both
npx cradle-cli diff .cradle/sbom.spdx.json --fail-on any
npx cradle-cli licenses --issues-only
npx cradle-cli check --fail-on high
```

[Analyze a build](#analyzing-a-build) · [Review a release](#reviewing-a-release) · [Plan upgrades](#plan-upgrades) ·
[License rules](#enforce-a-license-policy) · [History](#track-changes-over-time) ·
[GitHub Action](#in-ci) · [Upgrade from 0.4](#upgrading-from-04)

Cradle reads **npm**, **pnpm**, **Yarn Classic** and **Yarn Berry** lockfiles
and workspace manifests. No account or configuration is required. Internet
access is used for advisory lookups, prioritization and registry metadata.
`scan --offline` generates an inventory locally. The first `npx` invocation
may still need to download the CLI. [Network and local data](#what-cradle-does-on-your-machine)

---

## Why this exists

The EU Cyber Resilience Act, [Regulation (EU) 2024/2847][cra], arrives in stages:

| Date | What starts applying |
| :-- | :-- |
| 11 June 2026 | Chapter IV — notification of conformity assessment bodies |
| **11 September 2026** | **Article 14 — reporting obligations** |
| **11 December 2027** | **Full application** |

Two things are worth getting right about what that actually means.

> **The SBOM requirement is smaller than people say.**
> Annex I, Part II(1) asks for a bill of materials "in a commonly used
> machine-readable format covering at the very least the top-level dependencies".
> Transitive dependencies are not legally required. It belongs to the technical
> documentation, is kept for ten years, and is shown to market surveillance
> authorities on request — **there is no obligation to publish it.**
> cradle records the whole tree anyway, because triage under a 24-hour clock does
> not work without it. That is our argument, not the legislator's.

> **The reporting duty is not one deadline, it is three.**
> Article 14: an early warning within **24 hours** of becoming aware, a
> vulnerability notification within **72 hours**, and a final report within
> **14 days of a corrective or mitigating measure becoming available** — note
> which clock that last one runs on. All of it to the ENISA single reporting
> platform *and* your national CSIRT, simultaneously.

Container images have had good tooling for years. npm projects have SBOM
generators, and then you are on your own for the part that takes the time:
keeping it current, deciding which findings apply to you, and writing that
decision down somewhere an auditor can read it.

> **Not everyone reading this is in scope.** The CRA covers products with digital
> elements placed on the EU market. Open-source development outside a commercial
> activity is largely out of scope, and "open-source software stewards" have
> lighter obligations under Article 24.

---

## What it does

| | |
| :-- | :-- |
| 🌳 **A real dependency graph** | `ms` hangs off `debug`, not off your root. That is the difference between an SBOM and a text file. |
| 🧭 **Findings with a route** | `acme-widget › express › body-parser` tells you whether this is an upgrade you can make, or one you have to ask someone else for. |
| 🔢 **CVSS computed, not copied** | The v3 base score is calculated from the vector. Every finding records whether its severity came from that or from the advisory's own rating — and the report says which. |
| 🗂️ **VEX that survives review** | An OpenVEX statement with one of the five standard justifications, attributed and dated, in a file you commit. |
| 📉 **A baseline, so the gate is adoptable** | Every real project has a backlog. `cradle check` reports what is *new*. |
| ✅ **A CRA readiness checklist** | The documentation and process questions, not just the packages. Where cradle cannot tell, it says so rather than guessing. |
| 🎯 **Triage by exploitation, not only severity** | EPSS and the CISA KEV catalogue. A medium somebody is actually exploiting outranks a critical nobody has touched — `check --sort exploit` says so. |
| 🇩🇪 **Built for the German and EU case** | A BSI TR-03183-2 profile, CSAF, Article 14 drafts and a German report. [See below.](#for-german-and-eu-teams) |
| **Artifact evidence** | Match Vite, esbuild, Rollup and Webpack exports to local files. Inspect source-map positions, version ambiguity and conflicting observations. |
| **Release comparison** | Compare CycloneDX and SPDX inventories and gate selected differences offline. |
| **Checked upgrade suggestions** | Follow proposed fixes through OSV, verify published targets and review parent packages. |
| **License policies** | Check SPDX declarations locally, including compound expressions and exceptions. |
| **Local history** | Track comparable scans and see how many findings have a fix available. |
| 🪶 **Four runtime dependencies** | Six including transitives. For a tool about the size of dependency trees, that felt like the minimum standard of care. |

### What it does not do

Deliberately, so you know it is a decision and not a gap:

- Any ecosystem other than npm — no Python, no Go, no container images
- Signed attestations, Sigstore, SLSA. The npm publish carries a provenance
  attestation; cradle signs nothing of yours
- A web interface or a hosted service
- Automatic update pull requests — Dependabot and Renovate do that better
- Deciding whether a vulnerability is being **actively exploited**, or whether you
  owe anyone a report. cradle shows the signals and drafts the paperwork; the
  determination is yours
- **Telemetry.** Not now, not later

## Analyzing a build

Cradle 1.1 adds four offline commands for projects you have already built.
Run them from the project directory and select the files you plan to ship.
The [prebuilt example](examples/artifact-analysis) includes two chunks,
their source maps and an esbuild metafile.

```bash
npx cradle-cli analyze-build --artifact dist --sbom-format both
npx cradle-cli verify-artifact --artifact dist --sbom .cradle/build/artifact.cdx.json
npx cradle-cli sbom-quality .cradle/build/sbom.spdx.json --analysis .cradle/build/analysis.json
npx cradle-cli compare-builds previous/analysis.json .cradle/build/analysis.json --fail-on lost,conflict
```

Cradle reads existing files. It never loads bundler configuration or executes
a project's code. All four commands accept `--format text|json|html|markdown`
and `--lang en|de`. Save an earlier analysis separately before measuring a
later build. Verification compares every file against a trusted snapshot.

| File in `.cradle/build/` | Question it answers |
| --- | --- |
| `analysis.json` | Which declarations, installations, output contributions and mapped positions support each decision? |
| `report.html` | Where are the conflicts and gaps? |
| `sbom.cdx.json`, `sbom.spdx.json` | Which packages were resolved, and what build evidence do we have for them? |
| `artifact.cdx.json`, `artifact.spdx.json` | Which package versions have a local artifact confirmation? |

CycloneDX is the default. Use `--sbom-format both` to get all four SBOM files.
**The confirmed subset can be incomplete.** A lockfile alone says nothing
about removal. A positive bundler contribution reaches `BUILD_INCLUDED`.
A valid mapped output position or an identified distributed package with code
can support `ARTIFACT_CONFIRMED`. Missing maps, ambiguous versions and
conflicts can leave delivery open. A runtime external may still be required.

Analysis includes development dependencies by default because they can ship.
Use `cradle scan --include-dev --offline --build-analysis .cradle/build/analysis.json`
to add evidence to a regular scan of the same graph. For a production-only
scan, generate the evidence with `analyze-build --production`. Neither option
silences vulnerabilities based on missing build evidence.

See the [artifact analysis guide](docs/artifact-analysis.md) for all six states,
format examples, CI gates, optional local version checks and trust boundaries.
The [research record](research/PROJECT_DESCRIPTION.md) and
[experimental results](research/RESULTS.md) are in German.

## Reviewing a release

Start in a directory with a lockfile. This example keeps the first inventory in
a separate directory, then compares it to a later build. The two files can use
different formats.

```bash
npx cradle-cli scan --offline --output-dir evidence/before --sbom-format spdx
# Update dependencies and run the project's tests.
npx cradle-cli scan --plan --history --sbom-format both --compare evidence/before/sbom.spdx.json
npx cradle-cli diff evidence/before/sbom.spdx.json --fail-on downgrade,major,integrity,incomplete
```

Open `.cradle/report.html` to review the changes, upgrade suggestions and trend.
In the component table, **Required by** traces a package back to its parents
and **Requires** follows its dependencies. Selecting a link reveals a hidden
row even if a filter excluded it. The report works without network access.
Component details, findings and section links also work without JavaScript.

### Compare SBOMs

```bash
npx cradle-cli diff before.cdx.json after.spdx.json --format markdown
npx cradle-cli diff before.cdx.json --format json --fail-on added,license
```

`diff` runs offline and defaults to `.cradle/sbom.cdx.json` as its second
input. It groups copies by npm name and version, matches exact versions first,
then pairs a single remaining old and new version of the same package. Ambiguous
changes stay separate additions and removals. Document IDs, timestamps and
installation paths alone do not count as changes.

| `--fail-on` value | What triggers exit 1 |
| :-- | :-- |
| `added`, `removed` | A package version appears or disappears |
| `major`, `minor`, `patch`, `downgrade` | The corresponding change in semantic version |
| `version` | Other version changes, including non-semver strings and prerelease changes with the same base version |
| `license`, `copies`, `relationship` | Changed declarations, installation count, dependency edges or production/development status |
| `integrity` | Changed, missing or newly supplied checksum data for the **same version** |
| `incomplete` | Either input has resolution notes |

Combine categories with commas. The default `never` reports changes.
`any` fails on every category in the table. The JSON output includes the
matching `failures`. Differences in product name or scan scope appear as
warnings in the human-readable output. Review those before interpreting a diff.
`scan --compare <file>` adds the comparison to the report and writes `diff.json`.
It reads the old file before refreshing the scan.

### Plan upgrades

```bash
npx cradle-cli plan
npx cradle-cli plan --workspace @acme/api --include-dev --format json
npx cradle-cli scan --plan --lang de
```

`plan` groups active findings by package and installed version, including
findings already accepted in a baseline. It prioritizes known exploitation,
severity and EPSS. It checks each proposed target against OSV and follows later
fixes for up to four rounds. The JSON field `checkedTargets` retains each
version and its advisory IDs.

For an unambiguous direct dependency, Cradle also checks that the exact target
is published on npm and has no deprecation notice. It can then suggest an npm,
pnpm or Yarn command. For transitive dependencies it identifies parents to
review. Supplier inputs, unresolved fixes, unusual declarations and unconfirmed
registry versions require manual review.

**Cradle never runs the commands.** They pin exact versions and may cross major
versions. Check release compatibility, regenerate the lockfile, run your tests
and scan again. The candidate check covers that package version only. The new
dependency tree becomes known after resolution. `scan --plan` embeds the plan
and writes `plan.json`. Both forms require an online lookup.

### Enforce a license policy

```bash
npx cradle-cli licenses
npx cradle-cli licenses --policy license-policy.json --issues-only
npx cradle-cli check --offline --license-policy license-policy.json --format json
```

Start with [the example policy](examples/express-service/license-policy.json)
and adapt it to your project.

```json
{
  "allow": ["MIT", "ISC", "Apache-2.0"],
  "deny": ["GPL-3.0-only", "UNLICENSED"],
  "unknown": "fail"
}
```

- Without a policy, `licenses` inventories declarations and flags unknowns for
  review. The command reads local data only. It never writes project files.
- With a policy, the optional `allow` list restricts permitted identifiers.
  `deny` blocks a matching identifier, including a denied base license with
  an exception. To allow `WITH` or `+`, list the exact term. Each rule is a
  single SPDX term or `UNLICENSED`.
- All terms of `AND` and separate declarations must pass. For `OR`, one
  permitted alternative suffices. For example, `MIT OR GPL-3.0-only` passes
  the policy above while `MIT AND GPL-3.0-only` fails.
- Missing declarations, unrecognized text and unidentified or unresolved
  components follow `unknown`. It defaults to `fail` when a policy is supplied.
  Set it to `warn` to request review. Invalid rules produce exit 2.
- `--issues-only` filters text and Markdown. JSON retains every decision.
  The result records declared metadata. It cannot determine legal compatibility
  or whether a particular distribution meets license obligations.

Use `scan --license-policy <file>` to add `licenses.json` and the report
section. Use `check --license-policy <file>` or `licenses --policy <file>` to
enforce the rules. A vulnerability baseline and `--fail-on never` have no
effect on license decisions. Paths to policy files and supplied SBOMs are
relative to the current working directory.

### Track changes over time

```bash
npx cradle-cli scan --history
npx cradle-cli history --limit 12 --lang de
npx cradle-cli history --format json
```

Each opt-in scan saves one JSON record in `.cradle/history/` with the product
and version, time, scope, source type, component and license counts, open
readiness checks, and aggregate finding counts. No dependency lists or advisory
text are stored there. The report shows the last 12 comparable records.
`history` lists all saved scans by default. It compares active findings with
the preceding online scan for the same product name, scope and source type,
even across product versions. Offline scans leave a gap. The `--limit` option
changes the display only. Keep the directory between CI runs if you want a
continuous history.

All four review commands support `--format text|markdown|json` and
`--lang en|de`. The JSON uses `schemaVersion: 1` regardless of language.

---

## In CI

```yaml
name: cradle
on: [pull_request]

permissions:
  contents: read
  pull-requests: write   # only needed for comment-on-pr

jobs:
  sbom:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
      - uses: actions/setup-node@v5
        with:
          node-version: '22'
      - run: npm ci
      - uses: P-hinn/cradle-cli@v1.0.0
        with:
          fail-on: high
          upload-artifact: true
          comment-on-pr: true
```

The action scans, checks against the baseline, uploads the report as a build
artifact, and **edits one pull-request comment in place** rather than adding a
new one on every push.

For GitLab, [`examples/gitlab-ci.yml`](examples/gitlab-ci.yml) does the same
three things — evidence, gate, merge-request comment — and feeds the Security
dashboard through `check --format sarif`.

Pin the exact tag to run the corresponding npm release. The major alias
`P-hinn/cradle-cli@v1` tracks the v1 Action. The optional `version` input
overrides the tool version.

| Optional Action input | Effect |
| :-- | :-- |
| `license-policy` | Read a policy file, report its decisions and fail on blocked entries |
| `require-complete` | Stop on any inventory resolution note |
| `fail-on-kev`, `fail-on-epss` | Add KEV or EPSS thresholds for new findings |
| `no-priority`, `offline` | Disable exploitation feeds or all Cradle network lookups |
| `sbom-format`, `plan`, `compare` | Choose output formats, check upgrades online or compare a prior SBOM |
| `lang` | Set the report and PR comment to `en` or `de` |

The Action uploads the selected scan files only. The comparison is informational.
Use a separate `diff --fail-on` step for a release change policy. See
[all inputs and outputs](action.yml).

| CLI exit code | Meaning |
| :-- | :-- |
| `0` | Command completed and no enabled gate failed. Offline vulnerability checks are marked skipped |
| `1` | New findings crossed a threshold, a license rule blocked a component, or a selected SBOM change occurred |
| `2` | Invalid input, incomplete required evidence or another tool error |

`scan` writes evidence even for projects with findings. `check`, `licenses`
and `diff` provide the corresponding gates. The Action exposes the check result
as `exit-code` and the HTML location as `report-path`.

### Adopting the gate on a project that already has a backlog

A gate that is red on day one gets switched off. So accept what is there today:

```bash
npx cradle-cli check --baseline
```

Commit `.cradle/baseline.json`. From then on `cradle check` reports only what is
new.

A finding is identified by advisory and package **name, without the version** —
bumping a still-vulnerable dependency is not news, and a gate that reddens on
unrelated churn is a gate nobody trusts. The severity you accepted is recorded
too: if an advisory is later re-rated *worse*, it counts as new again.

---

## Using the gate result in CI

```bash
npx cradle-cli check --format json > check.json
```

The JSON document includes `status` (`passed`, `failed` or `skipped`), `thresholds`
and a `failures` array. Each failure pairs a `finding` with its `reasons`
(`severity`, `kev`, `epss`). The baseline comparison is in `diff.added`,
`diff.known`, `diff.resolved` and `diff.worsened`. Worsened findings also count
as added. The JSON includes `notes` for resolution issues and
`priorityUnavailable` for optional feeds that could not be reached.
With `--offline`, `vulnerabilityStatus` is `skipped` and `diff` is null.
The overall `status` is then `skipped` unless the license policy fails, in
which case it is `failed` and the exit code is 1.

A failed gate still writes JSON. Tool errors go to stderr and exit 2. Add
`--comment-file comment.md` to produce the Markdown summary alongside JSON,
GitHub annotations or SARIF from the same check. SARIF lists all findings
and reports inventory and license issues as tool notifications.

### Upgrading from 0.4

- The Node.js requirement, default filenames and baseline schema are unchanged.
  A valid baseline for the same project and scope remains usable. Use a
  separate `--output-dir` for `--include-dev` runs. Corrupt baselines, duplicate
  entries, mismatched products and mismatched online scopes produce exit 2.
  Use `--no-baseline` to evaluate every finding.
- `check --baseline --format json` prints the saved baseline document. Run
  baseline adoption separately from `--offline`, `--no-baseline`,
  `--license-policy` and `--comment-file`.
- Workspace inventories now distinguish member development dependencies. An
  older scan may contain extra packages in production. Compare both reports
  before accepting a new baseline.
- `--require-complete` makes every resolution note a tool error. A requested
  KEV or EPSS gate also exits 2 when its feed is unavailable for new findings
  with CVE IDs. Without those flags an unavailable feed is reported as an
  advisory warning.
- A BSI profile scan requires CycloneDX output. Use `--sbom-format both` to
  include SPDX. A scan that would overwrite its `--from-sbom` input requires
  a different `--output-dir`.

## Suppressing a finding you have actually looked at

The daily pain is not "I cannot find vulnerabilities". It is drowning in findings
that do not apply to you.

```bash
npx cradle-cli suppress CVE-2021-44906 \
  --justification vulnerable_code_not_in_execute_path \
  --note "Only our own CI wrapper parses argv here; no untrusted input reaches minimist." \
  --expires 2027-03-31
```

That writes an [OpenVEX][openvex] statement into `.cradle/vex.json`:

```json
{
  "@context": "https://openvex.dev/ns/v0.2.0",
  "author": "you@example.com",
  "statements": [
    {
      "vulnerability": { "name": "GHSA-xvch-5gv4-984h", "aliases": ["CVE-2021-44906"] },
      "products": [{ "@id": "pkg:npm/minimist@1.2.0" }],
      "status": "not_affected",
      "justification": "vulnerable_code_not_in_execute_path",
      "status_notes": "Only our own CI wrapper parses argv here; …",
      "cradle:expires": "2027-03-31"
    }
  ]
}
```

The category is mandatory, and only the five [OpenVEX][openvex] defines are
accepted:

| Justification | Means |
| :-- | :-- |
| `component_not_present` | The vulnerable component is not in the delivered product |
| `vulnerable_code_not_present` | The component is there, the vulnerable code is not |
| `vulnerable_code_not_in_execute_path` | The vulnerable code is there but never runs |
| `vulnerable_code_cannot_be_controlled_by_adversary` | It runs, but an attacker cannot reach or influence it |
| `inline_mitigations_already_exist` | Existing mitigations already prevent exploitation |

That is deliberately a little inconvenient. The category is what makes a
suppression something a reviewer can **disagree with**, rather than a silent
dismissal. Your free text goes alongside it, not instead of it.

Suppressed findings stay in the report, in their own section, with the reason.
Hiding them would defeat the point.

`--expires` is a cradle extension — OpenVEX has no notion of expiry, so it is
written as `cradle:expires`. When it lapses the finding comes back, carrying the
note that its ruling expired. A decision about a dependency should have to be
renewed, not quietly outlive its reasoning.

> **Know what that costs.** OpenVEX has no extension point: its
> [JSON Schema][openvex-schema] sets `additionalProperties: false` on a statement.
> So a strict validator does not *ignore* `cradle:expires` — it rejects the whole
> document. Remove that one key and the file validates exactly, and a test pins
> both halves of that. If you need a file that passes validation as-is, leave
> `--expires` off; the trade is an expiry date against strict conformance, and it
> is yours to make, not ours.

---

## What belongs in git

```gitignore
**/.cradle/*
!**/.cradle/config.json
!**/.cradle/vex.json
!**/.cradle/baseline.json
```

The three exceptions record **decisions**. Commit your license policy separately
when you use one. Keep the optional local history outside version control.
The other reports can be regenerated.

Two details that cost us an afternoon, so they need not cost you anything: the
negations need `.cradle/*` rather than `.cradle/`, because git cannot re-include
a file whose parent directory is excluded — and the `**/` matters in a monorepo,
because a pattern containing a slash is anchored to the directory its
`.gitignore` sits in. A blanket `.cradle/` silently drops the files holding your
own rulings.

---

## Configuration

Entirely optional. `.cradle/config.json` answers the questions cradle cannot work
out from your code:

```json
{
  "productName": "Acme Widget",
  "contactEmail": "security@acme.example",
  "placedOnMarket": "2026-01-15",
  "supportPeriodEnd": "2031-01-15"
}
```

`placedOnMarket` is what lets the readiness check actually test the five-year
support floor, instead of only noting that a date exists.

An unknown key is an error rather than a no-op: a misspelt `supportPeriodEnd`
would otherwise leave the check reporting "not documented" while you are certain
you documented it.

---

## Compared with the alternatives

Not a scoring table. They solve different problems, and for several of these the
honest answer is "use that one instead".

| | Scope | Where cradle differs |
| :-- | :-- | :-- |
| **[Syft][syft] / [Grype][grype]** | Many ecosystems, container-first | The right answer for images and polyglot repositories, and far wider than cradle will ever be. cradle only knows npm, and spends that narrowness on the report and the checklist. |
| **[Trivy][trivy]** | Images, filesystems, IaC, secrets | A broad security scanner with an SBOM mode. cradle is an SBOM and documentation tool with a vulnerability lookup. Different centre of gravity. |
| **[cdxgen][cdxgen]** | CycloneDX for many languages | Richer, more configurable SBOMs across far more ecosystems. cradle produces a narrower one and then does something with it. |
| **[@cyclonedx/cyclonedx-npm][cdxnpm]** | CycloneDX for npm | The closest comparison, actively maintained, and good at its job. **If an SBOM file is all you need, use it.** cradle exists for what comes after: findings with a route, VEX, a baseline, a readiness checklist, and a report you can hand to someone. |
| **`npm audit`** | Built in, nothing to install | Fast and free, but no SBOM, no VEX, no baseline, and nothing to send to an auditor. |

SBOM generation is table stakes. The difference is everything after it.

---

## For German and EU teams

The rest of this README applies everywhere. This part is for the case cradle was
built around: a manufacturer placing a product on the EU market, being asked for
evidence in a particular shape.

### The BSI SBOM guideline, checked field by field

```bash
npx cradle-cli check --profile bsi-tr-03183
```

Eighteen data fields from [BSI TR-03183-2][bsi] **version 2.1.0** (20 August
2025), each citing the section it comes from and the place the guideline's own
mapping table puts it in CycloneDX 1.6. It appears as its own report section, and
in `--format github` and `--format markdown`.

It **never changes the exit code.** Several fields the guideline requires are
statements about your delivery — whether the artefact you ship is executable, an
archive, a structured file — and an npm package is fetched as a `.tgz` and
installed as a directory, so which of those you ship is not in your lockfile.
Those come back `not assessable` with the reason. A build that is permanently red
gets switched off, and a checklist nobody can satisfy is worth nothing.

The only verdict it will give is **"no required field is open"**. Not
"compliant" — that word appears nowhere in the profile, and a test keeps it that
way.

### CSAF, SPDX and a German report

```bash
npx cradle-cli scan --vex-format both --sbom-format both --lang de
```

| Flag | What you get |
| :-- | :-- |
| `--vex-format csaf` | `vex.csaf.json` — CSAF 2.0 in the VEX profile, from the same suppressions as `vex.json`. CSAF's `flags[].label` enumerates exactly the five OpenVEX justifications, so nothing is lost in translation |
| `--sbom-format spdx` | `sbom.spdx.json` — SPDX 2.3, same graph, same timestamp, the CycloneDX serial number in its namespace |
| `--lang de` | The report and the pull-request comment in German, with `lang="de"` set. The terminology follows the German text of the regulation: *Schwachstelle*, *Komponente*, *Begründung*, *Unterstützungszeitraum* |

Both exports validate against their official schemas. A file that claims a format
and does not meet it is worse than no file.

### Article 14 reporting drafts

From **11 September 2026**, Article 14 is three obligations with three clocks.

```bash
npx cradle-cli notify GHSA-xvch-5gv4-984h --stage early-warning
```

| Stage | Deadline | From |
| :-- | :-- | :-- |
| `early-warning` | 24 hours | becoming aware |
| `notification` | 72 hours | becoming aware |
| `final` | 14 days | **a corrective or mitigating measure becoming available** — not from becoming aware |

Each draft carries the content its paragraph asks for, filled in from the scan:
the component, its version, the route through your tree, the advisory and its
aliases, the fix where there is one. Everything a lockfile cannot answer — the
Member States the product is placed on, any malicious actors, the version of
*your* product that carries the fix — is a visible `[TO BE COMPLETED]`
placeholder, and the console counts them.

> **cradle does not decide that you owe a report, and it never submits one.**
> Article 14 is about *actively exploited* vulnerabilities. cradle knows an
> advisory exists and that your lockfile resolves the affected version. Whether
> anyone is exploiting it is not something a dependency scanner can know. The
> determination is yours; this writes a file.

### Triage by exploitation

```bash
npx cradle-cli check --sort exploit
```

[EPSS][epss] estimates the probability of exploitation in the next 30 days. The
[CISA KEV][kev] catalogue is evidence that it is already happening. Both appear
as a column in the report and a line in `check`, and this ordering puts
known-exploited first — a medium CISA has evidence about ahead of a critical
nobody has touched, which is the opposite of what sorting by severity says.

**`--fail-on` stays CVSS-based, and is still the default on its own.** A gate
whose threshold moves daily with somebody else's model goes red overnight for
reasons nobody on your team changed. `--no-priority` turns the signals off
without going fully offline. The exploitation feeds receive no package name,
no version, nothing about your project. Only EPSS receives CVE identifiers.
The advisory lookup and npm metadata queries still use package names and versions.

Two opt-in flags add the other dimensions, because severity alone asks the wrong
question for Article 14 — its 24-hour clock starts on *actively exploited*, not
on a score:

```bash
npx cradle-cli check --fail-on never --fail-on-kev    # only active exploitation
npx cradle-cli check --fail-on high --fail-on-epss 0.5
```

A finding fails on any threshold it crosses, and the output names which one,
because a KEV hit is an upgrade today while a severity hit may be a decision to
record.

The two are not equally well behaved, and the paragraph above is the reason.
**`--fail-on-kev` is the safe one**: the catalogue only grows, and an entry means
CISA has evidence someone is exploiting it — going red on that is the point.
**`--fail-on-epss` is the one that bites**: the model re-scores daily, so a build
that passed yesterday can fail today with nothing on your side changed. Use it
knowing that.

Gating on either while `--offline` or `--no-priority` switches the lookup off is
refused rather than silently passing. A gate that cannot see is worse than no
gate.

---

## Checking an SBOM instead of a lockfile

```bash
npx cradle-cli check --from-sbom shipped.cdx.json
```

A lockfile describes what your repository resolves **today**. Two things it
cannot describe:

- **A product that has shipped.** Its tree is frozen, the lockfile has moved on,
  and the SBOM in your technical documentation is what was placed on the market.
  That is the one the support period obliges you to keep watching.
- **A supplier's component.** Their SBOM is often the only description of it you
  will ever have, and you have no lockfile for it at all.

Supply CycloneDX JSON or SPDX 2.3 JSON to `check`, `scan`, `licenses` or
`plan`. Cradle detects the format from the document. For example, convert an
SPDX inventory and check it without a local lockfile.

```bash
npx cradle-cli scan --from-sbom shipped.spdx.json --offline --output-dir converted
npx cradle-cli check --from-sbom shipped.spdx.json --require-complete
npx cradle-cli licenses --from-sbom shipped.spdx.json
```

CycloneDX input needs a named `metadata.component`. SPDX input must identify
one product package via `documentDescribes` or a document relationship.
Package-level dependency links are imported in both directions. The readers
cover the npm inventory subset. Files, external documents and unrelated
metadata are outside the conversion. Cradle never fetches URLs in an SBOM.

Components need an npm package URL and a version for lookup. Unsupported
ecosystems and unidentifiable components appear as resolution notes. Duplicate
references or conflicting identities stop the run. A local scan can recover
the scope and workspace flags stored in Cradle's own exports. External inputs
cannot supply missing development packages. Select a single imported workspace
and pass an explicit `--output-dir` when generating its report.

---

## Commands

```
cradle scan      [path] [--from-sbom <file>] [--include-dev] [--offline] [--no-cache]
                        [--no-priority] [--plan] [--history] [--compare <file>]
                        [--license-policy <file>] [--build-analysis <file>]
                        [--spec-version 1.6|1.7] [--sbom-format cyclonedx|spdx|both]
                        [--vex-format openvex|csaf|both] [--lang en|de]
                        [--workspace <name|all>] [--profile bsi-tr-03183]
                        [--timestamp <iso>] [--serial-number <urn>]
                        [--output-dir <dir>]
cradle analyze-build [path] [--artifact <dir>] [--metadata <file>] [--map <file>]
                        [--bundler auto|vite|esbuild|rollup|webpack] [--match-sources]
                        [--complete-metadata] [--production] [--workspace <name>]
                        [--output-dir <dir>] [--sbom-format cyclonedx|spdx|both]
cradle verify-artifact [path] [--artifact <dir>] [--analysis <file>] [--sbom <file>] [--strict]
cradle compare-builds <before.json> <after.json> [--fail-on <list>]
cradle sbom-quality <sbom.json> [--analysis <file>] [--strict]
cradle check     [path] [--from-sbom <file>]
                        [--fail-on <severity>] [--fail-on-kev] [--fail-on-epss <0-1>]
                        [--baseline | --no-baseline] [--offline] [--no-cache] [--include-dev]
                        [--license-policy <file>] [--require-complete] [--comment-file <file>]
                        [--format text|json|github|markdown|sarif] [--sort severity|exploit]
                        [--workspace <name>] [--profile bsi-tr-03183] [--lang en|de]
                        [--artifact-name <name>] [--no-priority] [--output-dir <dir>]
cradle plan      [path] [--workspace <name>] [--from-sbom <file>] [--include-dev]
                        [--no-priority] [--no-cache] [--output-dir <dir>]
cradle diff      <before> [after] [--fail-on <list>]
cradle licenses  [path] [--policy <file>] [--issues-only] [--include-dev]
                        [--workspace <name>] [--from-sbom <file>]
cradle history   [path] [--limit <count>] [--output-dir <dir>]
cradle suppress  <advisory-id> [path] --justification <category>
                        [--component <purl>] [--note "…"] [--expires <date>]
cradle notify    <advisory-id> [path] --stage early-warning|notification|final
                        [--output <file>]
```

`cradle <command> --help` prints the rest.

### Monorepos

```bash
npx cradle-cli scan --workspace all
```

One report per package, written into that package's own directory, with the
package as the product and only its own dependencies in it. The route starts
where a team can act on it: `@acme/api › fastify › find-my-way` rather than
`acme-monorepo › @acme/api › fastify › find-my-way`.

The per-package graph is **sliced out of the repository-wide one**, never
resolved separately — a monorepo has one lockfile and therefore one resolution,
and two reports about the same code that disagree are worse than one.

`cradle check --workspace <name>` gates a single package, with its baseline in
that package's directory, so a sibling's backlog no longer reddens your gate.
`check --workspace all` is deliberately refused: a gate has one exit code and one
pull-request comment, and neither can honestly speak for several packages.

The workspace graph supports npm, pnpm, Yarn Classic and Yarn Berry. Include
each member's `package.json` in the checkout. Classic uses the declared
workspace patterns. Berry uses the workspace paths in its lockfile. The default
scan scope includes runtime dependencies. `--include-dev` also follows the selected
member's own development dependencies. A sibling's development tools stay out
of its consumers' reports. `plan` and `licenses` accept one workspace name.

### Reproducible output

```bash
npx cradle-cli scan --timestamp 2026-09-26T12:00:00Z --serial-number urn:uuid:11111111-2222-4333-8444-555555555555
```

Use the same timestamp, serial number, inputs and tool version for reproducible
SBOMs. The timestamp needs an explicit time zone. Network responses, VEX
expiry and the optional scan history can change reports independently of
the lockfile.

## Using it as a library

```ts
import { resolveNpm, buildBom } from 'cradle-cli'

const graph = await resolveNpm({ projectDir: process.cwd(), includeDev: false })
const bom = buildBom(graph, {
  specVersion: '1.6',
  timestamp: new Date().toISOString(),
  serialNumber: `urn:uuid:${crypto.randomUUID()}`,
})
```

The ESM entry point also exports `readSbom`, `buildSpdx`, `diffSboms`,
`diffFailures`, `parseLicensePolicy`, `evaluateLicenses`, `planUpgrades`,
`sliceWorkspace`, `buildHistory`, `failingFindings` and `buildSarif` with
TypeScript declarations.

The [build API](docs/artifact-analysis.md#library-api) exports `analyzeBuild`,
`analyzeBuildWithSources`, `parseBuildAnalysis`, `verifyArtifact`,
`compareBuilds` and `sbomQuality`. Core functions return data and never
write reports or print. The optional source comparison can read installed
files from the project directory.

## Requirements

**Node.js 22.9 or newer.** Node 20 reached end of life in April 2026, and a
security tool has no business running on an unsupported runtime.

Four runtime dependencies — [`packageurl-js`][purl], [`semver`][semver],
[`spdx-expression-parse`][spdx] and [`yaml`][yaml] — six including transitives.
They are deliberately **not bundled**, so a security fix in any of them reaches
you without waiting for a cradle release.

## Try it

[`examples/express-service`](examples/express-service) is a project pinned to
deliberately dated dependencies, with a lockfile, a `SECURITY.md`, a config and a
workflow — and no `node_modules`, because cradle reads the lockfile.

```bash
git clone https://github.com/P-hinn/cradle-cli
cd cradle-cli/examples/express-service
npx cradle-cli scan && open .cradle/report.html
```

## What cradle does on your machine

Cradle reads project metadata and writes results to `.cradle/` by default.
OSV (`api.osv.dev`) receives npm package names and versions. Scans request
metadata from `registry.npmjs.org`, and upgrade planning verifies candidate
versions there. EPSS (`api.first.org`) receives CVE IDs. Cradle downloads the
public KEV catalogue from `www.cisa.gov` and matches it locally.

Use `--no-priority` to skip EPSS and KEV. Use `scan --offline` or
`check --offline` to skip all Cradle network requests. `history`, `diff` and
`licenses` always run offline. Build analysis, file verification, build comparison
and SBOM quality review are also local. The optional `--match-sources` check
reads selected npm module files to compare their hashes. `--no-cache` bypasses the advisory cache.
`cradle suppress` uses `git config --get user.email` when no `--author` is
supplied. There is no telemetry. See [SECURITY.md](SECURITY.md).

## Releasing

Add a version section to [CHANGELOG.md](CHANGELOG.md), then run the checks
in [CONTRIBUTING.md](CONTRIBUTING.md). On a clean branch, `npm version patch`
(or `minor` or `major`) synchronizes the release references and creates the
version tag. Push the branch, wait for the CI matrix, then push the exact tag.

The [release workflow](.github/workflows/release.yml) validates the version,
installs the packed CLI in an isolated project, type-checks a library consumer
and compares Cradle's CycloneDX and SPDX inventories before publishing.
GitHub Actions uses npm trusted publishing for `P-hinn/cradle-cli` and
`release.yml`, with OIDC provenance. The GitHub release includes both formats
for production and development-inclusive installs, plus the HTML report.

**Published versions and exact version tags are immutable.** On a retry, an
existing npm release must have the same `gitHead` as the tag. Updating the
major Action alias after a successful release does not trigger a publish.

## Contributing

Issues and pull requests welcome. [`CONTRIBUTING.md`](CONTRIBUTING.md) has the
setup, the commands that make up the gate, and how to add a lockfile
fixture — which is the most useful contribution there is, because a lockfile
shape cradle gets wrong is a bug report with a fix attached.

[`SPEC.md`](SPEC.md) is the working specification — what was decided, and why —
and is worth reading before changing behaviour. It is in German; this README is
authoritative for users.

Security reports go through [`SECURITY.md`](SECURITY.md), not the issue tracker.
Everyone taking part is covered by the
[Code of Conduct](CODE_OF_CONDUCT.md).

Every push and pull request runs the full gate on Node 22 and 24 across Linux,
macOS and Windows, then scans the example project with the freshly built CLI.
CodeQL and OpenSSF Scorecard run alongside it — for a tool whose subject is
supply-chain evidence, publishing its own score is the least it can do.

---

## Legal note

cradle is a technical aid for documentation and process. **It is not legal
advice, not a conformity assessment, and not a declaration of conformity.**
Whether a product meets Regulation (EU) 2024/2847 is not something this or any
tool decides. The harmonised standards for the CRA are not final at the time of
writing.

Nothing cradle produces makes anyone compliant. It makes it easier to show what
you shipped and what you decided about it — which is the tedious part, not the
hard part.

## Licence

[Apache-2.0](LICENSE).

[cra]: https://eur-lex.europa.eu/eli/reg/2024/2847/oj/eng
[openvex]: https://github.com/openvex/spec
[openvex-schema]: https://github.com/openvex/spec/blob/main/openvex_json_schema.json
[syft]: https://github.com/anchore/syft
[grype]: https://github.com/anchore/grype
[trivy]: https://github.com/aquasecurity/trivy
[cdxgen]: https://github.com/CycloneDX/cdxgen
[cdxnpm]: https://github.com/CycloneDX/cyclonedx-node-npm
[bsi]: https://bsi.bund.de/dok/TR-03183-en
[epss]: https://www.first.org/epss/
[kev]: https://www.cisa.gov/known-exploited-vulnerabilities-catalog
[purl]: https://github.com/package-url/packageurl-js
[semver]: https://github.com/npm/node-semver
[spdx]: https://github.com/jslicense/spdx-expression-parse.js
[yaml]: https://github.com/eemeli/yaml
