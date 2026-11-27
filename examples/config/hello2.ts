import validateIsin from 'isin-validator';

// modern module syntax
export async function handler(
  event: unknown,
  context: unknown,
  callback: (error: Error | null, result: unknown) => void
) {
  // external dependencies have dependencies of their own
  console.log(validateIsin('US0378331005'));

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
