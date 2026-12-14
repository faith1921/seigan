import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { SALES_EVENTS, SALES_RESOURCE_NAMES, SALES_API_ORIGIN, SALES_API_ORIGIN_HEADER } from '../src/sales/config.mjs';
import { sanitizeResource } from '../src/sales/proxy.mjs';
import { scheduledSalesUpdate, snapshotIsStale, VERIFY_CRON } from '../src/sales/snapshot-schedule.mjs';
import { validateSalesPublication } from '../src/sales/published-proxy.mjs';

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_PUBLICATION_BYTES = 4 * 1024 * 1024;
const SNAPSHOT_FILE = 'snapshots/akb48-69th.json';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function boundedJson(response) {
  if (!response.ok || !/^application\/json\b/i.test(response.headers.get('content-type') || '')) throw Error('Bad upstream response');
  const chunks = [];
  let size = 0;
  if (!response.body?.getReader) throw Error('Streaming body required');
  const reader = response.body.getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) { await reader.cancel(); throw Error('Official response too large'); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return JSON.parse(new TextDecoder().decode(bytes));
}

export async function produceSaleSnapshot(slug, fetchImpl = globalThis.fetch, now = new Date()) {
  const event = SALES_EVENTS[slug];
  if (!event) throw Error('Unknown official event');
  const data = {};
  for (const [index, name] of SALES_RESOURCE_NAMES.entries()) {
    const resource = event.resources[name];
    const url = SALES_API_ORIGIN + event.apiPath + '/' + resource.path + resource.query;
    const signal = AbortSignal.timeout(8000);
    const response = await fetchImpl(url, {
      method: 'GET', redirect: 'manual', signal,
      headers: { Accept: 'application/json', Origin: SALES_API_ORIGIN_HEADER,
        'User-Agent': 'Starwish-scheduled-public-sales-publisher/1.0' },
    });
    data[name] = sanitizeResource(name, await boundedJson(response));
    if (index < SALES_RESOURCE_NAMES.length - 1) await pause(500);
  }
  return validateSalesPublication({ schemaVersion: 1, slug, fetchedAt: now.toISOString(), data }, slug, now.getTime());
}

// Never publish a partial or collapsed result: the core lists must be non-empty and may not shrink sharply.
export function assertPublishable(result, previous, maxBytes = MAX_PUBLICATION_BYTES) {
  for (const name of ['members', 'places', 'membersecs']) {
    if (!result.data[name].length) throw Error('Refusing to publish an empty ' + name + ' list');
  }
  if (Buffer.byteLength(JSON.stringify(result)) > maxBytes) throw Error('Snapshot too large');
  if (previous) {
    const before = Date.parse(previous.fetchedAt);
    if (Number.isFinite(before) && Date.parse(result.fetchedAt) < before) throw Error('Snapshot older than the published one');
    for (const name of ['members', 'places', 'membersecs']) {
      const old = previous.data?.[name]?.length || 0;
      if (old >= 10 && result.data[name].length < old * 0.5) throw Error('Refusing to publish a collapsed ' + name + ' list');
    }
  }
}

// Avoid a redundant deploy when the 12:45 verification (or a delayed earlier
// scheduled job) observes the same validated data after today's first snapshot.
// A missing first publication must still be recovered by the second check.
export function isRedundantScheduledSnapshot(result, previous, slot) {
  if (!previous || !slot || slot.scheduledFor === 'manual-bootstrap' || !slot.date) return false;
  const previousAt = Date.parse(previous.fetchedAt);
  const firstDue = Date.parse(slot.date + 'T13:30:00+09:00');
  const currentAt = Date.parse(result.fetchedAt);
  return Number.isFinite(previousAt) && Number.isFinite(firstDue)
    && previousAt >= firstDue && previousAt <= currentAt
    && JSON.stringify(previous.data) === JSON.stringify(result.data);
}

async function verifyFreshness(now) {
  const current = JSON.parse(await readFile(SNAPSHOT_FILE, 'utf8'));
  if (snapshotIsStale(Date.parse(current.fetchedAt), now.getTime())) {
    throw Error('Published snapshot is stale (fetchedAt ' + current.fetchedAt + '): a scheduled slot was missed');
  }
  console.log('Published snapshot is current (fetchedAt ' + current.fetchedAt + '). No upstream requests.');
}

async function main() {
  const now = new Date();
  // Explicit owner instruction: the Oct 15 fifth-round snapshot captured at
  // 12:28 Taiwan already contains the published sold-out results.
  // Block both scheduled and manual official requests for the remainder of Oct 15 Taiwan.
  const taiwanDate = new Date(now.getTime() + 8 * 60 * 60_000).toISOString().slice(0, 10);
  if (taiwanDate === '2026-10-15') {
    console.log('Official API fetching paused for 2026-10-15 Taiwan; serving the existing 12:28 snapshot.');
    return;
  }
  // Maintainers may run one manual four-request refresh with workflow_dispatch; visitors cannot.
  const manual = process.env.GITHUB_EVENT_NAME === 'workflow_dispatch';
  const trigger = process.env.GITHUB_SCHEDULE || '';
  if (trigger === VERIFY_CRON) return verifyFreshness(now);
  const slot = manual ? { scheduledFor: 'manual-bootstrap' } : scheduledSalesUpdate(now, trigger);
  if (!slot) {
    console.log('No published official update slot at this time. No upstream requests.');
    return;
  }
  if (!process.env.SNAPSHOT_OUTPUT) throw Error('SNAPSHOT_OUTPUT is required');
  const result = await produceSaleSnapshot('akb48-69th', globalThis.fetch, now);
  let previous = null;
  try { previous = JSON.parse(await readFile(SNAPSHOT_FILE, 'utf8')); } catch { /* first publication */ }
  assertPublishable(result, previous);
  if (isRedundantScheduledSnapshot(result, previous, slot)) {
    console.log('Scheduled sales verification unchanged; no snapshot commit or Pages redeploy.');
    return;
  }
  await writeFile(process.env.SNAPSHOT_OUTPUT, JSON.stringify(result));
  if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, 'published=true\n');
  console.log('Published one atomic four-resource snapshot for ' + slot.scheduledFor +
    ': ' + result.data.membersecs.length + ' public entries. Exactly four official GET requests.');
}

if (process.argv[1] && import.meta.url === new URL('file://' + process.argv[1]).href) {
  main().catch(error => {
    // Never log official response bodies or any user records.
    console.error('Scheduled publication failed:', error.message);
    process.exitCode = 1;
  });
}
