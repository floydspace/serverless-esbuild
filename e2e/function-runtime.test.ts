import fs from 'fs';
import path from 'path';

test('function runtime', () => {
  const testArtifactPath = path.resolve(__dirname, '../.test-artifacts/function-runtime/.serverless');

  const inheritedContents = fs.readFileSync(path.join(testArtifactPath, 'inherited.js'), 'utf8');
  const overrideContents = fs.readFileSync(path.join(testArtifactPath, 'override.js'), 'utf8');

  expect(inheritedContents).not.toContain('??=');
  expect(overrideContents).toContain('??=');
  expect(inheritedContents).toMatchSnapshot();
  expect(overrideContents).toMatchSnapshot();

  const { Resources } = require(path.join(testArtifactPath, 'cloudformation-template-update-stack.json'));

  expect(Resources.InheritedLambdaFunction.Properties.Runtime).toBe('nodejs14.x');
  expect(Resources.OverrideLambdaFunction.Properties.Runtime).toBe('nodejs20.x');
});
