// Held-out topologies and version identities. Frozen before the validation run.
// Only generated modules use these payloads. The analyzer never imports this file.
export function validation() {
  return [
    {
      name: 'validation-nested',
      external: ['platform-at-runtime'],
      challenge: 'node_modules/entrance/index.js',
      packages: [
        { name: '@isolated/shared', version: '1.4.0', present: false },
        {
          name: '@isolated/shared',
          version: '3.8.2',
          direct: false,
          owner: 'delayed-consumer',
          value: 'Object.freeze({key:TOKEN})',
          present: true,
        },
        { name: 'entrance', version: '4.0.2', value: 'Object.freeze({root:TOKEN})', present: true },
        {
          name: 'delayed-consumer',
          version: '2.0.3',
          dependencies: { '@isolated/shared': '3.8.2' },
          imports: 'import {marker as child} from "@isolated/shared";',
          value: '{child, payload:TOKEN}',
          present: true,
        },
        {
          name: 'relink',
          version: '0.3.4',
          dependencies: { entrance: '4.0.2' },
          body: 'export * from "entrance";',
          present: false,
        },
        { name: 'platform-at-runtime', version: '5.0.0', present: false },
        { name: 'build-only-helper', version: '1.6.1', dev: true, present: false },
        { name: '@isolated/real', version: '2.4.5', alias: 'masked-id', present: true },
      ],
      entry: `import {marker as first} from 'relink'
import {marker as alias} from 'masked-id'
import {marker as unused} from '@isolated/shared'
import {marker as outside} from 'platform-at-runtime'
globalThis.specimen={first,alias,outside,load:()=>import('delayed-consumer')}`,
    },
    {
      name: 'validation-workspaces',
      external: [],
      challenge: 'packages/application/index.js',
      packages: [
        {
          name: '@studio/application',
          version: '0.9.4',
          workspace: 'packages/application',
          dependencies: { '@studio/palette': '1.0.6' },
          imports: 'import {marker as color} from "@studio/palette";',
          value: '{id:TOKEN,color}',
          present: true,
        },
        {
          name: '@studio/palette',
          version: '1.0.6',
          workspace: 'packages/palette',
          direct: false,
          value: 'Object.freeze({palette:TOKEN})',
          present: true,
        },
        { name: '@studio/docs', version: '2.3.4', workspace: 'packages/docs', present: false },
        { name: 'dev-shipped', version: '3.0.1', dev: true, present: true },
        { name: 'dev-idle', version: '3.0.2', dev: true, present: false },
        {
          name: 'shared-filter',
          version: '5.1.1',
          direct: false,
          value: 'Object.freeze({key:TOKEN})',
          present: true,
        },
        ...['filter-left', 'filter-right'].map((name) => ({
          name,
          version: '1.0.4',
          dependencies: { 'shared-filter': '5.1.1' },
          imports: 'import {marker as both} from "shared-filter";',
          value: '[both,TOKEN]',
          present: true,
        })),
      ],
      entry: `import {marker as primary} from '@studio/application'
import {marker as helper} from 'dev-shipped'
globalThis.parameters=[primary,helper,()=>import('filter-left'),()=>import('filter-right')]`,
    },
    {
      name: 'validation-interop',
      external: ['host-service'],
      challenge: 'node_modules/common-reader/index.js',
      packages: [
        {
          name: 'common-reader',
          version: '2.9.0',
          cjs: true,
          dependencies: { 'format-table': '1.0.9' },
          value: '{title:TOKEN,table:require("format-table")}',
          present: true,
        },
        {
          name: 'format-table',
          version: '1.0.9',
          direct: false,
          cjs: true,
          value: '[{format:TOKEN}]',
          present: true,
        },
        { name: 'inactive-adapter', version: '0.2.1', cjs: true, present: false },
        {
          name: 'facade-bridge',
          version: '2.5.0',
          dependencies: { 'common-reader': '2.9.0' },
          body: 'export {default as content} from "common-reader";',
          present: false,
        },
        {
          name: 'late-records',
          version: '4.8.3',
          dependencies: { 'format-table': '1.0.9' },
          imports: 'import formats from "format-table";',
          value: '[TOKEN,formats]',
          present: true,
        },
        { name: 'host-service', version: '6.0.1', present: false },
        { name: 'interop-types', version: '0.1.1', dev: true, present: false },
      ],
      entry: `import {content} from 'facade-bridge'
import {marker as platform} from 'host-service'
globalThis.records=[content,platform,()=>import('late-records')]`,
    },
  ]
}
