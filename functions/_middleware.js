import { isPrivateRepositoryPath, privatePathResponse } from '../src/deploy/private-paths.mjs';
import { withSecurityHeaders } from '../src/deploy/security-headers.mjs';

export async function onRequest(context) {
  const { pathname } = new URL(context.request.url);
  if (isPrivateRepositoryPath(pathname)) return privatePathResponse();
  const response = await context.next();
  // Static assets already receive `_headers`; Function responses (the sales proxy) do not.
  return pathname.startsWith('/api/') ? withSecurityHeaders(response) : response;
}
