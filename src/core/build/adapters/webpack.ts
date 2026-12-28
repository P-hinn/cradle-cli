import type { ArtifactRecord, BuildAdapter } from '../types.js'
import { collector, invalid, possibleCode, record, size } from './common.js'

type Stats = Record<string, unknown>
// Webpack stats retain queries and fragments. The compiler strips both
// when emitting to disk, including on related source map assets.
const emittedName = (name: string) => name.split(/[?#]/, 1)[0] ?? ''
const id = (value: unknown) =>
  size(value) || (typeof value === 'string' && value.trim()) ? String(value) : undefined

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
    const { result, add, issue, damaged, entries, paths, output, external, assetSource, finish } =
      collector('webpack', context, true)
    function ids(value: unknown) {
      const keys: string[] = []
      for (const item of entries(value, 'chunk IDs')) {
        const key = id(item)
        if (key === undefined) damaged('chunk IDs')
        else keys.push(key)
      }
      return keys
    }
    let reported = false
    function filters(row: Stats, group = false) {
      for (const key of ['filteredModules', 'filteredAssets', 'filteredChildren']) {
        const count = row[key]
        if (count === undefined || count === 0) continue
        if (!size(count)) {
          damaged(key)
          continue
        }
        // Group filters are common in regular stats. Explain them when
        // the caller actually asked to close the inventory.
        result.canClose = false
        if (group)
          result.incompleteReason =
            'Webpack groups hide some modules. Export unfiltered module and chunk statistics.'
        else if (!reported) {
          issue('filtered-stats', 'Webpack omitted modules or assets.')
          reported = true
        }
      }
    }

    // Plugins can emit scripts and styles outside the module graph. Asset
    // names can be repeated or attached in a different child compilation.
    const codeOutputs = new Map<string, boolean>()
    const compiled = [data]
    for (const stats of compiled) {
      for (const child of entries(stats.children, 'child compilations')) {
        if (!record(child) || (!statsLike(child) && !Array.isArray(child.assets)))
          damaged('child compilations')
        else compiled.push(child)
      }
      if (stats.errorsCount !== undefined && !size(stats.errorsCount)) damaged('errorsCount')
      if (
        entries(stats.errors, 'errors').length ||
        (size(stats.errorsCount) && stats.errorsCount > 0)
      )
        issue('build-errors', 'The compilation reported errors.')
      filters(stats)
      const files = new Map<string, Set<string>>()
      const bound = new Map<string, ArtifactRecord | undefined>()
      function connect(chunkId: string, path: string) {
        const paths = files.get(chunkId) ?? new Set<string>()
        paths.add(path)
        files.set(chunkId, paths)
        const file = bound.get(path)
        if (file && codeOutputs.has(file.path)) codeOutputs.set(file.path, true)
      }
      function register(path: string, bytes?: unknown, source?: unknown) {
        const file = bound.has(path) && bytes === undefined ? bound.get(path) : output(path, bytes)
        bound.set(path, file)
        if (file && possibleCode(file, source) && !codeOutputs.has(file.path))
          codeOutputs.set(file.path, false)
        return file
      }
      const assets = [...entries(stats.assets, 'assets')]
      for (const asset of assets) {
        if (!record(asset)) {
          damaged('assets')
          continue
        }
        filters(asset)
        // Group labels are not file names, even when they look like paths.
        if (asset.children !== undefined || asset.filteredChildren !== undefined) {
          for (const child of entries(asset.children, 'asset children')) assets.push(child)
          continue
        }
        const path = typeof asset.name === 'string' ? emittedName(asset.name) : ''
        if (!path.trim()) {
          damaged('asset name')
          continue
        }
        if (path.endsWith('.map')) continue
        const source = record(asset.info) ? asset.info.sourceFilename : undefined
        const file = register(path, asset.size, source)
        if (source !== undefined) assetSource(file, source)
        for (const chunk of ids(asset.chunks)) connect(chunk, path)
      }
      const pending: { row: unknown; parents: string[]; concatenated?: boolean }[] = entries(
        stats.modules,
        'modules',
      ).map((row) => ({
        row,
        parents: [],
      }))
      const declared = new Map<string, string>()
      const inconsistent = new Set<string>()
      for (const chunk of entries(stats.chunks, 'chunks')) {
        if (!record(chunk)) invalid(context.origin, 'invalid webpack chunk')
        filters(chunk)
        const key = id(chunk.id)
        if (key === undefined) {
          issue('missing-chunk', 'Chunk without an ID.')
          continue
        }
        const listed = new Set<string>()
        for (const name of paths(chunk.files, 'chunk files')) {
          const path = emittedName(name)
          if (path.endsWith('.map')) continue
          const file = register(path)
          connect(key, path)
          listed.add(file?.path ?? path)
        }
        if (listed.size) {
          const signature = JSON.stringify([...listed].sort())
          if (declared.has(key) && declared.get(key) !== signature && !inconsistent.has(key)) {
            inconsistent.add(key)
            issue('duplicate-chunk', `Conflicting file lists for webpack chunk ${key}.`)
          }
          declared.set(key, signature)
        }
        for (const row of entries(chunk.modules, 'chunk modules'))
          pending.push({ row, parents: [key] })
      }
      // A chunk may emit JavaScript, extracted CSS and other assets. A
      // module's chunk ID alone cannot locate it in any particular file.
      const associations = new Map<
        string,
        { artifact: string } | { candidateArtifacts: string[] }
      >()
      for (const [key, paths] of files) {
        if (inconsistent.has(key)) continue
        const local = new Set<string>()
        for (const path of paths) {
          const file = bound.get(path)
          if (!file) {
            local.clear()
            break
          }
          local.add(file.path)
        }
        const candidates = [...local].sort()
        if (candidates.length > 1) associations.set(key, { candidateArtifacts: candidates })
        else if (candidates[0]) associations.set(key, { artifact: candidates[0] })
      }
      for (const { row, parents, concatenated } of pending) {
        if (!record(row)) {
          damaged('modules')
          continue
        }
        filters(row, true)
        const own = ids(row.chunks)
        const chunks = own.length ? own : parents
        const nested = entries(row.modules, 'nested modules')
        // Only a member of a concatenated module can inherit generated code.
        // A direct chunk entry or a stats group is another view of the same record.
        for (const child of nested)
          pending.push({ row: child, parents: chunks, concatenated: true })
        if (row.children !== undefined || row.filteredChildren !== undefined) {
          for (const child of entries(row.children, 'module children'))
            pending.push({ row: child, parents: chunks })
          continue
        }
        if (row.moduleType === 'runtime') continue
        const module = moduleId(row)
        if (!module) {
          if (!nested.length) damaged('module identity')
          continue
        }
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
          const association = associations.get(chunk)
          if (!association) {
            const missing = !files.has(chunk)
            if (missing) issue('missing-chunk', `Module references an unknown chunk ${chunk}.`)
            add({
              module,
              signal: 'unbound',
              reliability: 'weak',
              detail: missing
                ? 'No asset is associated with this chunk.'
                : `Unverified or inconsistent files for webpack chunk ${chunk}.`,
            })
            continue
          }
          if (row.codeGenerated === false && !concatenated) {
            add({
              module,
              ...association,
              signal: 'input',
              reliability: 'weak',
              detail: 'The module record has no generated code.',
            })
            continue
          }
          add({
            module,
            ...association,
            signal: 'rendered',
            reliability: 'moderate',
            detail: `Member of webpack chunk ${chunk}${parents.length && !own.length ? ' via a parent' : ''}. The module size is not an output size.`,
          })
        }
      }
    }
    for (const [path, attached] of codeOutputs)
      if (!attached) issue('opaque-output', `Webpack asset ${path} has no associated chunk.`)
    if (result.assetSources)
      result.assetSources = result.assetSources.filter(
        ({ file }) => codeOutputs.get(file.path) === false,
      )
    // webpack repeats the same modules in chunk and compilation statistics.
    result.modules = [...new Map(result.modules.map((m) => [JSON.stringify(m), m])).values()]
    return finish()
  },
}
