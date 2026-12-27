import type { BuildAdapter } from '../types.js'
import { collector, invalid, list, record } from './common.js'

type Stats = Record<string, unknown>
const id = (value: unknown) =>
  typeof value === 'number' || typeof value === 'string' ? String(value) : undefined
const ids = (array: unknown) =>
  list(array)
    .map(id)
    .filter((entry): entry is string => entry !== undefined)

function moduleId(row: Stats) {
  const name = [row.nameForCondition, row.name, row.identifier].find(
    (v): v is string => typeof v === 'string' && v !== '',
  )
  return name?.replace(/^[\w/-]+\|/, '').replace(/ \+ \d+ modules?$/, '')
}
function statsLike(data: unknown) {
  return (
    record(data) &&
    (Array.isArray(data.chunks) || Array.isArray(data.modules) || Array.isArray(data.children))
  )
}

export const webpack: BuildAdapter = {
  provider: 'webpack',
  matches: statsLike,
  read(data, context) {
    if (!statsLike(data) || !record(data)) invalid(context.origin, 'expected webpack stats')
    const { result, add, issue, output, external } = collector('webpack', context, true)
    const compiled = [data]
    for (const stats of compiled) {
      for (const child of list(stats.children)) if (record(child)) compiled.push(child)
      if (list(stats.errors).length || Number(stats.errorsCount) > 0)
        issue('build-errors', 'The compilation reported errors.')
      if (Number(stats.filteredModules) > 0 || Number(stats.filteredAssets) > 0)
        issue('filtered-stats', 'Webpack omitted modules or assets.')
      const files = new Map<string, Set<string>>()
      const bound = new Map<string, string | undefined>()
      function connect(chunkId: string, path: string) {
        const paths = files.get(chunkId) ?? new Set<string>()
        paths.add(path)
        files.set(chunkId, paths)
      }
      function register(path: string, bytes?: unknown) {
        if (!bound.has(path)) bound.set(path, output(path, bytes))
      }
      const assets = [...list(stats.assets)]
      for (const asset of assets) {
        if (!record(asset)) continue
        for (const child of list(asset.children)) assets.push(child)
        if (typeof asset.name !== 'string' || asset.name.endsWith('.map')) continue
        register(asset.name, asset.size)
        for (const chunk of ids(asset.chunks)) connect(chunk, asset.name)
      }
      const pending: { row: unknown; parents: string[] }[] = list(stats.modules).map((row) => ({
        row,
        parents: [],
      }))
      for (const chunk of list(stats.chunks)) {
        if (!record(chunk)) invalid(context.origin, 'invalid webpack chunk')
        const key = id(chunk.id)
        if (key === undefined) {
          issue('missing-chunk', 'Chunk without an ID.')
          continue
        }
        for (const path of list(chunk.files)) {
          if (typeof path !== 'string' || path.endsWith('.map')) continue
          register(path)
          connect(key, path)
        }
        for (const row of list(chunk.modules)) pending.push({ row, parents: [key] })
      }
      for (const { row, parents } of pending) {
        if (!record(row)) continue
        const own = ids(row.chunks)
        const chunks = own.length ? own : parents
        const nested = [...list(row.modules), ...list(row.children)]
        for (const child of nested) pending.push({ row: child, parents: chunks })
        if (Number(row.filteredModules) > 0 || Number(row.filteredChildren) > 0)
          result.canClose = false
        const module = moduleId(row)
        if (!module || row.moduleType === 'runtime') continue
        const spec = /^external(?:\s+[\w-]+)*\s+["']([^"']+)["']/.exec(module)?.[1]
        if (spec) {
          external(spec)
          continue
        }
        // A module can appear twice: as an orphan and as a nested member of a
        // concatenated parent. The latter inherits the parent's chunks. Neither
        // the original byte size nor usedExports alone is evidence of rendering.
        if (!chunks.length) {
          if (row.orphan === true && row.codeGenerated === false && row.usedExports === false) {
            add({
              module,
              signal: 'discarded',
              reliability: 'moderate',
              detail: 'Orphan module without generated code or used exports.',
            })
          } else
            add({
              module,
              signal: 'input',
              reliability: 'weak',
              detail: 'No associated output chunk in this module record.',
            })
          continue
        }
        if (nested.length && typeof row.name === 'string' && / \+ \d+ modules?$/.test(row.name)) {
          add({
            module,
            signal: 'facade',
            reliability: 'weak',
            detail: 'Concatenated container. Contributions are assessed on its children.',
          })
          continue
        }
        for (const chunk of chunks) {
          const paths = files.get(chunk)
          if (!paths?.size) {
            issue('missing-chunk', `Module references an unknown chunk ${chunk}.`)
            add({
              module,
              signal: 'unbound',
              reliability: 'weak',
              detail: 'No asset is associated with this chunk.',
            })
            continue
          }
          for (const path of paths) {
            const artifact = bound.get(path)
            if (!artifact) {
              add({
                module,
                signal: 'unbound',
                reliability: 'weak',
                detail: `Unverified chunk output ${path}.`,
              })
              continue
            }
            if (row.codeGenerated === false && !parents.length) {
              add({
                module,
                artifact,
                signal: 'input',
                reliability: 'weak',
                detail: 'The module record has no generated code.',
              })
              continue
            }
            add({
              module,
              artifact,
              signal: 'rendered',
              reliability: 'moderate',
              detail: `Member of webpack chunk ${chunk}${parents.length && !own.length ? ' via a parent' : ''}. The module size is not an output size.`,
            })
          }
        }
      }
    }
    // webpack repeats the same modules in chunk and compilation statistics.
    result.modules = [...new Map(result.modules.map((m) => [JSON.stringify(m), m])).values()]
    return result
  },
}
