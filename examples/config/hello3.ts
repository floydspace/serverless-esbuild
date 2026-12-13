import middy from '@middy/core';
import { normalizeHttpResponse } from '@middy/util';

// `@middy/*` in `external` is expanded to the matching dependencies of package.json
export const handler = middy(async (event: unknown) => ({
  statusCode: 200,
  body: JSON.stringify({ message: 'middy is external', input: event }),
})).after((request) => {
  normalizeHttpResponse(request);
});
