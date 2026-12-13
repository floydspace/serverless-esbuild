import { execSync } from 'child_process';
import fs from 'fs';
import path from 'path';

test('config', () => {
  const testArtifactPath = path.resolve(__dirname, '../.test-artifacts/config/.serverless');

  for (const handler of ['hello1.js', 'hello2.js']) {
    const contents = fs.readFileSync(path.join(testArtifactPath, handler)).toString();

    // `minify: true` from config.js
    expect(contents.trim().split('\n')).toHaveLength(1);
  }

  // `external: ['lodash']` from config.js: lodash is required at runtime instead of being bundled
  const hello1Contents = fs.readFileSync(path.join(testArtifactPath, 'hello1.js')).toString();
  expect(hello1Contents).toContain('require("lodash")');
  expect(fs.existsSync(path.join(testArtifactPath, 'node_modules', 'lodash', 'package.json'))).toBe(true);

  // `isin-validator` is external too, its own dependencies are packed next to it in a flat node_modules folder
  const hello2Contents = fs.readFileSync(path.join(testArtifactPath, 'hello2.js')).toString();
  expect(hello2Contents).toContain('require("isin-validator")');
  for (const dependency of ['isin-validator', 'i18n-iso-countries', 'diacritics']) {
    expect(fs.existsSync(path.join(testArtifactPath, 'node_modules', dependency, 'package.json'))).toBe(true);
  }

  // `@middy/*` from config.js is expanded to the `@middy/core` and `@middy/util` dependencies, both packed
  const hello3Contents = fs.readFileSync(path.join(testArtifactPath, 'hello3.js')).toString();
  expect(hello3Contents).toContain('require("@middy/core")');
  for (const dependency of ['@middy/core', '@middy/util']) {
    expect(fs.existsSync(path.join(testArtifactPath, 'node_modules', dependency, 'package.json'))).toBe(true);
  }

  // `bundledManifest: true` from config.js: each zip carries a pnpm-lock.yaml with its own dependencies,
  // `lodash` is external in hello1 and `isin-validator` in hello2, which also bundles `semver`
  const pnpmLock = (zipName: string) =>
    execSync(`unzip -p ${zipName} pnpm-lock.yaml`, { cwd: testArtifactPath }).toString();

  expect(pnpmLock('hello1.zip')).toMatchSnapshot();
  expect(pnpmLock('hello2.zip')).toMatchSnapshot();
});
