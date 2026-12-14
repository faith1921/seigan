import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { SALES_EVENTS, SALES_API_ORIGIN, SALES_API_ORIGIN_HEADER } from '../src/sales/config.mjs';
import { sanitizeResource } from '../src/sales/proxy.mjs';
import { validateRosterPublication } from '../src/sales/member-roster-publication.mjs';

const SNAPSHOT_FILE = 'snapshots/member-roster.json';
const MAX_BYTES = 256 * 1024;

function japanDate(value) {
  return new Date(value.getTime() + 9 * 60 * 60_000).toISOString().slice(0, 10);
}
export function needsDailyRosterFetch(previous, now = new Date()) {
  const ms = Date.parse(previous?.fetchedAt || '');
  return !Number.isFinite(ms) || japanDate(new Date(ms)) !== japanDate(now);
}
async function boundedJson(response) {
  if (!response?.ok || !/^application\/json\b/i.test(response.headers?.get?.('content-type') || ''))
    throw Error('Official roster response unavailable');
  if (!response.body?.getReader) throw Error('Streaming response required');
  const chunks = [];
  let size = 0;
  const reader = response.body.getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) { await reader.cancel(); throw Error('Roster response too large'); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return JSON.parse(new TextDecoder().decode(bytes));
}
export async function produceMemberRoster(fetchImpl = globalThis.fetch, now = new Date()) {
  const event = SALES_EVENTS['akb48-69th'];
  const resource = event.resources.members;
  const url = SALES_API_ORIGIN + event.apiPath + '/' + resource.path + resource.query;
  const response = await fetchImpl(url, {
    method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(8000),
    headers: { Accept: 'application/json', Origin: SALES_API_ORIGIN_HEADER,
      'User-Agent': 'Starwish-daily-member-roster-publisher/1.0' },
  });
  if (response?.status >= 300 && response.status < 400) throw Error('Redirect rejected');
  return validateRosterPublication({
    schemaVersion: 1, fetchedAt: now.toISOString(),
    members: sanitizeResource('members', await boundedJson(response)),
  }, now.getTime());
}
export function assertRosterPublishable(next, previous = null, now = Date.now()) {
  const valid = validateRosterPublication(next, now);
  if (Buffer.byteLength(JSON.stringify(valid)) > MAX_BYTES) throw Error('Roster too large');
  if (previous) {
    const old = validateRosterPublication(previous, now);
    if (Date.parse(valid.fetchedAt) <= Date.parse(old.fetchedAt))
      throw Error('Refusing to replace newer or same-age roster');
    if (old.members.length >= 20 && valid.members.length < Math.ceil(old.members.length * 0.75))
      throw Error('Refusing to publish a sharply diminished roster');
  }
  return valid;
}
async function main() {
  const now = new Date();
  const old = validateRosterPublication(JSON.parse(await readFile(SNAPSHOT_FILE, 'utf8')), now.getTime());
  if (!needsDailyRosterFetch(old, now)) {
    console.log('Roster already captured for this Japan-local day; zero upstream requests.');
    return;
  }
  if (!process.env.ROSTER_OUTPUT) throw Error('ROSTER_OUTPUT required');
  const next = assertRosterPublishable(await produceMemberRoster(globalThis.fetch, now), old, now.getTime());
  await writeFile(process.env.ROSTER_OUTPUT, JSON.stringify(next) + '\n');
  if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, 'published=true\n');
  console.log('Published ' + next.members.length + ' validated members. One official GET.');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(e => { console.error('Daily roster update failed:', e.message); process.exitCode = 1; });
}
