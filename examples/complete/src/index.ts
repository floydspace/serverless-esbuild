import validateIsin from 'isin-validator';
import semver from 'semver';

export async function handler(event: string) {
  const isInvalid = validateIsin(event);

  return {
    statusCode: 200,
    body: JSON.stringify({
      message: isInvalid ? 'ISIN is invalid!' : 'ISIN is fine!',
      input: event,
      version: semver.valid('1.0.0'),
    }),
  };
}
