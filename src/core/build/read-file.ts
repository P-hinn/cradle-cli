import { parseJson } from '../json.js'
import { readUtf8 } from '../utf8.js'
import type { BuildInputFile } from './types.js'

export function parseInputJson({ content, path }: BuildInputFile): unknown {
  return parseJson(typeof content === 'string' ? content : readUtf8(content, path), path)
}
