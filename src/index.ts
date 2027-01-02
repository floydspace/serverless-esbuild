import assert from 'node:assert';
import path from 'node:path';
import * as Arr from 'effect/Array';
import fs from 'fs-extra';
import globby from 'globby';

import { mergeDeepRight } from 'ramda';
import type Serverless from 'serverless';
import type ServerlessPlugin from 'serverless/classes/Plugin';
import chokidar from 'chokidar';
import anymatch from 'anymatch';

import {
  assertIsString,
  assertIsSupportedRuntime,
  buildServerlessV3LoggerFromLegacyLogger,
  extractFunctionEntries,
  isNodeMatcherKey,
  mergePackagePatterns,
  providerRuntimeMatcher,
} from './helper';
import { packExternalModules } from './pack-externals';
import { pack, copyPreBuiltResources } from './pack';
import { preOffline } from './pre-offline';
import { preLocal } from './pre-local';
import { bundle } from './bundle';
import { BUILD_FOLDER, LOCAL_PREFIX, ONLY_PREFIX, SERVERLESS_FOLDER, WORK_FOLDER } from './constants';
import type {
  BuildContext,
  ConfigFn,
  Configuration,
  EsbuildFunctionDefinitionHandler,
  FileBuildResult,
  FunctionBuildResult,
  ImprovedServerlessOptions,
  Plugins,
  ReturnPluginsFn,
  ESMPluginsModule,
  ServerlessWithDeprecation,
} from './types';
import { isESMModule } from './utils';

function updateFile(op: string, src: string, dest: string) {
  if (['add', 'change', 'addDir'].includes(op)) {
    fs.copySync(src, dest, {
      dereference: true,
      errorOnExist: false,
      preserveTimestamps: true,
      recursive: true,
    });

    return;
  }

  if (['unlink', 'unlinkDir'].includes(op)) {
    fs.removeSync(dest);
  }
}

class EsbuildServerlessPlugin implements ServerlessPlugin {
  serviceDirPath: string;

  outputWorkFolder: string | undefined;

  workDirPath: string | undefined;

  outputBuildFolder: string | undefined;

  buildDirPath: string | undefined;

  packageOutputPath: string = SERVERLESS_FOLDER;

  log: ServerlessPlugin.Logging['log'];

  serverless: ServerlessWithDeprecation;

  options: ImprovedServerlessOptions;

  hooks: ServerlessPlugin.Hooks;

  buildOptions: Configuration | undefined;

  private hasExplicitTarget = false;

  buildResults: FunctionBuildResult[] | undefined;

  /** Used for storing previous esbuild build results so we can rebuild more efficiently */
  buildCache: Record<string, FileBuildResult> = {};

  /** Every esbuild context not disposed of yet, including those of failed builds, which never reach the cache */
  buildContexts: Promise<BuildContext>[] = [];

  // These are bound to imported functions.
  packExternalModules: typeof packExternalModules;

  pack: typeof pack;

  copyPreBuiltResources: typeof copyPreBuiltResources;

  preOffline: typeof preOffline;

  preLocal: typeof preLocal;

  bundle: typeof bundle;

  constructor(serverless: Serverless, options: ImprovedServerlessOptions, logging?: ServerlessPlugin.Logging) {
    this.serverless = serverless;
    this.options = options;
    this.log = logging?.log || buildServerlessV3LoggerFromLegacyLogger(this.serverless.cli, this.options.verbose);
    // eslint-disable-next-line @typescript-eslint/ban-ts-comment
    // @ts-ignore old versions use servicePath, new versions serviceDir. Types will use only one of them
    this.serviceDirPath = this.serverless.config.serviceDir || this.serverless.config.servicePath;

    this.packExternalModules = packExternalModules.bind(this);
    this.pack = pack.bind(this);
    this.copyPreBuiltResources = copyPreBuiltResources.bind(this);
    this.preOffline = preOffline.bind(this);
    this.preLocal = preLocal.bind(this);
    this.bundle = bundle.bind(this);

    // This tells serverless that this skipEsbuild property can exist in a function definition, but isn't required.
    // That way a user could skip a function if they have defined their own artifact, for example.
    this.serverless.configSchemaHandler.defineFunctionProperties(this.serverless.service.provider.name, {
      properties: {
        skipEsbuild: { type: 'boolean' },
      },
    });

    this.hooks = {
      initialize: async () => {
        await this.init();
        if (this.buildOptions?.skipBuild) {
          this.prepare();
          await this.copyPreBuiltResources();
        }
      },
      'before:run:run': async () => {
        this.log.verbose('before:run:run');
        await this.bundle();
        await this.packExternalModules();
        await this.copyExtras();
      },
      'before:offline:start': async () => {
        this.log.verbose('before:offline:start');
        await this.bundle();
        await this.packExternalModules();
        await this.copyExtras();
        await this.preOffline();
        this.watch();
      },
      'before:offline:start:init': async () => {
        this.log.verbose('before:offline:start:init');
        await this.bundle();
        await this.packExternalModules();
        await this.copyExtras();
        await this.preOffline();
        this.watch();
      },
      'before:package:createDeploymentArtifacts': async () => {
        this.log.verbose('before:package:createDeploymentArtifacts');
        if (this.functionEntries?.length > 0) {
          await this.bundle();
          await this.packExternalModules();
          await this.copyExtras();
          await this.pack();
        }
      },
      'after:package:createDeploymentArtifacts': async () => {
        this.log.verbose('after:package:createDeploymentArtifacts');
        await this.disposeContexts();
        await this.cleanup();
      },
      'before:deploy:function:packageFunction': async () => {
        this.log.verbose('after:deploy:function:packageFunction');
        await this.bundle();
        await this.packExternalModules();
        await this.copyExtras();
        await this.pack();
      },
      'after:deploy:function:packageFunction': async () => {
        this.log.verbose('after:deploy:function:packageFunction');
        await this.disposeContexts();
        await this.cleanup();
      },
      'before:invoke:local:invoke': async () => {
        this.log.verbose('before:invoke:local:invoke');
        const localFunction = this.options.function;
        if (localFunction && mergePackagePatterns(this.functions[localFunction]?.package).length) {
          // A later package command must not pick up this function's unprefixed files.
          assertIsString(this.buildDirPath);
          this.buildDirPath = path.join(this.buildDirPath, `${LOCAL_PREFIX}${encodeURIComponent(localFunction)}`);
        }
        await this.bundle();
        await this.packExternalModules();
        await this.copyExtras(localFunction);
        await this.preLocal();
      },
      'after:invoke:local:invoke': async () => {
        await this.disposeContexts();
      },
      // the "after" hooks do not run when a command fails, and an undisposed context keeps the process alive
      error: async () => {
        await this.disposeContexts();
      },
    };
  }

  private async init() {
    this.buildOptions = await this.getBuildOptions();
    this.outputWorkFolder = this.buildOptions.outputWorkFolder || WORK_FOLDER;
    this.outputBuildFolder = this.buildOptions.outputBuildFolder || BUILD_FOLDER;
    this.packageOutputPath = this.options.package || SERVERLESS_FOLDER;
    this.workDirPath = path.join(this.serviceDirPath, this.outputWorkFolder);
    this.buildDirPath = path.join(this.workDirPath, this.outputBuildFolder);
  }

  private getRuntimeTarget(runtime: string | undefined) {
    const runtimeMatcher = providerRuntimeMatcher[this.serverless.service.provider.name];

    return isNodeMatcherKey(runtime) ? runtimeMatcher?.[runtime] : undefined;
  }

  /**
   * Checks if the runtime for the given function is nodejs.
   * If the runtime is not set , checks the global runtime.
   * @param {Serverless.FunctionDefinitionHandler} func the function to be checked
   * @returns {boolean} true if the function/global runtime is nodejs; false, otherwise
   */
  private isNodeFunction(func: Serverless.FunctionDefinitionHandler): boolean {
    return typeof this.getRuntimeTarget(func.runtime || this.serverless.service.provider.runtime) === 'string';
  }

  /** The esbuild target for the runtime of the given function, unless the user set a target. */
  getInferredTarget(func: Serverless.FunctionDefinitionHandler) {
    if (this.hasExplicitTarget) return undefined;

    return this.getRuntimeTarget(func.runtime || this.serverless.service.provider.runtime);
  }

  /**
   * Checks if the function has a handler
   * @param {Serverless.FunctionDefinitionHandler | Serverless.FunctionDefinitionImage} func the function to be checked
   * @returns {boolean} true if the function has a handler
   */
  private isFunctionDefinitionHandler(
    func: Serverless.FunctionDefinitionHandler | Serverless.FunctionDefinitionImage
  ): func is Serverless.FunctionDefinitionHandler {
    return Boolean((func as Serverless.FunctionDefinitionHandler)?.handler);
  }

  get functions(): Record<string, Serverless.FunctionDefinitionHandler> {
    const functions = this.options.function
      ? {
          [this.options.function]: this.serverless.service.getFunction(this.options.function),
        }
      : this.serverless.service.functions;

    assert(this.buildOptions, 'buildOptions is not defined');
    const { buildOptions } = this;
    // ignore all functions with a different runtime than nodejs:
    const nodeFunctions: Record<string, Serverless.FunctionDefinitionHandler> = {};

    for (const [functionAlias, fn] of Object.entries(functions)) {
      const currFn = fn as EsbuildFunctionDefinitionHandler;
      if (this.isFunctionDefinitionHandler(currFn) && this.isNodeFunction(currFn)) {
        if (currFn.disposeContext !== undefined) {
          this.serverless.logDeprecation?.(
            'ESBUILD_FUNCTION_DISPOSE_CONTEXT',
            `Function "${functionAlias}": the per-function "disposeContext" option is deprecated and ignored. Use "custom.esbuild.disposeContext" instead.`
          );
        }

        if (buildOptions.skipBuild && !buildOptions.skipBuildExcludeFns?.includes(functionAlias)) {
          currFn.skipEsbuild = true;
        }

        nodeFunctions[functionAlias] = currFn;
      }
    }

    return nodeFunctions;
  }

  get plugins(): Plugins {
    if (!this.buildOptions?.plugins) {
      return [];
    }

    if (Array.isArray(this.buildOptions.plugins)) {
      return this.buildOptions.plugins;
    }

    let plugins: Plugins | ReturnPluginsFn | ESMPluginsModule = require(path.join(
      this.serviceDirPath,
      this.buildOptions.plugins
    ));

    if (isESMModule(plugins)) {
      plugins = plugins.default;
    }

    if (typeof plugins === 'function') {
      return plugins(this.serverless);
    }

    return plugins;
  }

  get packagePatterns() {
    const { service } = this.serverless;
    const patterns: string[] = [];
    const ignored: string[] = [];

    for (const pattern of service.package.patterns) {
      if (pattern.startsWith('!')) {
        ignored.push(pattern.slice(1));
      } else {
        patterns.push(pattern);
      }
    }

    for (const fn of Object.values(this.functions)) {
      const fnPatterns = Arr.ensure(fn.package?.patterns ?? []);

      for (const pattern of fnPatterns) {
        if (pattern.startsWith('!')) {
          ignored.push(pattern.slice(1));
        } else {
          patterns.push(pattern);
        }
      }
    }

    return { patterns, ignored };
  }

  /** The provider runtime can be left out if every function with a handler sets its own and one of them is a Node runtime. */
  private canOmitProviderRuntime(): boolean {
    const { provider, functions } = this.serverless.service;
    // the google entry from package.json is built for the provider runtime
    if (provider.runtime !== undefined || provider.name === 'google') return false;

    const handlers = Object.values(functions ?? {}).filter((func) => this.isFunctionDefinitionHandler(func));

    return handlers.every((func) => Boolean(func.runtime)) && handlers.some((func) => this.isNodeFunction(func));
  }

  private async getBuildOptions() {
    if (this.buildOptions) return this.buildOptions;

    const DEFAULT_BUILD_OPTIONS: Partial<Configuration> = {
      concurrency: Infinity,
      zipConcurrency: Infinity,
      bundle: true,
      target: 'node18',
      external: [],
      exclude: ['aws-sdk'],
      nativeZip: false,
      packager: 'npm',
      packagerOptions: {
        noInstall: false,
        ignoreLockfile: false,
      },
      installExtraArgs: [],
      watch: {
        pattern: './**/*.(js|ts)',
        chokidar: {
          ignoreInitial: true,
        },
      },
      keepOutputDirectory: false,
      platform: 'node',
      outputFileExtension: '.js',
      skipBuild: false,
      skipBuildExcludeFns: [],
      stripEntryResolveExtensions: false,
      disposeContext: true, // default true
    };

    const providerRuntime = this.serverless.service.provider.runtime;

    if (!this.canOmitProviderRuntime()) {
      assertIsSupportedRuntime(providerRuntime);
    }

    const target = this.getRuntimeTarget(providerRuntime);

    const resolvedOptions = {
      ...(target ? { target } : {}),
    };
    const withDefaultOptions = mergeDeepRight(DEFAULT_BUILD_OPTIONS);
    const withResolvedOptions = mergeDeepRight(withDefaultOptions(resolvedOptions));

    const configPath: string | undefined = this.serverless.service.custom?.esbuild?.config;

    const config: ConfigFn | undefined = (() => {
      if (!configPath) return undefined;
      const mod = require(path.join(this.serviceDirPath, configPath));
      return mod?.default ?? mod;
    })();

    const configOptions = config ? await config(this.serverless) : this.serverless.service.custom?.esbuild ?? {};

    const resolved = withResolvedOptions<Configuration>(configOptions) as Configuration;
    this.hasExplicitTarget = Object.keys(configOptions).includes('target');

    if (configOptions.watch?.ignore === undefined) {
      resolved.watch.ignore = [
        resolved.outputWorkFolder || WORK_FOLDER,
        'dist',
        'node_modules',
        resolved.outputBuildFolder || BUILD_FOLDER,
      ];
    }

    return resolved;
  }

  get functionEntries() {
    return extractFunctionEntries(
      this.serviceDirPath,
      this.serverless.service.provider.name,
      this.functions,
      this.buildOptions?.resolveExtensions
    );
  }

  watch(): void {
    assert(this.buildOptions, 'buildOptions is not defined');

    const defaultPatterns = Arr.ensure(this.buildOptions.watch.pattern ?? []);
    const defaultIgnored = Arr.ensure(this.buildOptions.watch.ignore ?? []);

    const { patterns, ignored } = this.packagePatterns;

    const allPatterns: string[] = [...defaultPatterns, ...patterns];
    const allIgnored: string[] = [...defaultIgnored, ...ignored];

    const options = {
      ignored: allIgnored,
      ...this.buildOptions.watch.chokidar,
    };

    chokidar.watch(allPatterns, options).on('all', (eventName, srcPath) =>
      this.bundle()
        .then(() => this.updateFile(eventName, srcPath))
        .then(() => this.notifyServerlessOffline())
        .then(() => this.log.verbose('Watching files for changes...'))
        .catch(() => this.log.error('Bundle error, waiting for a file change to reload...'))
    );
  }

  prepare() {
    assertIsString(this.buildDirPath, 'buildDirPath is not a string');
    assertIsString(this.workDirPath, 'workDirPath is not a string');

    fs.mkdirpSync(this.buildDirPath);
    fs.mkdirpSync(path.join(this.workDirPath, SERVERLESS_FOLDER));
    // exclude serverless-esbuild
    this.serverless.service.package = {
      ...(this.serverless.service.package || {}),
      patterns: mergePackagePatterns(this.serverless.service.package, ['!node_modules/serverless-esbuild']),
    };

    for (const fn of Object.values(this.functions)) {
      const patterns = mergePackagePatterns(fn.package);

      fn.package = {
        ...(fn.package || {}),
        ...(patterns.length && { patterns }),
      };
    }
  }

  notifyServerlessOffline() {
    this.serverless.pluginManager.spawn('offline:functionsUpdated');
  }

  async updateFile(op: string, filename: string) {
    assertIsString(this.buildDirPath, 'buildDirPath is not a string');

    const { service } = this.serverless;

    const patterns = Arr.ensure(service.package.patterns ?? []);

    if (
      patterns.length > 0 &&
      anymatch(
        patterns.filter((pattern) => !pattern.startsWith('!')),
        filename
      )
    ) {
      const destFileName = path.resolve(path.join(this.buildDirPath, filename));

      updateFile(op, path.resolve(filename), destFileName);

      return;
    }

    for (const [functionAlias, fn] of Object.entries(this.functions)) {
      if (fn.package?.patterns?.length === 0) {
        continue;
      }

      if (
        anymatch(
          Arr.ensure(fn.package?.patterns ?? []).filter((pattern) => !pattern.startsWith('!')),
          filename
        )
      ) {
        const destFileName = path.resolve(path.join(this.buildDirPath, `${ONLY_PREFIX}${functionAlias}`, filename));

        updateFile(op, path.resolve(filename), destFileName);

        return;
      }
    }
  }

  /** Link or copy extras such as node_modules or package.patterns definitions */
  async copyExtras(localFunction?: string) {
    assertIsString(this.buildDirPath, 'buildDirPath is not a string');

    const { service } = this.serverless;

    const packagePatterns = Arr.ensure(service.package.patterns ?? []);

    // include any "extras" from the "patterns" section
    if (packagePatterns.length) {
      const files = await globby(packagePatterns);

      for (const filename of files) {
        const destFileName = path.resolve(path.join(this.buildDirPath, filename));

        updateFile('add', path.resolve(filename), destFileName);
      }
    }

    // include any "extras" from the individual function "patterns" section
    for (const [functionAlias, fn] of Object.entries(this.functions)) {
      const patterns = Arr.ensure(fn.package?.patterns ?? []);

      if (!patterns.length) {
        continue;
      }

      // Local invocation runs from the build directory without the zip step that strips the prefix.
      const prefix = functionAlias === localFunction ? '' : `${ONLY_PREFIX}${functionAlias}`;
      const files = await globby(patterns);

      for (const filename of files) {
        const destFileName = path.resolve(path.join(this.buildDirPath, prefix, filename));

        updateFile('add', path.resolve(filename), destFileName);
      }
    }
  }

  /**
   * Move built code to the serverless folder, taking into account individual
   * packaging preferences.
   */
  async moveArtifacts(): Promise<void> {
    assertIsString(this.workDirPath, 'workDirPath is not a string');

    const { service } = this.serverless;

    const builtArtifactsPath = path.join(this.workDirPath, SERVERLESS_FOLDER);

    // nothing was built (e.g. the service has no functions to bundle)
    if (!(await fs.pathExists(builtArtifactsPath))) {
      return;
    }

    await fs.copy(builtArtifactsPath, path.join(this.serviceDirPath, SERVERLESS_FOLDER));

    if (service.package.individually === true || this.options.function) {
      Object.values(this.functions).forEach((func) => {
        if (func.package?.artifact) {
          // eslint-disable-next-line no-param-reassign
          func.package.artifact = path.join(SERVERLESS_FOLDER, path.basename(func.package.artifact));
        }
      });

      return;
    }

    if (service.package.artifact) {
      service.package.artifact = path.join(SERVERLESS_FOLDER, path.basename(service.package.artifact));
    }
  }

  async disposeContexts(): Promise<void> {
    if (!this.buildOptions?.disposeContext) return;

    // a context can still be pending when another build fails, and a rejected one has nothing to dispose of
    for (const context of await Promise.allSettled(this.buildContexts.splice(0))) {
      if (context.status === 'fulfilled') {
        await context.value.dispose();
      }
    }
  }

  async cleanup(): Promise<void> {
    await this.moveArtifacts();

    // Remove temp build folder
    if (!this.buildOptions?.keepOutputDirectory) {
      assertIsString(this.workDirPath, 'workDirPath is not a string');

      fs.removeSync(path.join(this.workDirPath));
    }
  }
}

export = EsbuildServerlessPlugin;
