import validateIsin from 'isin-validator';
import semver from 'semver';

// modern module syntax
export async function handler(
  event: unknown,
  context: unknown,
  callback: (error: Error | null, result: unknown) => void
) {
  // external dependencies have dependencies of their own
  console.log(validateIsin('US0378331005'));

  // dependencies that are bundled work as expected
  console.log(semver.valid('1.0.0'));

  // async/await also works out of the box
  await new Promise((resolve) => setTimeout(resolve, 500));

  const response = {
    statusCode: 200,
    body: JSON.stringify({
      message: validateIsin('US0378331005') ? 'ISIN is fine!' : 'ISIN is invalid!',
      input: event,
    }),
  };

  callback(null, response);
}
