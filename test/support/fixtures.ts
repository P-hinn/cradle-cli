import { cp } from 'node:fs/promises'
import { basename } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Absolute path of a fixture project under test/fixtures/. */
export function fixture(name: string): string {
  return fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url))
}

/** Reproduce a clean lockfile project even when the developer ran npm install
 * or a scan in the fixture. Tests of installed manifests copy those explicitly. */
export function copyProject(source: string, destination: string) {
  return cp(source, destination, {
    recursive: true,
    filter: (path) => !['.cradle', 'node_modules'].includes(basename(path)),
  })
}
