import { SALES_EVENTS } from '../sales/config.mjs';
import { compactName } from '../domain/withlive-ledger.mjs';
import { memberIdFor } from '../domain/model.mjs';

/**
 * Transfer picker reads only the official daily roster from /api/members/roster.
 * Local records are used internally only to preserve matching ticket IDs.
 * Browser-memory data must never substitute for a failed roster request.
 */

export const normalizeMemberName = compactName;

function validRosterRow(row) {
  return row && typeof row === 'object' && typeof row.member_name === 'string'
    && row.member_name.trim().length > 0 && row.member_name.length <= 100
    && (Number.isSafeInteger(row.member_id) || typeof row.member_id === 'string');
}

/** Read the official roster from our own origin. Any failure yields an empty roster, never an exception. */
export async function loadOfficialRoster({ slug = 'akb48-69th', fetchImpl = globalThis.fetch, timeoutMs = 6000 } = {}) {
  if (!SALES_EVENTS[slug] || typeof fetchImpl !== 'function') return { members: [], available: false };
  let timer;
  try {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    const response = await fetchImpl('/api/members/roster', {
      method: 'GET', credentials: 'omit', referrerPolicy: 'no-referrer', headers: { Accept: 'application/json' },
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (!response?.ok || !/^application\/json\b/i.test(response.headers?.get?.('content-type') || '')) throw new Error('roster unavailable');
    const rows = await response.json();
    if (!Array.isArray(rows)) throw new Error('roster malformed');
    const members = rows.filter(validRosterRow).slice(0, 500).map(row => ({
      officialId: String(row.member_id), name: row.member_name.trim(), team: typeof row.team_name === 'string' ? row.team_name.trim() : '',
    }));
    const value = { members, available: members.length > 0, fetchedAt: response.headers?.get?.('x-ticketly-fetched-at') || '' };
    return value;
  } catch {
    return { members: [], available: false };
  } finally { if (timer) clearTimeout(timer); }
}

/**
 * Merge local members with the roster. Result entries:
 *   { key, id, name, team, source: 'local' | 'official' | 'both', existing, officialId }
 * `existing` says whether `id` is already stored locally. Local members are never dropped or renamed, two
 * local members with the same name stay separate (they may be different people), and an official name only
 * attaches to a local member when exactly one local member carries that exact normalised name.
 */
export function buildMemberDirectory(localMembers = [], roster = []) {
  const entries = [];
  const localByName = new Map();
  for (const member of localMembers) {
    if (!member || !member.id || !member.name) continue;
    const key = normalizeMemberName(member.name);
    entries.push({ key, id: String(member.id), name: String(member.name), team: String(member.group || ''), source: 'local', existing: true, officialId: '' });
    if (!localByName.has(key)) localByName.set(key, []);
    localByName.get(key).push(entries[entries.length - 1]);
  }
  for (const official of roster) {
    const key = normalizeMemberName(official.name);
    const matches = localByName.get(key) || [];
    if (matches.length === 1) {
      matches[0].source = 'both';
      matches[0].officialId = official.officialId;
      if (!matches[0].team) matches[0].team = official.team;
    } else if (matches.length === 0) {
      entries.push({ key, id: memberIdFor(official.name), name: official.name, team: official.team, source: 'official', existing: false, officialId: official.officialId });
    }
    // Several same-name local members: do not guess which one the roster refers to.
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name, 'ja'));
}

/** Only official roster names may be selected. A unique matching local record
 * is used internally solely to preserve its existing ticket ID. */
export function buildOfficialTransferDirectory(localMembers = [], roster = []) {
  const localByName = new Map();
  for (const member of localMembers) {
    if (!member?.id || !member?.name) continue;
    const key = normalizeMemberName(member.name);
    if (!localByName.has(key)) localByName.set(key, []);
    localByName.get(key).push(member);
  }
  return buildMemberDirectory([], roster).map(entry => {
    const matches = localByName.get(entry.key) || [];
    return matches.length === 1
      ? { ...entry, id: String(matches[0].id), existing: true } : entry;
  });
}

/** Search by normalised substring; whitespace and full/half width never matter. */
export function searchMembers(directory, query, { limit = 30, excludeIds = [] } = {}) {
  const needle = normalizeMemberName(query);
  const excluded = new Set(excludeIds.map(String));
  const rows = directory.filter(entry => !excluded.has(entry.id) && (!needle || entry.key.includes(needle)));
  rows.sort((a, b) => (a.key.startsWith(needle) ? 0 : 1) - (b.key.startsWith(needle) ? 0 : 1) || a.name.localeCompare(b.name, 'ja'));
  return rows.slice(0, limit);
}

export function resetRosterCache() {}
