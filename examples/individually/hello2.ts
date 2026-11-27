import semver from 'semver';

// modern module syntax
export async function handler(
  event: unknown,
  context: unknown,
  callback: (error: Error | null, result: unknown) => void
) {
  // dependencies that are bundled work as expected
  console.log(semver.valid('1.0.0'));

  // async/await also works out of the box
  await new Promise((resolve) => setTimeout(resolve, 500));

  const response = {
    statusCode: 200,
    body: JSON.stringify({
      message: 'Go Serverless v1.0! Your function executed successfully!',
      input: event,
    }),
  };

  callback(null, response);
}
