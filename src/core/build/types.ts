import type { DependencyGraph } from '../../types/index.js'
import type { RootManifest } from '../resolve/graph.js'

export const BUILD_STATES = [
  'DECLARED',
  'RESOLVED',
  'BUILD_INCLUDED',
  'ARTIFACT_CONFIRMED',
  'EXCLUDED',
  'UNKNOWN',
] as const
export type BuildState = (typeof BUILD_STATES)[number]
export type BuildMethod = 'lockfile' | 'metadata' | 'sourcemap' | 'combined'
export type Bundler = 'esbuild' | 'vite' | 'rollup' | 'webpack'
export type Reliability = 'strong' | 'moderate' | 'weak'
export type BuildSignal =
  | 'declared'
  | 'resolved'
  | 'input'
  | 'facade'
  | 'rendered'
  | 'zero'
  | 'external'
  | 'mapped'
  | 'listed'
  | 'copied'
  | 'discarded'
  | 'unbound'

export interface BuildEvidence {
  /** The document or file that supplied this observation. */
  origin: string
  provider: Bundler | 'manifest' | 'lockfile' | 'sourcemap' | 'artifact' | 'installation'
  signal: BuildSignal
  reliability: Reliability
  /** Contradicted observation retained for inspection, excluded from occurrence claims. */
  disputed?: true
  detail: string
  module?: string
  /** Original normalized source identifier when a matching output contribution disambiguated it. */
  sourceModule?: string
  /** Hash of an embedded source or a verified file copy, never the source text itself. */
  sourceSha256?: string
  /** Installation file whose bytes match the source or a named output copy. */
  matchedSource?: string
  /** How a shipped package selected its JSON data entry. */
  dataEntry?: 'index' | 'main' | 'exports'
  /** Verified chunk files, without an assertion for any individual file. */
  candidateArtifacts?: string[]
  artifact?: string
  bytes?: number
  /** Count of mapped positions, never an estimate of bytes or lines. */
  positions?: number
}

export interface BuildComponent {
  ref: string
  name: string
  version: string | null
  location: string | null
  /** Most specific supported milestone, or UNKNOWN for a contested identity. */
  state: BuildState
  /** Milestones survive conflicting evidence. */
  stages: BuildState[]
  /** Resolution and build membership do not prove delivery. */
  delivery: 'confirmed' | 'excluded' | 'unknown'
  evidence: BuildEvidence[]
  conflicts: string[]
  uncertainties: string[]
}
export interface BuildIssue {
  code: string
  origin: string
  detail: string
}

export interface ArtifactRecord {
  path: string
  bytes: number
  sha256: string
  kind: 'code' | 'asset' | 'map' | 'metadata'
}
export interface BuildInputFile {
  /** POSIX path relative to the selected artifact directory. */
  path: string
  content: Uint8Array | string
}
export interface DetachedSourceMap extends BuildInputFile {
  /** Original path of a private map relative to the artifact directory.
   * Its physical path remains project-relative and is recorded as the origin. */
  artifactPath?: string
}
export interface MetadataDocument {
  /** Relative to the project. Module IDs are data, never paths to read. */
  path: string
  data: unknown
  bundler?: Bundler
  /** Digest of original input bytes, if available. */
  sha256?: string
}
export interface BuildInput {
  graph: DependencyGraph
  /** Project-relative artifact directory. */
  directory: string
  artifacts: readonly BuildInputFile[]
  manifests?: readonly { path: string; manifest: RootManifest; sha256?: string }[]
  lockfile?: string
  lockfileSha256?: string
  metadata?: readonly MetadataDocument[]
  /** Additional detached maps, relative to the project directory. */
  maps?: readonly DetachedSourceMap[]
  method?: BuildMethod
  /** Treat mapped ESM forwarding modules as possible generated interop code. */
  reviewReexports?: boolean
  /** Require byte or output corroboration for mappings to competing installations. */
  reviewVersions?: boolean
  /** Explicit assertion by the operator that one metadata file covers this whole build. */
  completeMetadata?: boolean
}
export interface BuildAnalysis {
  schemaVersion: 1
  kind: 'cradle-build'
  project: { name: string; version: string }
  scope: 'all' | 'production'
  graphSha256: string
  method: BuildMethod
  /** Present only when reviewing embedded sources for pure ESM re-exports. */
  reviewReexports?: true
  /** Present only when reviewing competing installations. */
  reviewVersions?: true
  directory: string
  completeMetadata: boolean
  artifacts: ArtifactRecord[]
  inputs: {
    path: string
    provider: BuildEvidence['provider']
    sha256?: string
    artifactPath?: string
  }[]
  components: BuildComponent[]
  issues: BuildIssue[]
  summary: {
    states: Record<BuildState, number>
    confirmed: number
    excluded: number
    unresolved: number
    conflicts: number
  }
}

/** Internal adapter contract. Adapters only report observations, never resolve identities. */
export interface ModuleObservation extends BuildEvidence {
  module: string
  /** Deferred until after installation matching and output corroboration. */
  reexportOnly?: true
  /** External specifiers have package semantics, unlike arbitrary file paths. */
  specifier?: boolean
  /** Private handoff from the local matcher to the attribution pass. */
  matchedRef?: string
  /** Competing byte matches can contradict an inferred path without choosing one. */
  matchingRefs?: string[]
  sourceConflict?: string
  identity?: { name: string; version: string }
}
/** Source names are untrusted hints. Only an installation in the graph
 * can supply the lookup root for a comparison. */
export interface AssetSource {
  provider: Bundler
  origin: string
  file: ArtifactRecord
  source: string | null
}
export interface AdapterOutput {
  provider: Bundler
  modules: ModuleObservation[]
  assetSources?: AssetSource[]
  outputs: string[]
  issues: BuildIssue[]
  /** Only adapters exposing per-module output data may support a closed inventory. */
  canClose: boolean
  /** Why a legitimate but partial export cannot prove absence. */
  incompleteReason?: string
}
export interface AdapterContext {
  origin: string
  inspectCopies?: boolean
  /** Find a local output using the build directory, without a basename heuristic. */
  find: (path: string) => ArtifactRecord | undefined
}
export interface BuildAdapter {
  provider: Bundler
  matches: (data: unknown) => boolean
  read: (data: unknown, context: AdapterContext) => AdapterOutput
}
