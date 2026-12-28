import type { BuildAdapter } from '../types.js'
import { collector, emptyList, invalid, record } from './common.js'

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
    const { result, finish, output, issue, add, paths, damaged, assetSource } = collector(
      'vite',
      context,
      false,
    )
    result.incompleteReason =
      'A Vite manifest lists entry points and files without a complete module inventory.'
    for (const [key, row] of Object.entries(data)) {
      if (!record(row) || typeof row.file !== 'string')
        invalid(context.origin, `missing file for ${key}`)
      const file = output(row.file)
      const artifact = file?.path
      // Entry names are facades. Only an explicit Wasm resource source
      // agreeing with the manifest key can propose a local copy.
      if (context.inspectCopies && file?.kind === 'asset') {
        const source =
          key === row.src &&
          /\.wasm$/i.test(key) &&
          (row.isEntry === undefined || row.isEntry === false) &&
          (row.isDynamicEntry === undefined || row.isDynamicEntry === false) &&
          emptyList(row.imports) &&
          emptyList(row.dynamicImports) &&
          emptyList(row.css) &&
          emptyList(row.assets)
            ? key
            : null
        assetSource(file, source)
      }
      const module = row.src === undefined ? key : row.src
      if (typeof module !== 'string' || !module.trim()) damaged(`source of ${key}`)
      else
        add({
          module,
          signal: 'facade',
          reliability: 'weak',
          ...(artifact ? { artifact } : {}),
          detail: 'Manifest entry or facade. It can consist entirely of re-exports.',
        })
      for (const field of ['imports', 'dynamicImports']) {
        for (const child of paths(row[field], `${field} of ${key}`))
          if (!Object.hasOwn(data, child))
            issue('missing-chunk', `Unresolved manifest reference in ${key}: ${child}.`)
      }
      for (const field of ['css', 'assets'])
        for (const asset of paths(row[field], `${field} of ${key}`)) output(asset)
    }
    return finish()
  },
}
