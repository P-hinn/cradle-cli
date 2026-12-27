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
  /** Optional hash of the embedded source, never the source text itself. */
  sourceSha256?: string
  /** Installation file with identical bytes after comparing all installed candidates. */
  matchedSource?: string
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
  maps?: readonly BuildInputFile[]
  method?: BuildMethod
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
  directory: string
  completeMetadata: boolean
  artifacts: ArtifactRecord[]
  inputs: { path: string; provider: BuildEvidence['provider']; sha256?: string }[]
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
  /** External specifiers have package semantics, unlike arbitrary file paths. */
  specifier?: boolean
  sourceConflict?: string
  identity?: { name: string; version: string }
}
export interface AdapterOutput {
  provider: Bundler
  modules: ModuleObservation[]
  outputs: string[]
  issues: BuildIssue[]
  /** Only adapters exposing per-module output data may support a closed inventory. */
  canClose: boolean
}
export interface AdapterContext {
  origin: string
  /** Find a local output using the build directory, without a basename heuristic. */
  find: (path: string) => ArtifactRecord | undefined
}
export interface BuildAdapter {
  provider: Bundler
  matches: (data: unknown) => boolean
  read: (data: unknown, context: AdapterContext) => AdapterOutput
}
