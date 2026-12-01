import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import * as Layer from 'effect/Layer';
import * as PlatformError from 'effect/PlatformError';
import * as Schema from 'effect/Schema';
import fs from 'fs-extra';
import path from 'path';

const trySync = <A>(method: string, p: string, run: () => A) =>
  Effect.try({
    try: run,
    catch: (error) =>
      PlatformError.systemError({
        method,
        _tag: 'Unknown',
        module: 'FileSystem',
        pathOrDescriptor: p,
        description: (error as Error).message,
      }),
  });

export const FSyncLayer = FileSystem.layerNoop({
  exists: (p) => trySync('exists', p, () => fs.existsSync(p)),
  readFileString: (p, encoding) =>
    trySync('readFileString', p, () => fs.readFileSync(p, { encoding: (encoding ?? 'utf8') as BufferEncoding })),
});

export class InvalidJsonError extends Schema.TaggedError<InvalidJsonError>()('InvalidJsonError', {
  path: Schema.String,
  message: Schema.String,
}) {}

export class FsUtils extends Context.Service<FsUtils>()('serverless-esbuild/FsUtils', {
  make: Effect.gen(function* () {
    const effectFs = yield* FileSystem.FileSystem;

    // like `fs.existsSync`, any failure (EACCES, ENOTDIR, ELOOP, ...) counts as missing, unlike `effectFs.exists`
    const safeFileExists = (p: string) => effectFs.exists(p).pipe(Effect.orElseSucceed(() => false));

    const makePath = (p: string) => effectFs.makeDirectory(p, { recursive: true });

    return {
      makePath,
      copy: effectFs.copy,
      makeTempDirectoryScoped: (prefix: string) => effectFs.makeTempDirectoryScoped({ prefix }),
      exists: effectFs.exists,
      readDirectoryEntries: effectFs.readDirectoryEntries,
      readJson: <T>(schema: Schema.ConstraintDecoder<T>, p: string) =>
        Effect.gen(function* () {
          const contents = yield* effectFs.readFileString(p);

          return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(contents).pipe(
            Effect.mapError(
              (error) => new InvalidJsonError({ path: p, message: `Invalid JSON in ${p}: ${error.message}` })
            )
          );
        }),
      /** Writes a file, creating its parent directories */
      writeFile: Effect.fnUntraced(function* (p: string, data: string) {
        yield* makePath(path.dirname(p));
        yield* effectFs.writeFileString(p, data);
      }),
      anyExists: (paths: string[]) =>
        Effect.all(paths.map(safeFileExists)).pipe(Effect.map((found) => found.some(Boolean))),
    };
  }),
}) {
  /** Requires a `FileSystem` to be provided separately */
  static readonly layerWithoutDependencies = Layer.effect(this, this.make);
  static readonly layer = this.layerWithoutDependencies.pipe(Layer.provide(NodeFileSystem.layer));
  /** Backed by synchronous `fs-extra` calls, so it can be run with `Effect.runSync` */
  static readonly layerSync = this.layerWithoutDependencies.pipe(Layer.provide(FSyncLayer));
}
