import { join, sep } from 'node:path'
import { json } from './fixture.mjs'

export async function bundle(name, dir, fixture, options = {}) {
  const { minify = true, maps = true } = options
  const external = fixture.external
  const outDir = join(dir, 'dist')
  if (name === 'esbuild') {
    const { build } = await import('esbuild')
    const result = await build({
      absWorkingDir: dir,
      entryPoints: ['main.js'],
      outdir: 'dist',
      metafile: true,
      sourcemap: maps,
      format: 'esm',
      splitting: true,
      minify,
      bundle: true,
      external,
    })
    await json(join(dir, 'metafile.json'), result.metafile)
    return 'metafile.json'
  }
  if (name === 'vite') {
    const { build } = await import('vite')
    await build({
      root: dir,
      configFile: false,
      envFile: false,
      logLevel: 'error',
      publicDir: false,
      build: {
        outDir,
        manifest: true,
        sourcemap: maps,
        minify,
        rolldownOptions: { input: join(dir, 'main.js'), external },
      },
    })
    return 'dist/.vite/manifest.json'
  }
  if (name === 'rollup') {
    const { rollup } = await import('rollup')
    const { nodeResolve } = await import('@rollup/plugin-node-resolve')
    const { transform } = await import('esbuild')
    const plugins = [nodeResolve({ rootDir: dir })]
    if (fixture.packages.some((p) => p.cjs))
      plugins.push((await import('@rollup/plugin-commonjs')).default())
    if (minify)
      plugins.push({
        name: 'lab-minifier',
        async renderChunk(code, chunk) {
          const result = await transform(code, {
            minify: true,
            format: 'esm',
            sourcemap: maps ? 'external' : false,
            sourcefile: chunk.fileName,
          })
          return { code: result.code, map: maps ? result.map : null }
        },
      })
    const graph = await rollup({ input: join(dir, 'main.js'), external, plugins })
    try {
      const { output } = await graph.write({ dir: outDir, format: 'es', sourcemap: maps })
      // Stable path relocations, no source text or original bundle payload in the export.
      const relative = (id) =>
        id?.startsWith(dir + sep) ? id.slice(dir.length + 1).replaceAll('\\', '/') : id
      const records = output.map((chunk) =>
        chunk.type === 'asset'
          ? { type: chunk.type, fileName: chunk.fileName }
          : {
              type: chunk.type,
              fileName: chunk.fileName,
              facadeModuleId: relative(chunk.facadeModuleId),
              imports: chunk.imports,
              dynamicImports: chunk.dynamicImports,
              moduleIds: chunk.moduleIds.map(relative),
              modules: Object.fromEntries(
                Object.entries(chunk.modules).map(([id, value]) => [
                  relative(id),
                  {
                    originalLength: value.originalLength,
                    renderedLength: value.renderedLength,
                    removedExports: value.removedExports,
                    renderedExports: value.renderedExports,
                  },
                ]),
              ),
            },
      )
      await json(join(dir, 'rollup-output.json'), { output: records })
    } finally {
      await graph.close()
    }
    return 'rollup-output.json'
  }
  if (name === 'webpack') {
    const { default: webpack } = await import('webpack')
    const plugins = []
    if (options.reference) {
      const { CycloneDxWebpackPlugin } = await import('@cyclonedx/webpack-plugin')
      plugins.push(
        new CycloneDxWebpackPlugin({
          specVersion: '1.6',
          reproducibleResults: true,
          includeWellknown: false,
          outputLocation: 'bom',
          rootComponentAutodetect: false,
          rootComponentName: fixture.name,
          rootComponentVersion: '1.0.0',
        }),
      )
    }
    const opts = {
      mode: 'production',
      context: dir,
      entry: './main.js',
      target: 'web',
      devtool: maps ? 'source-map' : false,
      output: {
        path: options.reference ? join(dir, 'reference') : outDir,
        filename: 'main.js',
        chunkFilename: '[id].js',
      },
      optimization: { minimize: minify, concatenateModules: true, usedExports: true },
      plugins,
      externals: Object.fromEntries(external.map((name) => [name, `commonjs ${name}`])),
    }
    const stats = await new Promise((ok, fail) =>
      webpack(opts, (error, result) => (error ? fail(error) : ok(result))),
    )
    if (stats.hasErrors()) throw new Error(stats.toString({ all: false, errors: true }))
    if (options.reference) return 'reference/bom'
    const document = stats.toJson({
      all: false,
      ids: true,
      assets: true,
      chunks: true,
      chunkModules: true,
      modules: true,
      nestedModules: true,
      orphanModules: true,
      usedExports: true,
      errors: true,
      source: false,
      context: dir,
    })
    // Only relocate paths under this fixture so the recorded stats are portable.
    const relocated = JSON.parse(
      JSON.stringify(document, (_, value) =>
        typeof value === 'string' ? value.replaceAll(dir + sep, '').replaceAll('\\', '/') : value,
      ),
    )
    await json(join(dir, 'stats.json'), relocated)
    return 'stats.json'
  }
  throw new Error(`Unsupported bundler ${name}`)
}
