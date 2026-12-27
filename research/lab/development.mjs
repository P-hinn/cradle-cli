// Own, synthetic packages. No code from a project under analysis is imported.
export function development() {
  const packages = [
    {
      name: '@cradle-study/active',
      version: '1.2.0',
      dependencies: { 'small-lib': '1.0.0' },
      imports: 'import { marker as child } from "small-lib";',
      value: '[TOKEN,child]',
      present: true,
    },
    { name: 'small-lib', version: '1.0.0', present: true, direct: false },
    { name: '@cradle-study/unused', version: '1.0.1', present: false },
    {
      name: '@cradle-study/later',
      version: '2.0.1',
      dependencies: { 'small-lib': '2.0.0' },
      imports: 'import { marker as child } from "small-lib";',
      value: '[TOKEN,child]',
      present: true,
    },
    {
      name: 'small-lib',
      version: '2.0.0',
      present: true,
      owner: '@cradle-study/later',
      direct: false,
    },
    {
      name: 'reexport-only',
      version: '1.0.0',
      dependencies: { '@cradle-study/active': '1.2.0' },
      body: 'export {marker} from "@cradle-study/active";',
      present: false,
    },
    { name: 'runtime-external', version: '4.0.1', present: false },
    { name: 'real-dependency', alias: 'local-alias', version: '3.2.1', present: true },
    { name: 'build-tool', version: '1.0.1', present: false, dev: true },
  ]
  const entry = `import {marker} from 'reexport-only'
import {marker as alias} from 'local-alias'
import {marker as unused} from '@cradle-study/unused'
import {marker as remote} from 'runtime-external'
globalThis.snapshot=[marker,alias,remote,()=>import('@cradle-study/later').then(m=>m.marker)]`
  return {
    name: 'development-split',
    packages,
    entry,
    external: ['runtime-external'],
    challenge: 'node_modules/@cradle-study/active/index.js',
  }
}
