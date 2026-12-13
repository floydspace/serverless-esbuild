module.exports = () => {
  return {
    packager: 'pnpm',
    bundledManifest: true,
    bundle: true,
    minify: true,
    sourcemap: false,
    keepNames: true,
    external: ['lodash', 'isin-validator', '@middy/*'],
    plugins: [
      {
        name: 'log-lodash',
        setup(build) {
          // test interception : log all lodash imports
          build.onResolve({ filter: /^lodash$/ }, (args) => {
            console.log(args);
          });
        },
      },
    ],
  };
};
