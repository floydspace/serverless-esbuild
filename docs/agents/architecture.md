# Architecture & code conventions

- `src/index.ts` is the plugin class and hooks into package/deploy/offline/invoke-local. Packager implementations are in `src/packagers/`.
- Flow: `src/bundle.ts` runs esbuild, `src/pack-externals.ts` installs `external` dependencies, `src/pack.ts` zips the result.
- The packagers install `external` dependencies for the **user's** service, chosen by `custom.esbuild.packager` (factory in `src/packagers/index.ts`). They are unrelated to this repo's own package manager.
- The packagers, `src/utils/effect-fs.ts`, `src/helper.ts` and `src/bundle.ts` use Effect-TS (`effect` 4.x; platform modules such as `FileSystem` come from `effect` itself, `NodeFileSystem` from `@effect/platform-node`). New code in those areas should use Effect, not plain promises.
- `esbuild` is a peer dependency accepting `0.8 - 0.28`. Guard any esbuild API that older versions lack.
- `pnpm build` compiles with `tsconfig.build.json` (not `tsconfig.json`) into `dist/`.
- Config and option types are in `src/types.ts`. Document any option change in the README options tables.
- `effect` v4 is ESM-only while the plugin builds to CommonJS. That works because tsconfig uses `module: nodenext` (TS >= 5.8) and Node >= 20.19 / 22.12 can `require()` ESM; engines is `>=20.19.0`. Relative dynamic imports need a `.js` extension (see `src/packagers/index.ts`).
- `src/manifest/` builds the `bundledManifest` lockfiles. `core.ts` is pure (no file system, no plugin imports): `parseNodeModulesInput` locates the package a metafile input belongs to. `effects.ts` holds the Effect-based file access (via `FsUtils`): `extractBundledPackages` reads each package's version from its own package.json (via `readPackageJson` in `src/utils/package-json.ts`, which decodes it with a Schema), which works for every `node_modules` layout (npm, yarn, pnpm's `.pnpm` store) and does not depend on the configured packager. `index.ts` is the promise API used by `bundle.ts` and `pack.ts`, which fails with the original error instead of a wrapper. What depends on the packager lives in the packager: `renderLockfile` and `assertLockfileSupported`.
- Effect code in this repo uses `Effect.fnUntraced` (not `Effect.fn`, tracing is not needed in a dev tool) and Schema for JSON (`FsUtils.readJson(schema, path)`) instead of `JSON.parse`.
