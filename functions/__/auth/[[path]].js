import { proxyFirebaseAuth } from '../../../src/deploy/firebase-auth-proxy.mjs';

export const onRequest = context => proxyFirebaseAuth(context);
