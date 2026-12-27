import type { BuildAdapter } from '../types.js'
import { collector, invalid, list, record, size } from './common.js'

export const esbuild: BuildAdapter = {
  provider: 'esbuild',
  matches: (data) => record(data) && record(data.inputs) && record(data.outputs),
  read(data, context) {
    if (!record(data) || !record(data.inputs) || !record(data.outputs))
      invalid(context.origin, 'expected inputs and outputs')
    const { result, output, issue, add, contribution, external } = collector(
      'esbuild',
      context,
      true,
    )
    for (const [module, input] of Object.entries(data.inputs)) {
      if (!record(input)) invalid(context.origin, 'invalid input')
      add({
        module,
        signal: 'input',
        reliability: 'weak',
        detail: 'Parsed as an input. May have been tree-shaken.',
      })
    }
    for (const [path, row] of Object.entries(data.outputs)) {
      if (!record(row) || !record(row.inputs))
        invalid(context.origin, `expected output inputs for ${path}`)
      if (path.endsWith('.map')) continue
      const artifact = output(path, row.bytes)
      for (const [module, input] of Object.entries(row.inputs)) {
        if (!record(input)) invalid(context.origin, 'invalid output contribution')
        const bytes = input.bytesInOutput
        if (size(bytes) && size(row.bytes) && bytes > row.bytes) {
          issue('invalid-contribution', `Contribution exceeds the size of ${path}.`)
          contribution(module, undefined, bytes, 'bytesInOutput')
          continue
        }
        contribution(module, artifact, bytes, 'bytesInOutput')
      }
      for (const dependency of list(row.imports)) {
        if (!record(dependency) || typeof dependency.path !== 'string') continue
        if (dependency.external === true) external(dependency.path, artifact)
        else if (dependency.kind === 'dynamic-import' || dependency.kind === 'import-statement') {
          if (!Object.hasOwn(data.outputs, dependency.path))
            issue('missing-chunk', `Missing output record for ${dependency.path}.`)
        }
      }
    }
    return result
  },
}
