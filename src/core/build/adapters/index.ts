import type { AdapterContext, BuildAdapter, MetadataDocument } from '../types.js'
import { invalid } from './common.js'
import { esbuild } from './esbuild.js'
import { rollup } from './rollup.js'
import { vite } from './vite.js'
import { webpack } from './webpack.js'

const adapters: BuildAdapter[] = [esbuild, rollup, webpack, vite]
export function readMetadata(document: MetadataDocument, context: AdapterContext) {
  const selected = adapters.find((adapter) =>
    document.bundler ? adapter.provider === document.bundler : adapter.matches(document.data),
  )
  if (!selected) invalid(document.path, 'unknown format')
  return selected.read(document.data, context)
}
