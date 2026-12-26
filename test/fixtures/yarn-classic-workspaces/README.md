# Yarn Classic workspaces

Generated with Yarn 1.22.22 using `yarn install --ignore-scripts --registry https://registry.npmjs.org`.
Only the lockfile and the three package manifests are checked in.

The app consumes the shared workspace. The shared workspace uses debug and
its transitive dependency ms. Each member has a distinct development tool.
The app's development scan should include minimist and omit is-number.
