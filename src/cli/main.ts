import { CradleError } from '../core/errors.js'
import { TOOL_VERSION } from '../version.generated.js'
import { runAnalyzeBuild } from './analyze-build.js'
import { runCompareBuilds, runSbomQuality, runVerifyArtifact } from './build-review.js'
import { type CheckDependencies, runCheck } from './check.js'
import { runDiff } from './diff.js'
import { runHistory } from './history.js'
import { runLicenses } from './licenses.js'
import { type NotifyDependencies, runNotify } from './notify.js'
import { runPlan } from './plan.js'
import { runScan, type ScanDependencies } from './scan.js'
import { runSuppress, type SuppressDependencies } from './suppress.js'

const HELP = `cradle — SBOM, findings and a CRA readiness report for npm projects

Usage:
  cradle <command> [options]

Commands:
  analyze-build    Reconstruct local artifact composition from build evidence
  verify-artifact  Check emitted files against a saved build analysis
  compare-builds   Compare file changes, package versions and evidence
  sbom-quality     Inspect SBOM fields and coverage of confirmed packages
  scan             Resolve dependencies and write an SBOM to .cradle/
  plan             Check upgrade candidates and suggest next steps
  history          Show local scan trends and changes in active findings
  licenses         Inventory licenses and enforce an offline policy
  diff             Compare two CycloneDX or SPDX inventories offline
  check            Fail CI on findings that are new since the baseline
  suppress         Record why a finding does not apply, as an OpenVEX statement
  notify           Draft a CRA Article 14 report for one advisory

Options:
  -h, --help      Show this help
  -v, --version   Print the version

Run 'cradle <command> --help' for command-specific options.
`

/**
 * Exit codes are part of the contract, so CI can tell a security result from a
 * broken run: 0 clean, 1 findings over the threshold, 2 tool error (SPEC.md §6.4).
 */
export async function main(
  argv: string[],
  stdout: NodeJS.WritableStream,
  stderr: NodeJS.WritableStream,
  /** Injection point for tests; production passes nothing. */
  dependencies: ScanDependencies &
    SuppressDependencies &
    CheckDependencies &
    NotifyDependencies = {},
): Promise<number> {
  const [command, ...rest] = argv

  if (command === undefined || command === '--help' || command === '-h') {
    stdout.write(HELP)
    return 0
  }
  if (command === '--version' || command === '-v') {
    stdout.write(`${TOOL_VERSION}\n`)
    return 0
  }

  try {
    switch (command) {
      case 'verify-artifact':
        return await runVerifyArtifact(rest, stdout)
      case 'compare-builds':
        return await runCompareBuilds(rest, stdout)
      case 'sbom-quality':
        return await runSbomQuality(rest, stdout)
      case 'analyze-build':
        return await runAnalyzeBuild(rest, stdout, dependencies)
      case 'scan':
        return await runScan(rest, stdout, dependencies)
      case 'suppress':
        return await runSuppress(rest, stdout, dependencies)
      case 'plan':
        return await runPlan(rest, stdout, dependencies)
      case 'history':
        return await runHistory(rest, stdout)
      case 'licenses':
        return await runLicenses(rest, stdout)
      case 'diff':
        return await runDiff(rest, stdout)
      case 'check':
        return await runCheck(rest, stdout, dependencies)
      case 'notify':
        return await runNotify(rest, stdout, dependencies)
      default:
        stderr.write(
          `cradle: unknown command '${command}'.\nRun 'cradle --help' to see the available commands.\n`,
        )
        return 2
    }
  } catch (error) {
    stderr.write(formatError(error))
    return 2
  }
}

function formatError(error: unknown): string {
  if (error instanceof CradleError) {
    return `\ncradle: ${error.message}\n  -> ${error.hint}\n\n`
  }
  // parseArgs throws plain TypeErrors for bad flags; its messages are already clear.
  const message = error instanceof Error ? error.message : String(error)
  return `\ncradle: ${message}\n  -> Run 'cradle --help', or open an issue if this looks like a bug.\n\n`
}
