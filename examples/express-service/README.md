# Example: a service with a backlog

A small project pinned to deliberately dated dependencies, so there is something
real to report. Everything here is what a project adopting cradle would actually
have: a lockfile, a `SECURITY.md`, a `.cradle/config.json`, a license policy and a workflow.

There is no `node_modules` and no source code — cradle reads the lockfile, so
neither is needed.

## Try it

```bash
cd examples/express-service
npx cradle-cli scan --plan --history --sbom-format both --license-policy license-policy.json
npx cradle-cli diff .cradle/sbom.spdx.json --fail-on any
npx cradle-cli licenses --policy license-policy.json
npx cradle-cli history
```

Open `.cradle/report.html`. The two inventories should agree on four production
components. Follow the link from `debug` to `ms` and back in the component
table. The policy covers those declared licenses. The online findings for
`lodash` and `minimist` depend on current advisories. Review the target checks
in `.cradle/plan.json`. Cradle leaves the example lockfile unchanged.

For an offline run, use `scan --offline --history --sbom-format both` and
`check --offline --license-policy license-policy.json`. The license policy
still applies and the vulnerability count remains unknown.

## Then adopt the gate

Running the gate on a project with a backlog fails, which is correct and also
useless:

```bash
npx cradle-cli check          # exit 1
```

Accept what is there today, and the gate starts reporting only what is new:

```bash
npx cradle-cli check --baseline   # writes .cradle/baseline.json
npx cradle-cli check              # exit 0
```

## Then rule on one

The example contains no application code. For a VEX exercise, suppose a team
has reviewed its real CLI wrapper and verified the affected path cannot run.
The team could record that decision with the following command.

```bash
npx cradle-cli suppress CVE-2021-44906 \
  --justification vulnerable_code_not_in_execute_path \
  --note "argv is only ever parsed from our own CI wrapper." \
  --expires 2027-03-31
```

`.cradle/vex.json` now carries a dated, attributed statement, and the report
moves that finding into its own section with the reason attached — visible, so a
reviewer can disagree.

## What to commit

`.cradle/config.json`, `.cradle/vex.json` and `.cradle/baseline.json` record
decisions and belong in git. Commit the reviewed `license-policy.json` as well. The SBOM, findings, report
and local history stay outside version control.
