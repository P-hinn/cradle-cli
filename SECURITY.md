# Security policy

## Reporting a vulnerability

Please report security issues privately rather than in a public issue.

- **GitHub:** [open a private advisory](https://github.com/P-hinn/cradle-cli/security/advisories/new)
- **Email:** contact@philippniestroj.com

Please include the version of `cradle-cli`, the package manager and lockfile
version involved, and a way to reproduce the problem. A project that triggers it
is worth more than a description.

You will get an acknowledgement within **5 working days**. If the report is
confirmed, expect an assessment within **14 days** and a fix or a documented
mitigation before any public disclosure. Credit is given unless you would rather
stay anonymous.

## What is in scope

`cradle` reads lockfiles and supplied SBOMs, queries advisory and registry
services, and writes an HTML report. The report is opened locally and forwarded by email, so it runs with
the reader's `file://` origin. Anything that gets attacker-controlled content out
of that report and into execution is in scope, in particular:

- content from a package name, an advisory summary or a reference URL escaping
  its escaping in `report.html`
- a lockfile that makes cradle read or write outside the project directory
- a crafted advisory that makes cradle report a vulnerable dependency as clean

Findings that a dependency of a *scanned* project is vulnerable are not
vulnerabilities in cradle — that is the tool working.

## What cradle does on your machine

Cradle checks UTF-8 when decoding local text files and JSON responses.
Unreadable cache entries count as misses. Missing optional data, such as a
license in an unreadable installed manifest, remains unknown. JSON can
start with one byte order mark as described in
[RFC 8259, section 8.1](https://www.rfc-editor.org/rfc/rfc8259#section-8.1).

Cradle checks for duplicate names when reading JSON, including equivalent
escapes. Some parsers discard all but the last occurrence. Reject ambiguous
documents before passing pre-parsed objects to the library. See
[RFC 8259, section 4](https://www.rfc-editor.org/rfc/rfc8259#section-4).

The CLI uses the following local and network resources.

| Capability | Where | Purpose |
| :-- | :-- | :-- |
| Read project data | Lockfiles, package and workspace manifests, installed manifests, disclosure policy and `.cradle/` | Resolve dependency identities and licenses, read configuration, baseline, VEX statements and local history |
| Read build data | Local build exports, selected artifact directories, maps and saved analysis documents | Attribute package contributions and compare file hashes. Optional `--match-sources` and `--review-versions` also read bounded local module files under npm, pnpm and Yarn installations |
| Read supplied files | SBOMs and license policies passed to the CLI | Compare inventories or assess a particular release. Cradle does not dereference SBOM URLs |
| Write files | `.cradle/`, `--output-dir`, `--comment-file`, `notify --output` and the local advisory cache | Save requested evidence, decisions and optional aggregate history |
| OSV | `api.osv.dev` | Query package names, ecosystem and versions, including upgrade candidates. Fetch advisory details by ID |
| npm | `registry.npmjs.org` | Request package and version metadata for deprecation and release dates. Verify exact upgrade targets |
| EPSS | `api.first.org` | Request scores by CVE ID |
| KEV | `www.cisa.gov` | Download the public catalogue and match CVE IDs locally |
| Child process | `git config --get user.email` | Attribute `cradle suppress` if no `--author` is supplied |

**Private package names and versions can reach public services in online mode.**
Workspace selection limits OSV queries to dependencies in the selected
graphs and any upgrade candidates under review. This can include private
workspace packages used by another selected member. An unscoped scan
queries the repository graph.

Use a locally installed CLI with `scan --offline` or `check --offline` to skip
all Cradle network requests. `licenses`, `history` and `diff` always operate
locally. `analyze-build`, `verify-artifact`, `compare-builds` and `sbom-quality`
are also offline. Upgrade planning requires network access. `--no-priority` disables the
EPSS and KEV requests only. `--no-cache` bypasses cached advisory details,
EPSS, KEV and npm maintenance facts. Keep `CRADLE_CACHE_DIR` private to
trusted jobs. Cache validation checks structure and freshness. A writer
with access to the cache can still change its contents.

Review generated files before sharing them. Reports may contain project and
package identifiers, dependency paths, contact details, VEX decisions and
supplier metadata. History records identify the product and contain aggregate
counts. CLI exports can include package labels in `cradle:resolution:notes`
even for components omitted from the resulting inventory. That field does
not include free-form notes or requester paths. The CLI has no telemetry and never executes suggested install commands.

## Artifact evidence

Project configuration, JavaScript bundles and package scripts are never
executed by build analysis. Cradle does not fetch remote maps or load URLs
from metadata. The CLI rejects symlinks within a measured artifact tree
or private map tree and uses a separate output directory. Review the
[limits and input rules](docs/artifact-analysis.md) before analyzing large
or untrusted trees. Use an isolated, read-only snapshot for inputs and
keep a trusted copy of `analysis.json` apart from the files being verified.

The optional local comparison derives candidate installation directories
from the graph. It checks ordinary files in the project, including physical
pnpm store directories. It does not follow package symlinks, open Yarn PnP
archives, or run a package manager. Embedded sources can be stale. Review
version conflicts against the exact installation used by the build.

When reloading an analysis, Cradle checks whether its observations fit
the recorded inputs, providers and file measurements. It cannot determine
whether the author of the document made an accurate measurement.

A digest can establish equality with a previous measurement. It does not
authenticate the supplier or the initial evidence. A valid map can point
to unrelated code. An incomplete inventory cannot justify excluding a
dependency. Do not waive vulnerability or license reviews solely because
a package was absent from the confirmed SBOM.

With `--map-dir`, keep the mirror outside the files deployed to users.
The analysis contains map paths and hashes. The analyzer omits source
text and bundle contents. Reports can disclose module paths, package
identities and metadata diagnostics. Original maps may themselves contain
source code. Review them separately before distribution.

`--review-versions` enables `--match-sources`. For competing installations
it checks for a unique source match or a matching module contribution.
If several releases contain the same bytes and both the map and build
export identify the wrong release, this check can still confirm it.
Keep the original build inputs and exports together.

`--review-reexports` inspects text already embedded in local source maps.
It does not load a source path or run code. A stale or inaccurate copy of
the text can cause a real component to lose its only confirmation.

`--require-binding` compares Cradle's inventory header and installation
traces with a supplied snapshot. Keep the snapshot under separate access
control. A party able to replace both files can generate a consistent pair.
Commands using an implicit `.cradle` directory reject a link at that
directory. Treat an explicitly supplied `--output-dir` as a trusted path.
Cradle checks the planned file destinations before replacing reports,
including conditional CSAF output when there are effective suppressions.
Directory checks and file-by-file replacement assume a stable local tree.
They provide no protection against concurrent changes to parent directories
or a transaction across an entire report set.

## Supported versions

Only the latest published version receives fixes.
