// The visitor-facing roster comes only from a validated Pages asset, never AKB48 directly.
import { sanitizeResource } from './proxy.mjs';

const SNAPSHOT_PATH = '/snapshots/member-roster.json';
const MAX_BYTES = 256 * 1024;
const STALE_MS = 48 * 60 * 60 * 1000;

function json(body, status, headers = {}) {
  return new Response(JSON.stringify(body), {
    status, headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers,
    },
  });
}

export function validateRosterPublication(value, now = Date.now()) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || value.schemaVersion !== 1 || typeof value.fetchedAt !== 'string'
    || !Array.isArray(value.members)) throw Error('invalid-roster');
  const time = Date.parse(value.fetchedAt);
  if (!Number.isFinite(time) || time < Date.parse('2026-10-01T00:00:00Z')
    || time > now + 300000) throw Error('invalid-roster');
  const members = sanitizeResource('members', value.members);
  if (members.length < 10 || members.length > 500) throw Error('invalid-roster');
  const ids = new Set();
  for (const member of members) {
    const id = String(member.member_id);
    if (!id || ids.has(id) || !member.member_name?.trim()) throw Error('invalid-roster');
    ids.add(id);
  }
  return {schemaVersion: 1, fetchedAt: new Date(time).toISOString(), members};
}

export async function proxyMemberRosterRequest(context, deps = {}) {
  const request = context?.request;
  if (!request || request.method !== 'GET') return json({error: '僅支援唯讀查詢。'}, 405, {allow:'GET'});
  let url;
  try { url = new URL(request.url); } catch { return json({error:'查詢格式不正確。'},400); }
  if (url.pathname !== '/api/members/roster' || url.search)
    return json({error:'查詢路徑不受支援。'},400);
  const assets = deps.assets || context?.env?.ASSETS;
  if (!assets || typeof assets.fetch !== 'function')
    return json({error:'成員名單暫時無法取得。'},503);
  const now = typeof deps.now === 'function' ? deps.now() : Date.now();
  try {
    const response = await assets.fetch(new Request(url.origin + SNAPSHOT_PATH, {
      method: 'GET', headers:{Accept:'application/json'},
    }));
    if (!response?.ok || Number(response.headers.get('content-length') || 0) > MAX_BYTES)
      throw Error('snapshot-unavailable');
    const body = await response.text();
    if (new TextEncoder().encode(body).byteLength > MAX_BYTES) throw Error('snapshot-too-large');
    const snapshot = validateRosterPublication(JSON.parse(body), now);
    return json(snapshot.members,200,{
      'cache-control':'public, max-age=300',
      'x-ticketly-fetched-at': snapshot.fetchedAt,
      'x-ticketly-stale': String(now - Date.parse(snapshot.fetchedAt) > STALE_MS),
      'x-ticketly-snapshot-source':'daily-member-roster',
    });
  } catch {
    return json({error:'成員名單暫時無法取得。'},503);
  }
}
