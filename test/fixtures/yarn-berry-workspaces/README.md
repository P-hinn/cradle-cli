# Yarn Berry workspaces

Generated with Yarn 4.5.0 using `YARN_ENABLE_SCRIPTS=false yarn install --mode=skip-build`.
Only the lockfile and the three package manifests are checked in.

The app consumes the shared workspace. The shared workspace uses debug and
its transitive dependency ms. Each member has a distinct development tool.
The app's development scan should include minimist and omit is-number.
