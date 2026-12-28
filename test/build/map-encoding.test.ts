import { describe, expect, it } from 'vitest'
import { analyzeBuild, parseBuildAnalysis } from '../../src/index.js'
import { buildInput, code, sourceMap } from './support.js'

const raw = JSON.stringify(sourceMap())
function encoded(remainder: number) {
  return Buffer.from(raw + ' '.repeat((3 + remainder - (Buffer.byteLength(raw) % 3)) % 3)).toString(
    'base64',
  )
}
// Set one unused bit. Node decodes the changed string to the same bytes.
function alteredTail(remainder: number) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  const data = encoded(remainder).replace(/=+$/, '')
  return data.slice(0, -1) + alphabet.charAt(alphabet.indexOf(data.slice(-1)) ^ 1)
}
function badText(value: string) {
  const bytes = Buffer.from(value)
  bytes[bytes.indexOf('~')] = 255
  return bytes
}
const broken = badText(JSON.stringify(sourceMap({ sourcesContent: ['ab~', 'second'] })))
async function inline(text: string) {
  const result = analyzeBuild(
    await buildInput({
      metadata: [],
      artifacts: [{ path: 'app.js', content: `12\n//# sourceMappingURL=${text}` }],
    }),
  )
  return parseBuildAnalysis(JSON.stringify(result))
}

describe('map encoding', () => {
  it.each([0, 1, 2])(
    'keeps canonical base64 with or without padding (remainder %i)',
    async (remainder) => {
      const data = encoded(remainder)
      for (const payload of [data, data.replace(/=+$/, '')]) {
        const result = await inline(`data:application/json;base64,${payload}`)
        expect(result.summary.confirmed).toBe(1)
        expect(result.issues).toEqual([])
      }
    },
  )

  it.each([
    `DATA:application/json;base64,${encoded(2)}`,
    `data:application/json;charset=utf-8,${encodeURIComponent(raw)}`,
    `data:application/json;charset=UTF-8;BASE64,${encoded(2)}`,
  ])('supports data URL spelling %#', async (url) => {
    expect((await inline(url)).summary.confirmed).toBe(1)
  })

  it.each([
    `${encoded(0)}=`,
    `${encoded(0)}A`,
    `${encoded(2)}=`,
    encoded(1).slice(0, -1),
    `${alteredTail(1)}==`,
    alteredTail(1),
    `${alteredTail(2)}=`,
    alteredTail(2),
    `${encoded(1).slice(0, -3)}*`,
    broken.toString('base64'),
  ])('never confirms code from malformed base64 or UTF-8 %#', async (payload) => {
    const result = await inline(`data:application/json;base64,${payload}`)
    expect(result.summary.confirmed).toBe(0)
    expect(result.issues.map((i) => i.code)).toContain('invalid-map')
  })

  it.each([false, true])('refuses invalid UTF-8 in a linked map, detached=%s', async (detached) => {
    const sidecar = { path: detached ? 'private/app.js.map' : 'app.js.map', content: broken }
    const result = analyzeBuild(
      await buildInput({
        completeMetadata: true,
        artifacts: [{ path: 'app.js', content: code }, ...(detached ? [] : [sidecar])],
        maps: detached ? [{ ...sidecar, artifactPath: 'app.js.map' }] : [],
      }),
    )
    expect(result.summary.confirmed).toBe(0)
    expect(result.issues.map((i) => i.code)).toContain('invalid-map')
    expect(result.completeMetadata).toBe(false)
    expect(parseBuildAnalysis(JSON.stringify(result))).toEqual(result)
  })

  it('keeps the digest of invalid code without using a replacement character for attribution', async () => {
    const result = analyzeBuild(
      await buildInput({
        metadata: [],
        artifacts: [
          { path: 'app.js', content: badText(code.replace('a', '~')) },
          { path: 'app.js.map', content: Buffer.from(raw) },
          { path: 'node_modules/vendor/main.js', content: Buffer.from([255]) },
          {
            path: 'node_modules/vendor/package.json',
            content: '{"name":"vendor","version":"1.0.0"}',
          },
          { path: 'icon.png', content: Buffer.from([255]) },
        ],
      }),
    )
    expect(result.artifacts).toHaveLength(5)
    expect(result.summary.confirmed).toBe(0)
    expect(
      result.issues
        .filter((i) => i.code === 'invalid-code-encoding')
        .map((i) => i.origin)
        .sort(),
    ).toEqual(['app.js', 'node_modules/vendor/main.js'])
  })
})
