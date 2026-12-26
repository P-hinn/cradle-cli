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

The CLI uses the following local and network resources.

| Capability | Where | Purpose |
| :-- | :-- | :-- |
| Read project data | Lockfiles, package and workspace manifests, installed manifests, disclosure policy and `.cradle/` | Resolve dependency identities and licenses, read configuration, baseline, VEX statements and local history |
| Read supplied files | SBOMs and license policies passed to the CLI | Compare inventories or assess a particular release. Cradle does not dereference SBOM URLs |
| Write files | `.cradle/`, `--output-dir`, `--comment-file`, `notify --output` and the local advisory cache | Save requested evidence, decisions and optional aggregate history |
| OSV | `api.osv.dev` | Query package names, ecosystem and versions, including upgrade candidates. Fetch advisory details by ID |
| npm | `registry.npmjs.org` | Request package and version metadata for deprecation and release dates. Verify exact upgrade targets |
| EPSS | `api.first.org` | Request scores by CVE ID |
| KEV | `www.cisa.gov` | Download the public catalogue and match CVE IDs locally |
| Child process | `git config --get user.email` | Attribute `cradle suppress` if no `--author` is supplied |

**Private package names and versions can reach public services in online mode.**
Use a locally installed CLI with `scan --offline` or `check --offline` to skip
all Cradle network requests. `licenses`, `history` and `diff` always operate
locally. Upgrade planning requires network access. `--no-priority` disables the
EPSS and KEV requests only. `--no-cache` bypasses cached advisory data.

Review generated files before sharing them. Reports may contain project and
package identifiers, dependency paths, contact details, VEX decisions and
supplier metadata. History records identify the product and contain aggregate
counts. The CLI has no telemetry and never executes suggested install commands.

## Supported versions

Only the latest published version receives fixes.
