import { proxyPublishedSalesRequest } from '../../../../src/sales/published-proxy.mjs';

// User traffic must never fetch official API. Only the scheduled publisher may do so.
export function onRequest(context) {
  return proxyPublishedSalesRequest(context);
}
