import type { BuildAnalysis, BuildComponent, BuildEvidence, BuildState } from './types.js'
import { BUILD_STATES } from './types.js'

// Within a single installation the leading slash marks a foreign checkout,
// not another module. Keep it on the evidence while checking contradictions.
const moduleKey = ({ module }: BuildEvidence) =>
  module?.startsWith('/node_modules/') ? module.slice(1) : module
const moduleOutput = (entry: BuildEvidence) => JSON.stringify([moduleKey(entry), entry.artifact])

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
  // Forwarders still contradict assertions of zero bytes or discarded
  // modules. They cannot establish a confirmation or an exclusion alone.
  const forwarders = evidence.filter((e) => e.signal === 'facade' && e.provider === 'sourcemap')
  if (forwarders.length)
    uncertainties.push(
      'A pure re-export can map to generated interop code without an implementation of its own.',
    )
  const positive = [...included, ...mapped, ...forwarders]
  // Scope contradictions to the reported module and output. A clean
  // occurrence in another chunk remains valid even when this one is disputed.
  let canExclude = closed && !positive.length && (negative.length > 0 || has('external'))
  if ((negative.length && positive.length) || canExclude) {
    const zeros = new Map(
      negative.filter((e) => e.signal === 'zero').map((e) => [moduleOutput(e), e]),
    )
    const discarded = new Map(
      negative.filter((e) => e.signal === 'discarded').map((e) => [moduleKey(e), e]),
    )
    for (const match of positive) {
      const opposed = discarded.get(moduleKey(match)) ?? zeros.get(moduleOutput(match))
      if (opposed) {
        match.disputed = true
        const destination =
          match.artifact ?? match.candidateArtifacts?.join(', ') ?? 'an unspecified output'
        conflicts.push(
          `Contradictory output evidence for ${match.module} in ${destination} (${match.origin}, ${opposed.origin}).`,
        )
      }
    }
    if (canExclude) {
      // An esbuild input lists the parsed module once for the entire build.
      // A listing tied to a specific chunk needs evidence for that file.
      // esbuild assigns a CSS input zero bytes in its JS importer even
      // when the entire stylesheet is present in a separate CSS bundle.
      const styleInScript = (e: BuildEvidence) =>
        e.provider === 'esbuild' &&
        e.signal === 'zero' &&
        /\.css$/i.test(e.module ?? '') &&
        !/\.css$/i.test(e.artifact ?? '')
      const dead = new Set(negative.filter((e) => !styleInScript(e)).map(moduleKey))
      if (negative.some((e) => styleInScript(e) && !dead.has(moduleKey(e))))
        uncertainties.push(
          'A zero contribution to JavaScript does not account for the stylesheet output.',
        )

      canExclude = evidence.every((e) => {
        if (e.signal === 'unbound' || e.candidateArtifacts) return false
        if (styleInScript(e)) return dead.has(moduleKey(e))
        if (!['input', 'facade', 'listed'].includes(e.signal)) return true
        if (e.artifact) return zeros.has(moduleOutput(e))
        return e.provider === 'esbuild' && e.signal === 'input' && dead.has(moduleKey(e))
      })
      if (!canExclude)
        uncertainties.push(
          'The negative evidence does not account for every output or unresolved module observation.',
        )
    }
  }
  if (evidence.some((e) => e.candidateArtifacts))
    uncertainties.push(
      'The webpack chunk has multiple files. Chunk membership alone cannot identify the contributing file.',
    )
  if (has('unbound'))
    uncertainties.push('An observation could not be tied to a unique installation or output.')
  if (mapped.some((e) => e.sourceModule && !e.matchedSource))
    uncertainties.push(
      'The mapped installation relies on a unique matching module contribution in this output.',
    )
  if (mapped.some((e) => e.signal === 'mapped' && e.matchedSource))
    uncertainties.push(
      'The local installation and embedded source are assumed to describe the same build.',
    )
  if (mapped.some((e) => e.signal === 'copied' && e.matchedSource))
    uncertainties.push(
      'Identical bytes corroborate the asset source named by the bundler. Another package may ship the same bytes.',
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
