import type { AdapterContext, BuildAdapter, MetadataDocument } from '../types.js'
import { invalid } from './common.js'
import { esbuild } from './esbuild.js'
import { rollup } from './rollup.js'
import { vite } from './vite.js'
import { webpack } from './webpack.js'

const inventories: BuildAdapter[] = [esbuild, rollup, webpack]
const adapters = [...inventories, vite]
export function readMetadata(document: MetadataDocument, context: AdapterContext) {
  // A nested source map can also have a "file" field. Use the weaker
  // manifest shape only in the absence of a module inventory.
  const detected = inventories.filter((adapter) => adapter.matches(document.data))
  if (!detected.length && vite.matches(document.data)) detected.push(vite)
  const selected = document.bundler
    ? adapters.filter((adapter) => adapter.provider === document.bundler)
    : detected
  if (!selected.length) invalid(document.path, 'unknown format')
  return {
    providers: detected.map((adapter) => adapter.provider),
    results: selected.map((adapter) => adapter.read(document.data, context)),
  }
}
