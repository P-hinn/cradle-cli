import type { Match } from './identity.js'
import type { ModuleObservation } from './types.js'

interface Observation {
  match: Match
  evidence: ModuleObservation
}

// Scope the join to the output, published name and full package-relative file.
// Do not use basenames, version frequency or the absence of another candidate.
function key({ match, evidence }: Observation) {
  if (!evidence.artifact) return
  const path = evidence.module.split('/')
  const start = path.lastIndexOf('node_modules') + 1
  if (start === 0) return
  const tail = path.slice(start + (path[start]?.startsWith('@') ? 2 : 1)).join('/')
  if (!tail) return
  return JSON.stringify([evidence.artifact, match.name, tail])
}

/** A mapped position may lack the physical installation prefix. A unique
 * contributing module in the same asset can supply it. Keep both identifiers
 * so that the inference is distinguishable from a direct source path match. */
export function corroborate(observations: Observation[]): Observation[] {
  const renders = new Map<string, Observation | null>()
  for (const entry of observations) {
    if (entry.evidence.signal !== 'rendered') continue
    const id = key(entry)
    if (!id) continue
    const prior = renders.get(id)
    const ambiguous =
      entry.match.reason ||
      entry.match.candidates.length !== 1 ||
      prior === null ||
      (prior && prior.evidence.module !== entry.evidence.module)
    renders.set(id, ambiguous ? null : entry)
  }
  return observations.map((entry) => {
    if (entry.evidence.signal !== 'mapped' || entry.match.reason !== 'ambiguous-installation')
      return entry
    const id = key(entry)
    const match = id ? renders.get(id) : undefined
    const candidate = match?.match.candidates[0]
    if (!match || !candidate || !entry.match.candidates.includes(candidate)) return entry
    return {
      match: match.match,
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
