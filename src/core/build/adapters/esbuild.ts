import type { BuildAdapter } from '../types.js'
import { collector, emptyList, invalid, possibleCode, record, size } from './common.js'

export const esbuild: BuildAdapter = {
  provider: 'esbuild',
  matches: (data) => record(data) && record(data.inputs) && record(data.outputs),
  read(data, context) {
    if (!record(data) || !record(data.inputs) || !record(data.outputs))
      invalid(context.origin, 'expected inputs and outputs')
    const { finish, output, issue, add, contribution, external, damaged, entries, assetSource } =
      collector('esbuild', context, true)
    const { inputs, outputs } = data
    const missingInputs = new Set<string>()
    function checkInput(module: string) {
      if (Object.hasOwn(inputs, module) || missingInputs.has(module)) return
      missingInputs.add(module)
      issue('missing-input', `Missing input record for ${module}.`)
    }
    function checkImports(value: unknown, owner: string, inOutput: boolean, artifact?: string) {
      const field = `imports of ${owner}`
      for (const dependency of entries(value, field)) {
        if (
          !record(dependency) ||
          typeof dependency.path !== 'string' ||
          !dependency.path.trim() ||
          (dependency.external !== undefined && typeof dependency.external !== 'boolean')
        ) {
          damaged(field)
          continue
        }
        // An external seen only by the parser can disappear during tree
        // shaking. Only the emitted import is an external delivery edge.
        if (dependency.external === true) {
          if (inOutput) external(dependency.path, artifact)
        } else if (!inOutput) checkInput(dependency.path)
        else if (!Object.hasOwn(outputs, dependency.path))
          issue('missing-chunk', `Missing output record for ${dependency.path}.`)
      }
    }
    for (const [module, input] of Object.entries(inputs)) {
      if (!record(input)) invalid(context.origin, 'invalid input')
      checkImports(input.imports, module, false)
      add({
        module,
        signal: 'input',
        reliability: 'weak',
        detail: 'Parsed as an input. May have been tree-shaken.',
      })
    }
    for (const [path, row] of Object.entries(outputs)) {
      if (!record(row) || !record(row.inputs))
        invalid(context.origin, `expected output inputs for ${path}`)
      if (path.endsWith('.map')) continue
      const file = output(path, row.bytes, undefined, row)
      if (row.entryPoint !== undefined) {
        if (typeof row.entryPoint === 'string' && row.entryPoint.trim()) checkInput(row.entryPoint)
        else damaged(`entryPoint of ${path}`)
      }
      let linkedStyle: { path: string; inputs: Record<string, unknown> } | undefined
      if (row.cssBundle !== undefined) {
        const css = row.cssBundle
        if (
          typeof css !== 'string' ||
          !css.trim() ||
          css === path ||
          /\.(?:[cm]?js|map)$/i.test(css)
        )
          damaged(`cssBundle of ${path}`)
        else if (!Object.hasOwn(outputs, css))
          issue('missing-chunk', `Missing CSS output record for ${css}.`)
        else {
          const target = context.find(css)
          const style = outputs[css]
          if (target && target.path === file?.path) damaged(`cssBundle of ${path}`)
          else if (target && record(style) && record(style.inputs))
            linkedStyle = { path: target.path, inputs: style.inputs }
        }
      }
      const contributions = Object.entries(row.inputs)
      let total = 0
      for (const [module, input] of contributions) {
        checkInput(module)
        if (!record(input)) invalid(context.origin, 'invalid output contribution')
        if (size(input.bytesInOutput)) total += input.bytesInOutput
      }
      // Even if the export omits the output size, the local file supplies an
      // upper bound. Inconsistent totals invalidate the whole output record.
      const impossible = file && total > file.bytes
      if (impossible) issue('invalid-contribution', `Contributions exceed the size of ${path}.`)
      if (file?.kind === 'asset') {
        if (
          total < file.bytes &&
          (possibleCode(file) || contributions.some(([id]) => possibleCode(file, id)))
        )
          issue('opaque-output', `Input contributions do not account for all bytes in ${path}.`)
        if (context.inspectCopies) {
          // A file loader can list the same input for the binary and the
          // JS stub that references it. Only use the complete file output.
          const only = contributions.length === 1 ? contributions[0]?.[0] : undefined
          const source = only && Object.hasOwn(inputs, only) ? inputs[only] : undefined
          assetSource(
            file,
            only &&
              /\.wasm$/i.test(only) &&
              record(source) &&
              source.bytes === file.bytes &&
              source.format === undefined &&
              emptyList(source.imports) &&
              row.bytes === file.bytes &&
              total === file.bytes &&
              row.entryPoint === undefined &&
              row.cssBundle === undefined &&
              emptyList(row.imports) &&
              emptyList(row.exports)
              ? only
              : null,
          )
        }
      }
      const artifact = impossible ? undefined : file?.path
      for (const [module, input] of contributions) {
        if (!record(input)) continue
        contribution(module, artifact, input.bytesInOutput, 'bytesInOutput')
        // A zero in another entry point's stylesheet cannot account for
        // an omitted contribution to this particular bundle.
        if (
          artifact &&
          linkedStyle &&
          input.bytesInOutput === 0 &&
          /\.css(?:[?#]|$)/i.test(module) &&
          !Object.hasOwn(linkedStyle.inputs, module)
        )
          add({
            module,
            artifact: linkedStyle.path,
            signal: 'input',
            reliability: 'weak',
            detail: `No contribution recorded in the stylesheet linked from ${artifact}.`,
          })
      }
      checkImports(row.imports, path, true, artifact)
    }
    return finish()
  },
}
