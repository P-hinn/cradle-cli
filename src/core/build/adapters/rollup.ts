import type { BuildAdapter } from '../types.js'
import { collector, invalid, possibleCode, record } from './common.js'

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
    const { finish, add, issue, output, contribution, external, damaged, paths, assetSource } =
      collector('rollup', context, true)
    const files = new Set(
      rows.flatMap((r) => (record(r) && typeof r.fileName === 'string' ? [r.fileName] : [])),
    )
    for (const item of rows) {
      if (!record(item) || typeof item.fileName !== 'string')
        invalid(context.origin, 'expected fileName')
      const path = item.fileName
      if (path.endsWith('.map')) continue
      if (item.type === 'asset') {
        if ('code' in item || 'modules' in item || 'moduleIds' in item)
          damaged(`chunk properties on asset ${path}`)
        const source = typeof item.source === 'string' ? item.source : undefined
        const file = output(path, undefined, source, item)
        const names = item.originalFileNames
        if (possibleCode(file, names) || possibleCode(file, item.originalFileName)) {
          issue('opaque-output', `Rollup asset ${path} has no module inventory.`)
        }
        if (names !== undefined)
          assetSource(file, Array.isArray(names) && names.length === 1 ? names[0] : null)
        if (item.originalFileName != null) assetSource(file, item.originalFileName)
        continue
      }
      const chunk = item.type === undefined || item.type === 'chunk'
      if (!chunk) damaged(`type of ${path}`)
      const artifact = chunk ? output(path, undefined, item.code, item)?.path : undefined
      if (!record(item.modules)) invalid(context.origin, `missing modules for ${path}`)
      for (const [module, info] of Object.entries(item.modules)) {
        if (!record(info)) invalid(context.origin, `invalid rendered module in ${path}`)
        contribution(module, artifact, info.renderedLength, 'renderedLength')
      }
      for (const module of paths(item.moduleIds, `moduleIds of ${path}`)) {
        if (!Object.hasOwn(item.modules, module))
          add({
            module,
            ...(artifact ? { artifact } : {}),
            signal: 'input',
            reliability: 'weak',
            detail: 'Module ID without a rendered length.',
          })
      }
      if (item.facadeModuleId != null && typeof item.facadeModuleId !== 'string')
        damaged(`facadeModuleId of ${path}`)
      if (
        typeof item.facadeModuleId === 'string' &&
        !Object.hasOwn(item.modules, item.facadeModuleId)
      )
        add({
          module: item.facadeModuleId,
          ...(artifact ? { artifact } : {}),
          signal: 'facade',
          reliability: 'weak',
          detail: 'Rollup facade without a module contribution.',
        })
      for (const field of ['referencedFiles', 'implicitlyLoadedBefore']) {
        for (const file of paths(item[field], `${field} of ${path}`))
          if (!files.has(file)) issue('missing-chunk', `Missing Rollup output record for ${file}.`)
      }
      for (const specifier of [
        ...paths(item.imports, `imports of ${path}`),
        ...paths(item.dynamicImports, `dynamicImports of ${path}`),
      ]) {
        if (files.has(specifier)) continue
        if (
          specifier.startsWith('.') ||
          specifier.startsWith('/') ||
          /\.(?:[cm]?js|css)$/.test(specifier)
        ) {
          issue('missing-chunk', `Unresolved Rollup chunk or external file: ${specifier}.`)
        } else external(specifier, artifact)
      }
    }
    return finish()
  },
}
