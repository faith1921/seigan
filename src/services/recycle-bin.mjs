import { transact } from '../storage/indexeddb.mjs';
import { validateRecycleBinConsistency } from './backup.mjs';
import { deletionIdFor } from './tickets.mjs';

const isDeleted = lot => lot?.deletedAt !== undefined && lot?.deletedAt !== null && lot?.deletedAt !== '';
const isActive = tombstone => (tombstone?.status === undefined ? 'active' : tombstone.status) === 'active';

/** Describe recycle-bin contradictions without changing anything. */
export function inspectRecycleBin(snapshot) {
  const lots = snapshot?.ticketLots || [];
  const tombstones = snapshot?.deletedRecords || [];
  const activeOriginals = new Set(tombstones.filter(isActive).map(row => row.originalId));
  const lotById = new Map(lots.map(lot => [lot.id, lot]));
  const missingTombstone = lots.filter(lot => isDeleted(lot) && !activeOriginals.has(lot.id));
  const strayActive = tombstones.filter(row => isActive(row) && lotById.has(row.originalId) && !isDeleted(lotById.get(row.originalId)));
  return { missingTombstone, strayActive, count: missingTombstone.length + strayActive.length };
}

/**
 * Explicit, additive repair. It never deletes a ticket or tombstone:
 * - a ticket marked deleted without a tombstone gets the tombstone the app would have written;
 * - an active tombstone pointing at a live ticket is marked restored (the ticket is already live).
 * Anything else (for example duplicate active tombstones) is refused and left untouched.
 */
export async function repairRecycleBin(db, snapshot, expectedRevision) {
  const { missingTombstone, strayActive } = inspectRecycleBin(snapshot);
  if (!missingTombstone.length && !strayActive.length) return { repaired: 0, revision: expectedRevision };
  const now = new Date().toISOString();
  const takenIds = new Set((snapshot.deletedRecords || []).map(row => row.id));
  const created = [];
  for (const lot of missingTombstone) {
    let id = await deletionIdFor(lot.id);
    while (takenIds.has(id)) id += '~repair';
    takenIds.add(id);
    created.push({ id, originalId: lot.id, deletedAt: lot.deletedAt, restoredAt: null, status: 'active',
      history: [{ deletedAt: lot.deletedAt }, { repairedAt: now }] });
  }
  const closed = strayActive.map(row => ({
    ...row, status: 'restored', restoredAt: now,
    history: [...(Array.isArray(row.history) ? row.history : []), { restoredAt: now, repairedAt: now }],
  }));
  const after = {
    ticketLots: snapshot.ticketLots,
    deletedRecords: [...(snapshot.deletedRecords || []).filter(row => !closed.some(item => item.id === row.id)), ...closed, ...created],
  };
  validateRecycleBinConsistency(after);
  const result = await transact(db, ['deletedRecords'], expectedRevision, tx => {
    const store = tx.objectStore('deletedRecords');
    for (const row of [...closed, ...created]) store.put(row);
  });
  return { repaired: created.length + closed.length, revision: result.revision };
}
