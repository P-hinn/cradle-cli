import type { Match } from './identity.js'
import type { ModuleObservation } from './types.js'

interface Observation {
  match: Match
  evidence: ModuleObservation
  /** A map path alone cannot settle this competing installation. */
  needsSupport: boolean
  /** One module-level contribution in the same file supports the map path. */
  renderedBy?: string
}

// Scope the join to the output, published name and full package-relative file.
// Do not use basenames, version frequency or the absence of another candidate.
function key({ match, evidence }: Observation, artifact = evidence.artifact) {
  if (!artifact) return
  const path = evidence.module.split('/')
  const start = path.lastIndexOf('node_modules') + 1
  // A workspace module can join on its full project-relative path.
  // Never infer its installation from a path suffix.
  if (start === 0)
    return match.reason ? undefined : JSON.stringify([artifact, match.name, null, evidence.module])
  const tail = path.slice(start + (path[start]?.startsWith('@') ? 2 : 1)).join('/')
  if (!tail) return
  return JSON.stringify([artifact, match.name, tail])
}

/** A mapped position may lack the physical installation prefix. A unique
 * contributing module in the same asset can supply it. Keep both identifiers
 * so that the inference is distinguishable from a direct source path match. */
export function corroborate(observations: Observation[]): Observation[] {
  const needsRender = ({ evidence, match, needsSupport }: Observation) =>
    evidence.signal === 'mapped' && (match.reason === 'ambiguous-installation' || needsSupport)
  const needed = new Set<string>()
  for (const entry of observations) {
    if (!needsRender(entry)) continue
    const id = key(entry)
    if (id) needed.add(id)
  }
  if (!needed.size) return observations
  const renders = new Map<string, Observation | null>()
  for (const entry of observations) {
    if (entry.evidence.signal !== 'rendered') continue
    // A competing multi-file contribution rules out a unique join but
    // cannot supply a concrete file for a positive inference.
    for (const artifact of entry.evidence.candidateArtifacts ?? []) {
      const id = key(entry, artifact)
      if (id && needed.has(id)) renders.set(id, null)
    }
    const id = key(entry)
    if (!id || !needed.has(id)) continue
    const prior = renders.get(id)
    const ambiguous =
      entry.match.reason ||
      entry.match.candidates.length !== 1 ||
      prior === null ||
      (prior && prior.evidence.module !== entry.evidence.module)
    renders.set(id, ambiguous ? null : entry)
  }
  return observations.map((entry) => {
    if (!needsRender(entry)) return entry
    const id = key(entry)
    const match = id ? renders.get(id) : undefined
    const candidate = match?.match.candidates[0]
    if (!match || !candidate || !entry.match.candidates.includes(candidate)) return entry
    // Never replace a concrete path just because a different installation
    // of the same package contributed to this output.
    if (!entry.match.reason) return { ...entry, renderedBy: match.evidence.origin }
    return {
      match: match.match,
      needsSupport: entry.needsSupport,
      renderedBy: match.evidence.origin,
      evidence: {
        ...entry.evidence,
        sourceModule: entry.evidence.module,
        module: match.evidence.module,
        reliability: 'moderate',
        detail: `${entry.evidence.detail} Installation inferred from the matching output contribution in ${match.evidence.origin}.`,
      },
    }
  })
}
