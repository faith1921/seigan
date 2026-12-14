'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

test('strict integers reject hex, exponent, padded and signed text', async () => {
  const { parseStrictInteger } = await import('../src/utils/integers.mjs');
  for (const good of [0, 7, '0', '7', '100000', '1,000', '12,345', 100000]) assert.notEqual(parseStrictInteger(good), null, String(good));
  for (const bad of ['0x10', '0b11', '0o7', '1e3', '1E3', ' 7 ', '7 ', '+7', '-1', '1.0', '1.5', '007', '1,00', '1,0000', '', '٣', 'Infinity', 'NaN', 1.5, -1, NaN, Infinity, null, undefined, {}, [], '9'.repeat(16)]) {
    assert.equal(parseStrictInteger(bad), null, JSON.stringify(bad));
  }
});

test('ticket patches never coerce non-standard numeric strings', async () => {
  const { applyTicketPatch } = await import('../src/services/tickets.mjs');
  const lot = { id: 'l', ownedQuantity: 3, attendedQuantity: 0, remainingQuantity: 3, participationStatus: 'unattended' };
  for (const bad of ['0x10', '1e3', ' 7 ', '-1', '1.5', '٣', '0b1']) {
    assert.throws(() => applyTicketPatch(lot, { ownedQuantity: bad }), /整數/, bad);
    assert.throws(() => applyTicketPatch(lot, { attendedQuantity: bad }), /整數/, bad);
  }
  assert.equal(applyTicketPatch(lot, { ownedQuantity: '5' }).ownedQuantity, 5);
  assert.equal(applyTicketPatch(lot, { ownedQuantity: '1,000' }).ownedQuantity, 1000);
});

function emptyData() {
  return Object.fromEntries(['applications', 'deletedRecords', 'events', 'importBatches', 'members', 'participation', 'settings', 'sourceLinks', 'ticketLots'].map(k => [k, []]));
}
const archive = data => JSON.stringify({ format: 'ticketly-v2-json', version: 1, data });

test('backup import rejects __proto__ keys, deep nesting and oversized row counts with clear errors', async () => {
  const backup = await import('../src/services/backup.mjs');
  const data = emptyData();
  data.events = [{ id: 'e1', name: 'E', date: '2099-01-01', dateConfidence: 'confirmed' }];
  data.members = [{ id: 'm1', name: 'M' }];
  data.ticketLots = [{ id: 'l1', eventId: 'e1', memberId: 'm1', ownedQuantity: 1, attendedQuantity: 0, remainingQuantity: 1, participationStatus: 'unattended', ticketComposition: [] }];
  assert.equal((await backup.prepareBackupImport(archive(data))).kind, 'ticketly-v2-json');

  const proto = archive(data).replace('"id":"l1"', '"id":"l1","__proto__":{"eventId":"e1"}');
  await assert.rejects(backup.prepareBackupImport(proto), /不允許的欄位/);
  assert.equal({}.eventId, undefined);
  // A-001: preview and restore must reject the same inherited-identifier archives (id, not only references).
  const inheritedId = archive(data).replace('"id":"l1"', '"__proto__":{"id":"l1"}');
  await assert.rejects(backup.prepareBackupImport(inheritedId), /不允許的欄位/);
  await assert.rejects(backup.restoreJsonBackup({ transaction() { assert.fail('must not touch the database'); } }, { kind: 'ticketly-v2-json', data: JSON.parse(inheritedId).data }, 0), /不允許的欄位/);

  let deep = '"x"';
  for (let i = 0; i < 20_000; i += 1) deep = `{"a":${deep}}`;
  const nested = archive(data).replace('"ticketComposition":[]', `"ticketComposition":[],"deep":${deep}`);
  await assert.rejects(backup.prepareBackupImport(nested), error => /巢狀層級過深/.test(error.message) && !/call stack/i.test(error.message));

  const many = emptyData();
  for (const store of ['importBatches', 'participation', 'settings', 'sourceLinks', 'applications', 'deletedRecords']) many[store] = new Array(99_999).fill(0);
  await assert.rejects(backup.prepareBackupImport(archive(many)), /總數超過安全上限/);
  const tooBig = emptyData();
  tooBig.events = new Array(backup.BACKUP_MAX_ROWS_PER_STORE + 1).fill(0);
  await assert.rejects(backup.prepareBackupImport(archive(tooBig)), /events 資料超過備份上限/);
});

test('edge is default-deny: only the exact static site files and the sales API are public', async () => {
  const guard = await import('../src/deploy/private-paths.mjs');
  const security = await import('../src/deploy/security-headers.mjs');
  for (const blocked of ['/AGENTS.md', '/agents.md', '/Agents.md', '/AGENTS.MD', '/README.md', '/readme.md', '/docs/', '/docs', '/docs/example.md',
    '/docs/security-review-2026-10-13.md', '/Docs/a.md', '/tests/', '/tests', '/tests/remediation.test.cjs', '/Tests/a.js',
    '/.github/', '/.github/workflows/starwish-acceptance.yml', '/functions/', '/functions/api/sales/[slug]/[resource].js', '/.gitignore',
    '/_headers', '/_routes.json', '/package.json', '/.git/config',
    '/%41GENTS.md', '/docs%2Fa.md', '//docs//a.md', '/AGENTS.md/', '/AGENTS.md.', '/AGENTS.md%20', '/%E0%A4%A',
    '/src/..%2fAGENTS.md', '/src/..%2FAGENTS.md', '/src//../AGENTS.md', '/src/../AGENTS.md', '/src/./../AGENTS.md', '/src/%2e%2e/AGENTS.md',
    '/src/', '/src', '/src/main.mjs/', '/SRC/main.mjs', '/src/MAIN.mjs', '/src/deploy/private-paths.mjs', '/src/x.js', '/src/..\\AGENTS.md', '/index.html/', '/app.js.map', '/a\u0000b']) {
    assert.equal(guard.isPrivateRepositoryPath(blocked), true, blocked);
  }
  for (const allowed of ['/', '/index.html', '/app.js', '/styles.css', '/favicon.svg', '/src/main.mjs', '/src/ui/sales.mjs', '/api/sales/akb48-69th/members', '/api/sales/akb48-69th/places']) {
    assert.equal(guard.isPrivateRepositoryPath(allowed), false, allowed);
  }
  const { onRequest } = await import('../functions/_middleware.js');
  for (const url of ['https://seigan.pages.dev/AGENTS.md', 'https://seigan.pages.dev/agents.md', 'https://seigan.pages.dev/src/..%2fAGENTS.md', 'https://seigan.pages.dev/tests/']) {
    const response = await onRequest({ request: new Request(url), next: () => assert.fail(`must not reach static asset: ${url}`) });
    assert.equal(response.status, 404);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    for (const name of Object.keys(security.SECURITY_HEADERS)) assert.ok(response.headers.get(name), `${name} on 404 ${url}`);
  }
  const passthrough = new Response('static');
  for (const url of ['https://seigan.pages.dev/', 'https://seigan.pages.dev/index.html', 'https://seigan.pages.dev/src/main.mjs']) {
    assert.equal(await onRequest({ request: new Request(url), next: () => passthrough }), passthrough, url);
  }
  const api = await onRequest({ request: new Request('https://seigan.pages.dev/api/sales/akb48-69th/members'), next: () => new Response('[]', { headers: { 'content-type': 'application/json' } }) });
  assert.equal(await api.text(), '[]');
  assert.equal(api.headers.get('content-type'), 'application/json');
  for (const [name, value] of Object.entries(security.SECURITY_HEADERS)) assert.equal(api.headers.get(name), value, `${name} on /api`);
});

test('Function-response security headers stay identical to _headers', async () => {
  const security = await import('../src/deploy/security-headers.mjs');
  const declared = Object.fromEntries(read('_headers').split('\n').slice(1).map(line => line.trim().match(/^([^:]+):\s*(.*)$/)).filter(Boolean).map(match => [match[1], match[2]]));
  assert.deepEqual(security.SECURITY_HEADERS, declared);
});

test('_routes.json excludes exactly the static site files (no wildcards) so the Function sees everything else', async () => {
  const guard = await import('../src/deploy/private-paths.mjs');
  const routes = JSON.parse(read('_routes.json'));
  assert.deepEqual(routes.include, ['/*']);
  assert.ok(routes.exclude.length + routes.include.length <= 100, 'Cloudflare allows at most 100 route rules');
  for (const entry of routes.exclude) {
    assert.doesNotMatch(entry, /\*/, `wildcard excludes let traversal variants reach static assets: ${entry}`);
    assert.equal(guard.isPublicSitePath(entry), true, entry);
    if (entry !== '/') assert.ok(fs.existsSync(path.join(root, entry.slice(1))), `stale route exclude ${entry}`);
  }
  const modules = fs.readdirSync(path.join(root, 'src'), { recursive: true })
    .filter(file => file.endsWith('.mjs') && !file.startsWith('deploy')).map(file => `/src/${file.replaceAll(path.sep, '/')}`);
  for (const module of modules) {
    assert.equal(guard.isPublicSitePath(module), true, module);
    assert.ok(routes.exclude.includes(module), `add ${module} to _routes.json exclude (otherwise every page load invokes a Function)`);
  }
  for (const match of read('index.html').matchAll(/(?:src|href)="\.?\/?([^"#?]+)"/g)) {
    assert.ok(routes.exclude.includes(`/${match[1]}`), `index.html references /${match[1]} which is not an excluded static file`);
  }
});

test('workflow pins third-party actions by commit SHA, runs on main pushes with read-only token', () => {
  const workflow = read('.github/workflows/starwish-acceptance.yml');
  const uses = [...workflow.matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)].map(m => m[1]);
  assert.ok(uses.length >= 2);
  for (const ref of uses) assert.match(ref, /^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/, ref);
  assert.match(workflow, /push:\s*\n\s*branches:\s*\n(?:\s*- .+\n)*?\s*- main\n/);
  assert.match(workflow, /permissions:\s*\n\s*contents: read/);
  assert.doesNotMatch(workflow, /pull_request_target/);
  assert.doesNotMatch(workflow, /secrets\./);
});

test('security headers keep strict CSP, Trusted Types and no inline allowances', () => {
  const headers = read('_headers');
  const csp = headers.match(/Content-Security-Policy:\s*(.+)/)[1];
  for (const required of ["default-src 'none'", "script-src 'self'", "connect-src 'self'", "object-src 'none'", "frame-ancestors 'none'", "require-trusted-types-for 'script'", "base-uri 'none'", "form-action 'none'"]) {
    assert.ok(csp.includes(required), required);
  }
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/);
  // Firebase Authentication (popup) + Firestore need these Google origins; any other external origin or wildcard fails.
  const approved = new Set(['https://apis.google.com', 'https://firestore.googleapis.com', 'https://identitytoolkit.googleapis.com', 'https://securetoken.googleapis.com', 'https://www.googleapis.com', 'https://lh3.googleusercontent.com',
    'https://seigan48.firebaseapp.com', 'https://seigan48-preview.firebaseapp.com', 'https://accounts.google.com', 'https://content.googleapis.com']);
  for (const origin of csp.match(/(?:https?:\/\/|\*)[^\s;]*/g) || []) assert.ok(approved.has(origin), `unapproved CSP origin ${origin}`);
  assert.match(csp, /script-src 'self' https:\/\/apis\.google\.com;/);
  assert.match(csp, /trusted-types ticketly-ui ticketly-xml ticketly-sw gapi#gapi goog#html default;/);   // exact Google Auth policies plus the service worker policy
  assert.match(csp, /worker-src 'self';/, 'workers may only come from this origin (Web Push service worker)');
  assert.doesNotMatch(csp, /worker-src[^;]*(?:\*|https?:)/);
  assert.match(headers, /Referrer-Policy: no-referrer/);
  assert.match(headers, /X-Content-Type-Options: nosniff/);
  assert.match(headers, /Strict-Transport-Security:/);
  const firebase = JSON.parse(read('firebase-config.json'));
  assert.equal(firebase.enabled, true);
  assert.ok(csp.includes(`frame-src https://${firebase.firebase.authDomain} `), 'Firebase authDomain must be allowed by frame-src');
  assert.ok(csp.includes('https://seigan48-preview.firebaseapp.com'), 'isolated Preview Auth handler must be allowed by frame-src');
});

test('XLSX writer emits only literal inline strings and numbers, never formula cells', () => {
  const source = read('app.js');
  assert.doesNotMatch(source, /<f[ >\/]/, 'worksheet writer must not emit <f> formula elements');
  assert.match(source, /t="inlineStr"><is><t>\$\{xmlEsc\(value\)\}<\/t><\/is>/);
  assert.doesNotMatch(source, /t="str"|t="e"/);
});

function recycleData({ lotDeleted, tombstone }) {
  const data = emptyData();
  data.events = [{ id: 'e1', name: 'E', date: '2099-01-01', dateConfidence: 'confirmed' }];
  data.members = [{ id: 'm1', name: 'M' }];
  data.ticketLots = [{
    id: 'l1', eventId: 'e1', memberId: 'm1', ownedQuantity: 1, attendedQuantity: 0, remainingQuantity: 1,
    participationStatus: 'unattended', ticketComposition: [], ...(lotDeleted ? { deletedAt: '2026-01-02T00:00:00.000Z' } : {}),
  }];
  data.deletedRecords = tombstone ? [].concat(tombstone) : [];
  return data;
}
const active = (extra = {}) => ({ id: 'deletion:v2:l1', originalId: 'l1', deletedAt: '2026-01-02T00:00:00.000Z', restoredAt: null, status: 'active', history: [], ...extra });

test('backup restore rejects contradictory recycle-bin state and keeps legitimate legacy shapes', async () => {
  const backup = await import('../src/services/backup.mjs');
  // Legitimate shapes
  for (const [name, data] of [
    ['live ticket, no tombstone', recycleData({})],
    ['deleted ticket with one active tombstone', recycleData({ lotDeleted: true, tombstone: active() })],
    ['restored tombstone after undelete', recycleData({ tombstone: active({ status: 'restored', restoredAt: '2026-01-03T00:00:00.000Z' }) })],
    ['legacy tombstone without status', recycleData({ lotDeleted: true, tombstone: { id: 'old', originalId: 'l1' } })],
    ['tombstone-only (ticket row gone)', recycleData({ tombstone: active({ id: 'x', originalId: 'gone' }) })],
  ]) assert.equal((await backup.prepareBackupImport(archive(data))).kind, 'ticketly-v2-json', name);
  // Contradictions
  for (const [name, data, pattern] of [
    ['deletedAt without tombstone (Codex case A)', recycleData({ lotDeleted: true }), /沒有對應紀錄/],
    ['active tombstone for a live ticket (Codex case B)', recycleData({ tombstone: active() }), /未標記刪除/],
    ['two active tombstones for one ticket', recycleData({ lotDeleted: true, tombstone: [active(), active({ id: 'dup' })] }), /多筆有效/],
    ['restored without restoredAt', recycleData({ tombstone: active({ status: 'restored', restoredAt: null }) }), /復原時間/],
    ['active with restoredAt', recycleData({ lotDeleted: true, tombstone: active({ restoredAt: '2026-01-03T00:00:00.000Z' }) }), /復原時間/],
    ['unknown status', recycleData({ tombstone: active({ status: 'weird' }) }), /狀態無效/],
    ['bad deletedAt', recycleData({ lotDeleted: true, tombstone: active() }), null],
  ]) {
    if (!pattern) continue;
    await assert.rejects(backup.prepareBackupImport(archive(data)), pattern, name);
  }
  const badTime = recycleData({ lotDeleted: true, tombstone: active() });
  badTime.ticketLots[0].deletedAt = 'not-a-date';
  await assert.rejects(backup.prepareBackupImport(archive(badTime)), /刪除時間無效/);
});

function pool(extra = {}) {
  const base = { eventId: 'pool-event', eventDate: '2025-06-01', memberId: 'm', part: 1, format: 'physical' };
  const live = (id, owned, attended, edits) => ({
    ...base, id, source: { kind: 'withlive_physical' }, wonQuantity: null, ownedQuantity: owned, attendedQuantity: attended,
    remainingQuantity: owned - attended, participationStatus: attended >= owned ? 'attended' : attended ? 'partial' : 'unattended',
    ...(edits ? { userEdits: edits } : {}),
  });
  return {
    events: [{ id: 'pool-event', name: 'E', date: '2025-06-01', dateConfidence: 'confirmed', format: 'physical' }],
    members: [{ id: 'm', name: 'M' }], applications: [], sourceLinks: [], deletedRecords: [], transfers: [],
    ticketLots: [
      { ...base, id: 'shop', source: { kind: 'official_shop_details' }, wonQuantity: 4, ownedQuantity: 4, attendedQuantity: null, remainingQuantity: null, participationStatus: 'unknown' },
      live('live-a', 3, 3, { attendedQuantity: { previous: null, value: 1, editedAt: '2026-01-01T00:00:00.000Z' } }),
      live('live-b', 1, 1),
    ],
    ...extra,
  };
}

test('B-001: one source lot\'s historical attendance edit does not replace the whole linked pool', async () => {
  const { calculateStatistics } = await import('../src/services/statistics.mjs');
  const row = snapshot => calculateStatistics(snapshot).rows.find(item => (item.sourceLotIds || []).includes('shop'));
  const result = row(pool());
  assert.equal(result.ownedQuantity, 4);
  assert.equal(result.attendedQuantity, 4, 'raw attendance of every live source lot is summed (3 + 1)');
  assert.equal(result.remainingQuantity, 0);
  assert.equal(result.participationStatus, 'attended');
  // Raw rows are never rewritten by the projection.
  const snapshot = pool();
  const before = JSON.stringify(snapshot.ticketLots);
  calculateStatistics(snapshot);
  assert.equal(JSON.stringify(snapshot.ticketLots), before);
  // Deleting one live source lot removes only its attendance and its holding.
  const deleted = pool();
  deleted.ticketLots[2] = { ...deleted.ticketLots[2], deletedAt: '2026-02-02T00:00:00.000Z' };
  deleted.deletedRecords = [{ id: 'd', originalId: 'live-b', status: 'active' }];
  const afterDelete = row(deleted);
  assert.equal(afterDelete.attendedQuantity, 3);
  assert.equal(afterDelete.ownedQuantity, 3);
  assert.equal(afterDelete.remainingQuantity, 0);
  // Restoring it (no deletedAt, restored tombstone) returns the original projection.
  const restored = pool();
  restored.deletedRecords = [{ id: 'd', originalId: 'live-b', status: 'restored', restoredAt: '2026-03-03T00:00:00.000Z' }];
  assert.equal(row(restored).attendedQuantity, 4);
  // A current edit on a live lot is its own current attendance (the field already carries it).
  const edited = pool();
  edited.ticketLots[1] = { ...edited.ticketLots[1], attendedQuantity: 2, remainingQuantity: 1, participationStatus: 'partial',
    userEdits: { attendedQuantity: { previous: 3, value: 2, editedAt: '2026-04-04T00:00:00.000Z' } } };
  assert.equal(row(edited).attendedQuantity, 3, '2 (edited live-a) + 1 (live-b)');
  // Unknown attendance on any live lot keeps the pool's attendance unknown instead of guessing.
  const unknown = pool();
  unknown.ticketLots[2] = { ...unknown.ticketLots[2], attendedQuantity: null, remainingQuantity: null, participationStatus: 'unknown' };
  assert.equal(row(unknown).attendedQuantity, null);
});

test('B-001: confirmed same-ticket links still honour the latest attendance edit (not summed)', async () => {
  const { calculateStatistics } = await import('../src/services/statistics.mjs');
  const snapshot = pool();
  snapshot.ticketLots = [
    { ...snapshot.ticketLots[0], wonQuantity: 3, ownedQuantity: 3 },
    { ...snapshot.ticketLots[1], ownedQuantity: 3, attendedQuantity: 1, remainingQuantity: 2, participationStatus: 'partial',
      userEdits: { attendedQuantity: { previous: null, value: 1, editedAt: '2026-01-01T00:00:00.000Z' } } },
  ];
  snapshot.sourceLinks = [{ id: 'l', leftId: 'shop', rightId: 'live-a', canonicalId: 'live-a', status: 'confirmed' }];
  const row = calculateStatistics(snapshot).rows.find(item => (item.sourceLotIds || []).includes('shop'));
  assert.equal(row.ownedQuantity, 3);
  assert.equal(row.attendedQuantity, 1);
});
