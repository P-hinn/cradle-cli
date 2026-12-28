// Compare observations independently of the time and machine of each run.
import assert from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'
import { digest } from './scoring.mjs'

export const series = {
  'webpack-multifile': 8,
  'output-loss': 16,
  'esbuild-css': 28,
  notices: 64,
  'inline-notices': 144,
  'comment-positions': 2343,
  'map-links': 4216,
  'emitted-assets': 24,
  'named-assets': 32,
  'output-paths': 72,
  'resource-assets': 72,
  'resource-loaders': 48,
}

export const fileName = (name) => `${name === 'named-assets' ? 'emitted-assets' : name}.mjs`

function viteChunk(path) {
  assert.match(path, /^assets\/(main|lazy)-[A-Za-z0-9_$-]+\.js$/)
  return path.replace(/-[A-Za-z0-9_$-]+\.js$/, '.js')
}

function decision(name, row) {
  if (row.bundler !== 'vite') return row
  // Temporary directories in Vite builds can change the emitted hashes. Keep
  // the exact observations separately and compare both file roles, not counts.
  if (name === 'output-loss') {
    const { artifactsSha256, path, confirmedBefore, confirmedAfter, ...rest } = row
    assert.match(artifactsSha256, /^[0-9a-f]{64}$/)
    assert.deepEqual(confirmedBefore.map(viteChunk).sort(), ['assets/lazy.js', 'assets/main.js'])
    assert.deepEqual(
      confirmedAfter,
      confirmedBefore.filter((p) => p !== path),
    )
    assert.equal(confirmedAfter.length, 1)
    return {
      ...rest,
      path: viteChunk(path),
      confirmedBefore: confirmedBefore.map(viteChunk).sort(),
      confirmedAfter: confirmedAfter.map(viteChunk),
    }
  }
  if (name === 'notices') {
    const { jsHash, ...rest } = row
    assert.match(jsHash, /^[0-9a-f]{64}$/)
    return rest
  }
  return row
}

const hash = (value) => digest(JSON.stringify(value))

export function compareSeries(name, reference, result) {
  const size = series[name]
  const changedRows = []
  const script = fileName(name)
  assert.equal(result.script ?? result.inputs[script], reference.script ?? reference.inputs[script])
  assert.equal(
    result.lock ?? result.inputs['package-lock.json'],
    reference.lock ?? reference.inputs['package-lock.json'],
  )
  for (const [path, value] of Object.entries(reference.inputs ?? {}))
    if (!path.startsWith('../')) assert.equal(result.inputs[path], value, path)

  function observations(run) {
    if (name === 'map-links' || name === 'comment-positions') {
      const { caseHash, expectedHash, resultHash, counts, examples, differences } = run
      assert.equal(
        Object.values(counts).reduce((n, c) => n + c.cases, 0),
        size,
      )
      return { caseHash, expectedHash, resultHash, counts, examples, differences }
    }
    assert.equal(run.cases.length, size)
    return run.cases
  }

  const original = observations(reference)
  const fresh = observations(result)
  if (Array.isArray(original)) {
    for (const [index, row] of original.entries()) {
      if (!isDeepStrictEqual(row, fresh[index])) changedRows.push(index)
      assert.deepEqual(decision(name, fresh[index]), decision(name, row), `${name} row ${index}`)
    }
  } else {
    assert.deepEqual(fresh, original, name)
  }
  return { name, size, reference: hash(original), observed: hash(fresh), changedRows }
}
