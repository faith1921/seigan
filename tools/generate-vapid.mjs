// Generates a VAPID key pair for the Web Push PREVIEW environment.   node tools/generate-vapid.mjs
// Prints the values to stdout only. Store VAPID_PRIVATE_KEY as an encrypted Cloudflare Pages *Preview* secret; never commit it.
import { base64urlEncode } from '../src/deploy/push/webpush.mjs';

const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
console.log('VAPID_PUBLIC_KEY=' + base64urlEncode(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))));
console.log('VAPID_PRIVATE_KEY=' + jwk.d);
console.log('PUSH_DISPATCH_TOKEN=' + base64urlEncode(crypto.getRandomValues(new Uint8Array(32))));
