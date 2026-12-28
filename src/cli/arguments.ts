import { type ParseArgsOptionsConfig, parseArgs } from 'node:util'
import { CradleError } from '../core/errors.js'

// An unset shell variable passed as "$path" becomes an explicit empty
// argument. path.resolve would silently turn it into the working directory.
const locations = new Set([
  'analysis',
  'artifact',
  'build-analysis',
  'comment-file',
  'compare',
  'from-sbom',
  'license-policy',
  'map',
  'map-dir',
  'metadata',
  'output',
  'output-dir',
  'policy',
  'sbom',
  'workspace',
])

export function parseCommand<T extends ParseArgsOptionsConfig>(args: string[], options: T) {
  const parsed = parseArgs({ args, options, allowPositionals: true })
  const values: Record<string, unknown> = parsed.values
  if (values.help) return parsed
  if (parsed.positionals.includes('')) {
    throw new CradleError(
      'Empty argument.',
      'Check shell variables. Use . explicitly for the current directory or omit an optional path.',
    )
  }
  for (const [name, value] of Object.entries(values)) {
    if (locations.has(name) && (value === '' || (Array.isArray(value) && value.includes(''))))
      throw new CradleError(
        `Empty value for --${name}.`,
        'Provide a nonempty value or omit the option if it is optional.',
      )
  }
  return parsed
}
