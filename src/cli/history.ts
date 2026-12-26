import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { CradleError } from '../core/errors.js'
import { buildHistory, parseSnapshot, type ScanSnapshot, sameSeries } from '../core/history.js'
import { historyTable } from '../report/history.js'
import { reviewOptions, reviewOutput } from './review.js'

const HELP = `cradle history — show snapshots saved by scan --history

Usage:
  cradle history [path] [options]

Options:
  --limit <count>     Show only the latest positive number of scans
  --output-dir <dir>  Where the history directory lives (default: .cradle)
  --format <style>    text (default), markdown or json
  --lang <en|de>      Language of text and Markdown
  -h, --help          Show this help
`

async function readSnapshots(dir: string): Promise<ScanSnapshot[]> {
  const history = join(dir, 'history')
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
  const snapshots: ScanSnapshot[] = []
  for (let offset = 0; offset < names.length; offset += 32) {
    snapshots.push(
      ...(await Promise.all(
        names.slice(offset, offset + 32).map(async (name) => {
          const file = join(history, name)
          return parseSnapshot(await readFile(file, 'utf8'), file)
        }),
      )),
    )
  }
  return snapshots
}

export async function recordSnapshot(dir: string, snapshot: ScanSnapshot) {
  const previous = (await readSnapshots(dir)).filter(
    (row) =>
      sameSeries(row, snapshot) && Date.parse(row.timestamp) <= Date.parse(snapshot.timestamp),
  )
  const folder = join(dir, 'history')
  await mkdir(folder, { recursive: true })
  const file = join(
    folder,
    `scan-${snapshot.timestamp.replace(/:/g, '-')}-${Date.now()}-${randomUUID()}.json`,
  )
  const temp = `${file}.tmp`
  try {
    await writeFile(temp, `${JSON.stringify(snapshot, null, 2)}\n`, { flag: 'wx' })
    await rename(temp, file)
  } finally {
    await rm(temp, { force: true })
  }
  return buildHistory([...previous, snapshot]).slice(-12)
}

export async function runHistory(argv: string[], stdout: NodeJS.WritableStream): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      ...reviewOptions,
      limit: { type: 'string' },
      'output-dir': { type: 'string', default: '.cradle' },
    },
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
  const dir = resolve(positionals[0] ?? process.cwd(), values['output-dir'])
  const all = buildHistory(await readSnapshots(dir))
  const scans = limit === undefined ? all : all.slice(-Number(limit))
  stdout.write(output.render({ schemaVersion: 1, scans }, () => historyTable(scans, output.lang)))
  return 0
}
