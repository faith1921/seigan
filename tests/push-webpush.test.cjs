'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

test('RFC 8291 Appendix A vector: our encryption is byte-identical to the specification', async () => {
  const { encryptPayload, base64urlDecode, base64urlEncode } = await import('../src/deploy/push/webpush.mjs');
  const asPrivate = base64urlDecode('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw');
  const asPublic = base64urlDecode('BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8');
  const jwk = { kty: 'EC', crv: 'P-256', x: base64urlEncode(asPublic.slice(1, 33)), y: base64urlEncode(asPublic.slice(33)), d: base64urlEncode(asPrivate), ext: true };
  const ephemeral = {
    privateKey: await crypto.subtle.importKey('jwk', jwk, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']),
    publicKey: await crypto.subtle.importKey('jwk', { ...jwk, d: undefined }, { name: 'ECDH', namedCurve: 'P-256' }, true, []),
  };
  const body = await encryptPayload(
    { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' },
    new TextEncoder().encode('When I grow up, I want to be a watermelon'),
    { ephemeral, salt: base64urlDecode('DGv6ra1nlYgDCS1FRnbzlw') });
  assert.equal(base64urlEncode(body),
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
});

test('encrypt -> decrypt round trip for a CJK payload; tampering and wrong keys fail', async () => {
  const { encryptPayload } = await import('../src/deploy/push/webpush.mjs');
  const { makeSubscriber, decryptPayload } = await import('./helpers/webpush-decrypt.mjs');
  const device = await makeSubscriber();
  const text = JSON.stringify({ v: 1, title: '抽選開始', body: '日本時間 1/17 13:00（台灣時間 12:00）' });
  const body = await encryptPayload(device.keys, new TextEncoder().encode(text));
  assert.equal(await decryptPayload(body, device), text);
  const other = await makeSubscriber();
  await assert.rejects(decryptPayload(body, other));
  const tampered = body.slice(); tampered[tampered.length - 3] ^= 1;
  await assert.rejects(decryptPayload(tampered, device));
  await assert.rejects(encryptPayload(device.keys, new Uint8Array(4000)), RangeError);
  await assert.rejects(encryptPayload({ p256dh: 'AAAA', auth: device.keys.auth }, new Uint8Array(3)), TypeError);
});

async function vapidPair() {
  const { base64urlEncode } = await import('../src/deploy/push/webpush.mjs');
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  return { publicKey: base64urlEncode(raw), privateKey: jwk.d, subject: 'mailto:owner@example.invalid', verifyKey: pair.publicKey };
}

test('VAPID header carries a valid ES256 JWT scoped to the push service origin with exp < 24h', async () => {
  const { vapidAuthorization, base64urlDecode } = await import('../src/deploy/push/webpush.mjs');
  const vapid = await vapidPair();
  const now = Date.UTC(2030, 0, 1);
  const header = await vapidAuthorization('https://fcm.googleapis.com/fcm/send/abc', vapid, now);
  const [, jwt, key] = /^vapid t=([^,]+), k=(.+)$/.exec(header);
  assert.equal(key, vapid.publicKey);
  const [h, c, s] = jwt.split('.');
  const claims = JSON.parse(new TextDecoder().decode(base64urlDecode(c)));
  assert.equal(claims.aud, 'https://fcm.googleapis.com');
  assert.equal(claims.sub, 'mailto:owner@example.invalid');
  assert.ok(claims.exp - now / 1000 <= 24 * 3600 && claims.exp > now / 1000);
  assert.deepEqual(JSON.parse(new TextDecoder().decode(base64urlDecode(h))), { typ: 'JWT', alg: 'ES256' });
  assert.ok(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, vapid.verifyKey, base64urlDecode(s), new TextEncoder().encode(h + '.' + c)));
});

test('endpoints are limited to real push services (SSRF guard) and statuses are classified', async () => {
  const { isAllowedPushEndpoint, classifyPushStatus, sendWebPush } = await import('../src/deploy/push/webpush.mjs');
  for (const ok of ['https://fcm.googleapis.com/fcm/send/x', 'https://updates.push.services.mozilla.com/wpush/v2/x', 'https://web.push.apple.com/Qx', 'https://wns2-par02p.notify.windows.com/w/?token=x']) assert.equal(isAllowedPushEndpoint(ok), true, ok);
  for (const bad of ['http://fcm.googleapis.com/x', 'https://evil.example/x', 'https://fcm.googleapis.com.evil.example/x', 'https://127.0.0.1/x', 'https://user:p@fcm.googleapis.com/x', 'https://fcm.googleapis.com:8443/x', 'javascript:alert(1)', 'not a url']) assert.equal(isAllowedPushEndpoint(bad), false, bad);
  assert.deepEqual([201, 404, 410, 429, 500, 503, 400, 401, 403, 413].map(classifyPushStatus), ['ok', 'gone', 'gone', 'retry', 'retry', 'retry', 'fatal', 'fatal', 'fatal', 'fatal']);
  let called = false;
  const result = await sendWebPush({ subscription: { endpoint: 'https://evil.example/x', p256dh: 'x', auth: 'y' }, payload: {}, vapid: {}, fetchImpl: async () => { called = true; } });
  assert.equal(called, false);
  assert.equal(result.class, 'gone');
});

test('sendWebPush sends only an encrypted body, never follows redirects, and reports network errors without leaking the endpoint', async () => {
  const { sendWebPush } = await import('../src/deploy/push/webpush.mjs');
  const { makeSubscriber, decryptPayload } = await import('./helpers/webpush-decrypt.mjs');
  const device = await makeSubscriber(); const vapid = await vapidPair();
  const endpoint = 'https://fcm.googleapis.com/fcm/send/SECRET-TOKEN-123';
  let seen;
  const ok = await sendWebPush({ subscription: { endpoint, ...device.keys }, payload: { v: 1, title: 't' }, vapid, ttl: 120, topic: 'abc', fetchImpl: async (url, init) => { seen = { url, init }; return new Response(null, { status: 201 }); } });
  assert.equal(ok.class, 'ok');
  assert.equal(seen.init.redirect, 'manual');
  assert.equal(seen.init.credentials, 'omit');
  assert.equal(seen.init.headers.TTL, '120');
  assert.equal(seen.init.headers.Topic, 'abc');
  assert.equal(seen.init.headers['Content-Encoding'], 'aes128gcm');
  assert.deepEqual(JSON.parse(await decryptPayload(seen.init.body, device)), { v: 1, title: 't' });
  assert.ok(!Buffer.from(seen.init.body).includes('"title"'), 'payload must not be readable on the wire');
  const down = await sendWebPush({ subscription: { endpoint, ...device.keys }, payload: {}, vapid, fetchImpl: async () => { throw Object.assign(new Error('boom ' + endpoint), { name: 'NetworkError' }); } });
  assert.equal(down.class, 'retry');
  assert.ok(!JSON.stringify(down).includes('SECRET-TOKEN'));
});
