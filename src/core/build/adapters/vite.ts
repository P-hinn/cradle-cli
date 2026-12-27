import type { BuildAdapter } from '../types.js'
import { collector, invalid, list, record } from './common.js'

/** Vite's production manifest describes entry points and chunks, not their complete module sets. */
export const vite: BuildAdapter = {
  provider: 'vite',
  matches: (data) =>
    record(data) &&
    Object.values(data).some(
      (row) => record(row) && typeof row.file === 'string' && !('modules' in row),
    ),
  read(data, context) {
    if (!record(data)) invalid(context.origin, 'expected a manifest object')
    const { result, output, issue, add } = collector('vite', context, false)
    for (const [key, row] of Object.entries(data)) {
      if (!record(row) || typeof row.file !== 'string')
        invalid(context.origin, `missing file for ${key}`)
      const artifact = output(row.file)
      const module = typeof row.src === 'string' ? row.src : key
      add({
        module,
        signal: 'facade',
        reliability: 'weak',
        ...(artifact ? { artifact } : {}),
        detail: 'Manifest entry or facade. It can consist entirely of re-exports.',
      })
      for (const child of [...list(row.imports), ...list(row.dynamicImports)]) {
        if (typeof child !== 'string' || !Object.hasOwn(data, child))
          issue('missing-chunk', `Unresolved manifest reference in ${key}: ${String(child)}.`)
      }
      for (const asset of [...list(row.css), ...list(row.assets)])
        if (typeof asset === 'string') output(asset)
    }
    return result
  },
}
