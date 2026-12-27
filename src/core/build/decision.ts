import type { BuildAnalysis, BuildComponent, BuildEvidence, BuildState } from './types.js'
import { BUILD_STATES } from './types.js'

export const sortedUnique = (values: string[]) => [...new Set(values)].sort()

/** Make a decision from observations, retaining lower milestones on abstention. */
export function decide(component: BuildComponent, closed: boolean) {
  const { evidence, conflicts, uncertainties } = component
  const has = (signal: BuildEvidence['signal']) => evidence.some((e) => e.signal === signal)
  const included = evidence.filter((e) => e.signal === 'rendered')
  const mapped = evidence.filter((e) => e.signal === 'mapped' || e.signal === 'copied')
  const negative = evidence.filter((e) => e.signal === 'zero' || e.signal === 'discarded')
  const stages: BuildState[] = []
  if (has('declared')) stages.push('DECLARED')
  if (has('resolved')) stages.push('RESOLVED')
  if (included.length) stages.push('BUILD_INCLUDED')
  if (mapped.length) stages.push('ARTIFACT_CONFIRMED')
  const positive = [...included, ...mapped]
  // Scope contradictions to the reported module and output. A clean
  // occurrence in another chunk remains valid even when this one is disputed.
  const zeros = new Map(
    negative
      .filter((e) => e.signal === 'zero')
      .map((e) => [JSON.stringify([e.module, e.artifact]), e]),
  )
  const discarded = new Map(
    negative.filter((e) => e.signal === 'discarded').map((e) => [e.module, e]),
  )
  for (const match of positive) {
    const opposed =
      discarded.get(match.module) ?? zeros.get(JSON.stringify([match.module, match.artifact]))
    if (opposed) {
      match.disputed = true
      conflicts.push(
        `Contradictory output evidence for ${match.module} in ${match.artifact} (${match.origin}, ${opposed.origin}).`,
      )
    }
  }
  if (has('unbound'))
    uncertainties.push('An observation could not be tied to a unique installation or output.')
  if (mapped.some((e) => e.sourceModule && !e.matchedSource))
    uncertainties.push(
      'The mapped installation relies on a unique matching module contribution in this output.',
    )
  if (mapped.some((e) => e.matchedSource))
    uncertainties.push(
      'The local installation and embedded source are assumed to describe the same build.',
    )
  if (has('external')) uncertainties.push('External imports may still be required at runtime.')
  if (negative.length && positive.length === 0 && !closed)
    uncertainties.push(
      'A discarded module or a zero contribution cannot exclude the whole package in an open inventory.',
    )
  if (!component.version) uncertainties.push('No resolved version for this identity.')
  if (mapped.some((e) => e.signal === 'mapped'))
    uncertainties.push(
      'Attribution depends on the accuracy of the supplied map and its source paths.',
    )
  const dead = new Set(negative.map((e) => e.module))
  const allInputsAccountedFor = evidence.every(
    (e) => !['input', 'facade', 'listed', 'unbound'].includes(e.signal) || dead.has(e.module),
  )
  const canExclude =
    closed && allInputsAccountedFor && (negative.length > 0 || has('external')) && !positive.length
  let state: BuildState = stages.at(-1) ?? 'UNKNOWN'
  if (component.version && mapped.some((e) => !e.disputed)) state = 'ARTIFACT_CONFIRMED'
  else if (component.version && included.some((e) => !e.disputed)) state = 'BUILD_INCLUDED'
  else if (conflicts.length || positive.length > 0) state = 'UNKNOWN'
  else if (canExclude && component.version) {
    state = 'EXCLUDED'
    stages.push('EXCLUDED')
  } else if (
    !positive.length &&
    (has('unbound') ||
      has('external') ||
      negative.length > 0 ||
      has('listed') ||
      has('input') ||
      has('facade'))
  )
    state = 'UNKNOWN'
  component.state = state
  component.stages = stages
  component.delivery =
    state === 'ARTIFACT_CONFIRMED' ? 'confirmed' : state === 'EXCLUDED' ? 'excluded' : 'unknown'
  if (component.delivery === 'unknown')
    uncertainties.push(
      state === 'BUILD_INCLUDED'
        ? 'The bundler reports a contribution, but no local mapping or copied payload proves it.'
        : 'Insufficient evidence to decide artifact membership.',
    )
  component.uncertainties = sortedUnique(uncertainties)
  component.conflicts = sortedUnique(conflicts)
}

export function summarizeBuild(components: BuildComponent[]): BuildAnalysis['summary'] {
  const states = Object.fromEntries(BUILD_STATES.map((state) => [state, 0])) as Record<
    BuildState,
    number
  >
  let conflicts = 0
  for (const component of components) {
    states[component.state]++
    if (component.conflicts.length) conflicts++
  }
  return {
    states,
    confirmed: states.ARTIFACT_CONFIRMED,
    excluded: states.EXCLUDED,
    unresolved: components.length - states.ARTIFACT_CONFIRMED - states.EXCLUDED,
    conflicts,
  }
}
