/**
 * Library entry point.
 *
 * `core/` functions take their inputs as arguments and return values. They read
 * the project directory where they must — resolving a tree means reading a
 * lockfile — but they never write files and never print. Output and file writing
 * live in `cli/`. See SPEC.md §8.
 */

export {
  baselineKey,
  diffAgainstBaseline,
  parseBaseline,
  serializeBaseline,
  toBaseline,
} from './core/baseline/diff.js'
export { analyzeBuild, analyzeBuildWithSources } from './core/build/analyze.js'
export {
  BUILD_CHANGES,
  type BuildChange,
  type BuildComparison,
  type BuildInputDelta,
  type BuildOutputChange,
  buildFailures,
  compareBuilds,
} from './core/build/compare.js'
export { parseBuildAnalysis } from './core/build/document.js'
export type { BuildProvenance } from './core/build/provenance.js'
export {
  type QualityRow,
  qualityFailures,
  type SbomQuality,
  sbomQuality,
} from './core/build/quality.js'
export type { ArtifactRequirementResult, ArtifactRequirements } from './core/build/requirements.js'
export type {
  ArtifactRecord,
  BuildAnalysis,
  BuildComponent,
  BuildEvidence,
  BuildInput,
  BuildInputFile,
  BuildIssue,
  BuildMethod,
  BuildSignal,
  BuildState,
  Bundler,
  DetachedSourceMap,
  MetadataDocument,
  Reliability,
} from './core/build/types.js'
export { BUILD_STATES } from './core/build/types.js'
export {
  type ArtifactCoverage,
  type ArtifactVerification,
  artifactCoverage,
  type FileAttribution,
  type FileDelta,
  type OutputAttribution,
  verifyArtifact,
} from './core/build/verify.js'
export { CradleError } from './core/errors.js'
export {
  buildHistory,
  type HistoryPoint,
  parseSnapshot,
  type ScanSnapshot,
  scanSnapshot,
} from './core/history.js'
export { type Detection, detectPackageManager } from './core/resolve/detect.js'
export { buildGraph, type RawPackage, type RootManifest } from './core/resolve/graph.js'
export { readManifest } from './core/resolve/manifest.js'
export { type ResolveNpmOptions, resolveNpm } from './core/resolve/npm.js'
export { type ResolvePnpmOptions, resolvePnpm } from './core/resolve/pnpm.js'
export { sliceWorkspace, workspaceNames } from './core/resolve/workspace.js'
export {
  parseBerryLockfile,
  parseClassicLockfile,
  type ResolveYarnOptions,
  resolveYarn,
} from './core/resolve/yarn.js'
export { assignBomRefs, type BomRefCandidate } from './core/sbom/bomref.js'
export { type BuildBomOptions, buildBom } from './core/sbom/cyclonedx.js'
export {
  CHANGE_KINDS,
  type ChangeKind,
  diffFailures,
  diffSboms,
  type PackageChange,
  type PackageSnapshot,
  type SbomDiff,
} from './core/sbom/diff.js'
export { parseIntegrity } from './core/sbom/hash.js'
export { normalizeLicense, toCycloneDx } from './core/sbom/license.js'
export {
  evaluateLicenses,
  type LicenseDecision,
  type LicenseEntry,
  type LicensePolicy,
  type LicenseReason,
  type LicenseReport,
  parseLicensePolicy,
} from './core/sbom/policy.js'
export { exactNpmPurl, npmPurl } from './core/sbom/purl.js'
export { type ReadSbomOptions, readCycloneDx, readSbom } from './core/sbom/read.js'
export { type BuildSpdxOptions, buildSpdx, type SpdxDocument } from './core/sbom/spdx.js'
export { applyVex, expiringSoon, type VexApplication } from './core/vex/apply.js'
export {
  emptyDocument,
  isJustification,
  parseDocument,
  serializeDocument,
  upsertStatement,
} from './core/vex/document.js'
export { MemoryCache, NULL_CACHE, type VulnCache } from './core/vulns/cache.js'
export { type CvssScore, scoreCvssV3 } from './core/vulns/cvss.js'
export { countBySeverity, resolveFindings } from './core/vulns/findings.js'
export {
  failingFindings,
  type GateFailure,
  type GateReason,
  type GateThresholds,
} from './core/vulns/gate.js'
export { type OsvClientOptions, type OsvQuery, packageKey, queryOsv } from './core/vulns/osv.js'
export type * from './core/vulns/osv-types.js'
export { planUpgrades, type UpgradePlan, type UpgradeStep } from './core/vulns/plan.js'
export {
  findingsWithoutFix,
  type Recommendation,
  recommendUpgrades,
} from './core/vulns/recommend.js'
export { atOrAbove, normalizeSeverity, severityRank } from './core/vulns/severity.js'
export { embedJson, escapeHtml, safeUrl } from './report/escape.js'
export { buildReport, type ReportInput } from './report/html.js'
export {
  buildPullRequestComment,
  COMMENT_MARKER,
  type PullRequestCommentInput,
} from './report/markdown.js'
export { buildSarif, type SarifLog, type SarifOptions } from './report/sarif.js'
export * from './types/index.js'
export { TOOL_NAME, TOOL_VERSION } from './version.generated.js'
