# Testing

- Unit tests live in `src/tests/` (the `unit` Vitest project in `vitest.config.mts`). To run all unit tests without lint: `pnpm test:unit`. To run one file: `pnpm test:unit src/tests/bundle.test.ts` (add `-t "name"` to filter). Plain `vitest` also includes the `e2e` project, which fails without `.test-artifacts`.
- Vitest does not type-check tests. `pnpm lint` runs eslint and `tsc --noEmit` in parallel, and `tsconfig.json` includes `src` and `e2e`, so type errors in tests fail lint (and so `pnpm test`). `examples/` is excluded from `tsconfig.json` because its dependencies are not installed.
- Unit tests use `mock-fs`, which breaks on Node >= 26.8.0 (it can no longer find the `ReadFileContext` prototype). `patches/mock-fs.patch` (applied by pnpm via `patchedDependencies`) skips that patching, so sync and stream APIs work, but async `fs.readFile` and `fs.promises.readFile` bypass the mock on those Node versions. Drop the patch once upstream ships a fix. CI tests Node 22, 24 and 26.
- `pnpm test:e2e` (`e2e/Makefile`) builds the plugin, copies each `examples/*` into `.test-artifacts/`, installs dependencies with npm, yarn or pnpm (all three must be installed), runs `sls package`, then snapshot-tests the zips via the `e2e` Vitest project. It is slow (~6 min) and needs network access.
- Run one example: `make -f e2e/Makefile test-e2e-minimal|individually|complete|config`. `config` only checks that `sls package` succeeds and has no snapshot test. Other tools needed on PATH: `make`, `rsync`, `unzip`.
- E2E snapshots live in `e2e/__snapshots__`.
- `examples/*` are fixtures with their own `package.json`, not part of the pnpm workspace. Each covers a packager: `config` uses `pnpm`, `individually` uses `yarn`, the others use `npm`. A new example must also be added to `e2e/Makefile`.

## e2e workarounds (don't undo these)

Examples are copied into `.test-artifacts/` inside the repo, so pnpm and Corepack walk up and find the repo's `package.json` and `pnpm-workspace.yaml`. Because of that:

- `e2e/Makefile` exports `COREPACK_ENABLE_STRICT=0` (Corepack shims) and `SKIP_YARN_COREPACK_CHECK=1` (real yarn classic 1.22.x, as on CI runners). Otherwise yarn refuses to run because the root `packageManager` says pnpm. A local run can pass on the first variable alone while CI fails, so keep both.
- `examples/config` has its own `pnpm-workspace.yaml`, so it is a pnpm workspace root like a service in a monorepo. This keeps pnpm away from the repo workspace and `pnpm-lock.yaml` (otherwise the plugin's own `pnpm install` attaches to the repo workspace and writes `.test-artifacts/...` into it), and it covers the plugin's `pnpm install --ignore-workspace`: pnpm 8-10 skip installing a folder that is inside a workspace but not a member (the generated `.esbuild/.build`). The example is therefore pinned to pnpm 10 via `packageManager` (pnpm 11, used by CI, installs it anyway). Don't unpin it or the test stops catching that regression.
- The `config` step passes `--config.strictDepBuilds=false`, because pnpm 11 fails installs on unapproved dependency build scripts (`ERR_PNPM_IGNORED_BUILDS`). `.npmrc` cannot set this.
- After any e2e run, confirm `grep -c test-artifacts pnpm-lock.yaml` prints `0`.
