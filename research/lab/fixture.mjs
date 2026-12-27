import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'

export const json = (path, value) => writeFile(path, `${JSON.stringify(value, null, 2)}\n`)
export const read = async (path) => JSON.parse(await readFile(path, 'utf8'))
const identity = (p) => `${p.name}@${p.version}`
const token = (p) =>
  `payload_${createHash('sha256').update(identity(p)).digest('hex').slice(0, 20)}`

export async function makeFixture(dir, fixture) {
  const root = {
    name: fixture.name,
    version: '1.0.0',
    private: true,
    type: 'module',
    dependencies: {},
    devDependencies: {},
  }
  const slots = { '': root }
  for (const pkg of fixture.packages) {
    const alias = pkg.alias ?? pkg.name
    const install = `${pkg.owner ? `node_modules/${pkg.owner}/` : ''}node_modules/${alias}`
    const path = pkg.workspace ?? install
    if (pkg.workspace) {
      root.workspaces ??= []
      root.workspaces.push(path)
      slots[install] = { link: true, resolved: path }
      await mkdir(dirname(join(dir, install)), { recursive: true })
    }
    if (pkg.direct !== false)
      root[pkg.dev ? 'devDependencies' : 'dependencies'][alias] = pkg.alias
        ? `npm:${identity(pkg)}`
        : pkg.version
    const manifest = {
      name: pkg.name,
      version: pkg.version,
      type: pkg.cjs ? 'commonjs' : 'module',
      main: 'index.js',
      license: 'MIT',
      sideEffects: false,
      dependencies: pkg.dependencies ?? {},
    }
    slots[path] = manifest
    await mkdir(join(dir, path), { recursive: true })
    await json(join(dir, path, 'package.json'), manifest)
    if (pkg.workspace) {
      const target =
        process.platform === 'win32'
          ? join(dir, path)
          : relative(dirname(join(dir, install)), join(dir, path))
      await symlink(target, join(dir, install), process.platform === 'win32' ? 'junction' : 'dir')
    }
    const expression = (pkg.value ?? 'TOKEN').replace('TOKEN', JSON.stringify(token(pkg)))
    const body =
      pkg.body ??
      (pkg.cjs
        ? `module.exports=${expression};\n`
        : `${pkg.imports ?? ''}\nexport const marker=${expression};\n`)
    await writeFile(join(dir, path, 'index.js'), body)
  }
  await json(join(dir, 'package.json'), root)
  await json(join(dir, 'package-lock.json'), {
    name: root.name,
    version: root.version,
    lockfileVersion: 3,
    requires: true,
    packages: slots,
  })
  await writeFile(join(dir, 'main.js'), fixture.entry)
}

// The oracle has no access to the attribution engine, maps or metadata.
export async function oracle(dir, fixture) {
  const out = join(dir, 'dist')
  const files = (await readdir(out, { recursive: true }))
    .filter((file) => file.endsWith('.js'))
    .sort()
  assert(files.length > 0)
  const code = (await Promise.all(files.map((file) => readFile(join(out, file), 'utf8')))).join(
    '\n',
  )
  const candidates = fixture.packages.map(identity).sort()
  assert.equal(candidates.length, new Set(candidates).size)
  const truth = fixture.packages
    .filter((pkg) => code.includes(token(pkg)))
    .map(identity)
    .sort()
  const expected = fixture.packages
    .filter((pkg) => pkg.present)
    .map(identity)
    .sort()
  assert.deepEqual(truth, expected, 'The artifact and the design disagree. Stop before scoring.')
  return { candidates, truth, files }
}
