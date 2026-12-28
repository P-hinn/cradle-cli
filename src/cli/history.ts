import { randomUUID } from 'node:crypto'
import { mkdir, readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { mapLimited } from '../core/concurrency.js'
import { CradleError } from '../core/errors.js'
import { buildHistory, parseSnapshot, type ScanSnapshot, sameSeries } from '../core/history.js'
import { readTextFile } from '../core/utf8.js'
import { isoTimestamp, zonedTimestamp } from '../core/validation.js'
import { historyTable } from '../report/history.js'
import { parseCommand } from './arguments.js'
import { checkLocalDirectory, reportDirectory, writeText } from './output.js'
import { reviewOptions, reviewOutput } from './review.js'

const HELP = `cradle history — show snapshots saved by scan --history

Usage:
  cradle history [path] [options]

Options:
  --project <name>    Match the exact product name across versions
  --scope <scope>     Select production or all (includes dev dependencies)
  --source <type>     Select lockfile or sbom
  --since <date>      Include scans from this UTC day or ISO timestamp
  --until <date>      Include scans through this UTC day or ISO timestamp
  --limit <count>     Show the latest matching scans after computing deltas
  --output-dir <dir>  Where the history directory lives (default: .cradle)
  --format <style>    text (default), markdown or json
  --lang <en|de>      Language of text and Markdown
  -h, --help          Show this help
`

export async function readSnapshots(dir: string, limit = 32): Promise<ScanSnapshot[]> {
  const history = join(dir, 'history')
  await checkLocalDirectory(dir, history)
  const files = await readdir(history, { withFileTypes: true }).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return []
      throw error
    },
  )
  const names = files
    .filter((f) => f.isFile() && f.name.startsWith('scan-') && f.name.endsWith('.json'))
    .map((f) => f.name)
    .sort()
  return mapLimited(names, limit, async (name) => {
    const file = join(history, name)
    return parseSnapshot(await readTextFile(file), file)
  })
}

export async function recordSnapshot(
  dir: string,
  snapshot: ScanSnapshot,
  saved: readonly ScanSnapshot[],
) {
  const folder = join(dir, 'history')
  await checkLocalDirectory(dir, folder)
  const previous = saved.filter(
    (row) =>
      sameSeries(row, snapshot) && Date.parse(row.timestamp) <= Date.parse(snapshot.timestamp),
  )
  await mkdir(folder, { recursive: true })
  const file = join(
    folder,
    `scan-${snapshot.timestamp.replace(/:/g, '-')}-${Date.now()}-${randomUUID()}.json`,
  )
  await writeText(file, `${JSON.stringify(snapshot, null, 2)}\n`)
  return buildHistory([...previous, snapshot]).slice(-12)
}

function boundary(name: 'since' | 'until', value: string | undefined) {
  if (value === undefined) return name === 'since' ? -Infinity : Infinity
  const day = /^\d{4}-\d{2}-\d{2}$/.test(value)
  const time = day ? isoTimestamp(value) : zonedTimestamp(value)
  if (!Number.isFinite(time))
    throw new CradleError(
      `Invalid --${name} date.`,
      'Use YYYY-MM-DD or an ISO timestamp with seconds and a time zone.',
    )
  return day && name === 'until' ? time + 86_400_000 - 1 : time
}

export async function runHistory(argv: string[], stdout: NodeJS.WritableStream): Promise<number> {
  const { values, positionals } = parseCommand(argv, {
    ...reviewOptions,
    project: { type: 'string' },
    scope: { type: 'string' },
    source: { type: 'string' },
    since: { type: 'string' },
    until: { type: 'string' },
    limit: { type: 'string' },
    'output-dir': { type: 'string' },
  })
  if (values.help) {
    stdout.write(HELP)
    return 0
  }
  if (positionals.length > 1)
    throw new CradleError('Expected a single project directory.', 'Use cradle history [path].')
  const output = reviewOutput(values)
  const limit = values.limit
  if (limit !== undefined && (!/^[1-9]\d*$/.test(limit) || !Number.isSafeInteger(Number(limit))))
    throw new CradleError('Invalid --limit.', 'Use a positive integer.')
  const { project, scope, source } = values
  if (project !== undefined && !project.trim())
    throw new CradleError('Empty --project.', 'Use the product name recorded by scan.')
  if (scope !== undefined && scope !== 'production' && scope !== 'all')
    throw new CradleError('Invalid --scope.', 'Use production or all.')
  if (source !== undefined && source !== 'lockfile' && source !== 'sbom')
    throw new CradleError('Invalid --source.', 'Use lockfile or sbom.')
  const since = boundary('since', values.since)
  const until = boundary('until', values.until)
  if (since > until)
    throw new CradleError('--since falls after --until.', 'Choose an earlier start date.')

  const dir = await reportDirectory(resolve(positionals[0] ?? process.cwd()), values['output-dir'])
  const saved = await readSnapshots(dir)
  // Select whole series before computing deltas. An online scan outside
  // the displayed window can still be the previous point in that series.
  const series = saved.filter(
    (row) =>
      (project === undefined || row.project.name === project) &&
      (scope === undefined || row.scope === scope) &&
      (source === undefined || row.source === source),
  )
  const all = buildHistory(series)
  const visible =
    values.since === undefined && values.until === undefined
      ? all
      : all.filter((row) => {
          const time = Date.parse(row.timestamp)
          return time >= since && time <= until
        })
  const scans = limit === undefined ? visible : visible.slice(-Number(limit))
  stdout.write(
    output.render({ schemaVersion: 1, scans }, () =>
      historyTable(scans, output.lang, saved.length > 0),
    ),
  )
  return 0
}
