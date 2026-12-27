import type { BuildAdapter } from '../types.js'
import { collector, invalid, list, record } from './common.js'

/** RollupOutput.output, its chunk array, or the generateBundle file dictionary. */
function entries(data: unknown): unknown[] {
  if (Array.isArray(data)) return data
  if (!record(data)) return []
  if (Array.isArray(data.output)) return data.output
  if ('fileName' in data) return [data]
  return Object.values(data)
}

export const rollup: BuildAdapter = {
  provider: 'rollup',
  matches: (data) =>
    entries(data).some(
      (item) =>
        record(item) &&
        typeof item.fileName === 'string' &&
        (item.type === 'chunk' || record(item.modules)),
    ),
  read(data, context) {
    const rows = entries(data)
    if (!rows.length) invalid(context.origin, 'empty Rollup export')
    const { result, add, issue, output, contribution, external } = collector(
      'rollup',
      context,
      true,
    )
    const files = new Set(
      rows.flatMap((r) => (record(r) && typeof r.fileName === 'string' ? [r.fileName] : [])),
    )
    for (const item of rows) {
      if (!record(item) || typeof item.fileName !== 'string')
        invalid(context.origin, 'expected fileName')
      const path = item.fileName
      if (path.endsWith('.map')) continue
      const artifact = output(
        path,
        undefined,
        typeof item.code === 'string' ? item.code : undefined,
      )
      if (item.type === 'asset') continue
      if (!record(item.modules)) invalid(context.origin, `missing modules for ${path}`)
      for (const [module, info] of Object.entries(item.modules)) {
        if (!record(info)) invalid(context.origin, `invalid rendered module in ${path}`)
        contribution(module, artifact, info.renderedLength, 'renderedLength')
      }
      for (const module of list(item.moduleIds)) {
        if (typeof module === 'string' && !Object.hasOwn(item.modules, module))
          add({
            module,
            signal: 'input',
            reliability: 'weak',
            detail: 'Module ID without a rendered length.',
          })
      }
      if (
        typeof item.facadeModuleId === 'string' &&
        !Object.hasOwn(item.modules, item.facadeModuleId)
      )
        add({
          module: item.facadeModuleId,
          signal: 'facade',
          reliability: 'weak',
          detail: 'Rollup facade without a module contribution.',
        })
      for (const specifier of [...list(item.imports), ...list(item.dynamicImports)]) {
        if (typeof specifier !== 'string' || files.has(specifier)) continue
        if (
          specifier.startsWith('.') ||
          specifier.startsWith('/') ||
          /\.(?:[cm]?js|css)$/.test(specifier)
        ) {
          issue('missing-chunk', `Unresolved Rollup chunk or external file: ${specifier}.`)
        } else external(specifier, artifact)
      }
    }
    return result
  },
}
