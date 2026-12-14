// Manual cloud copy of the lottery drafts. Drafts are device-local (they are NOT part of the live sync); this module only
// runs when the user presses "存到雲端" / "從雲端載入". It reuses the existing document shape and firestore.rules
// (`users/{uid}/records/lotteryDrafts:<id>`), and the live mirror remembers but never applies or deletes these documents.
import { docIdFor, encodedKeyFor } from './mirror.mjs';
import { canonical } from './codec.mjs';

export const DRAFT_NS = 'lotteryDrafts';
const MAX_WRITES = 500;            // one Firestore batch: the whole replacement commits or none of it does
const TIMEOUT_MS = 30_000;
const MAX_DRAFTS = 3_000;

const fail = (code, message) => Object.assign(new Error(message), { code });

function withTimeout(promise) {
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(fail('timeout', '連線逾時，無法確認雲端是否已收到；請確認網路後，用「從雲端載入草稿」看看結果，再決定要不要重試')), TIMEOUT_MS); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** Same shape check the local store applies, so one broken cloud document can never block the others. */
export function usableDraft(payload) {
  return Boolean(payload) && typeof payload === 'object'
    && typeof payload.id === 'string' && payload.id.length > 0 && payload.id.length <= 500
    && typeof payload.eventSlug === 'string'
    && /^\d{4}-\d{2}-\d{2}$/.test(String(payload.date || ''))
    && typeof payload.memberName === 'string' && payload.memberName.trim().length > 0
    // real numbers only: a numeric string such as "2" would turn the next "+" into "21"
    && Number.isSafeInteger(payload.sectionNumber) && payload.sectionNumber >= 1 && payload.sectionNumber <= 100
    && Number.isSafeInteger(payload.quantity) && payload.quantity >= 1 && payload.quantity <= 100_000;
}

/**
 * @param fs        the Firestore functions used: collection, query, where, getDocs, writeBatch, doc, serverTimestamp
 * @param firestore the Firestore instance of the signed-in user
 * @param uid       the signed-in user's id (documents live under users/<uid>/records)
 */
export function createDraftBackup({ fs, firestore, uid }) {
  const col = fs.collection(firestore, 'users', uid, 'records');

  async function readRemote() {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) throw fail('offline', '目前離線，無法連到雲端');
    const snapshot = await withTimeout(fs.getDocs(fs.query(col, fs.where('ns', '==', DRAFT_NS))));
    // A cache answer would hide newer drafts of another device: never act on it.
    if (snapshot.metadata?.fromCache) throw fail('offline', '無法連到雲端，請稍後再試');
    return snapshot.docs;
  }

  function decode(doc) {
    const data = doc.data();
    let payload = null;
    if (data.del !== true) {
      try { payload = JSON.parse(data.j); } catch { payload = null; }
    }
    return { docId: doc.id, rev: Number.isSafeInteger(data.rev) ? data.rev : 0, del: data.del === true, j: data.j, payload };
  }

  return {
    /** Replace the cloud copy with exactly these drafts (removed drafts become tombstones, like every other deletion). */
    async upload(drafts) {
      if (!Array.isArray(drafts) || drafts.length > MAX_DRAFTS) throw fail('too-many', '草稿數量超過上限');
      const remote = new Map((await readRemote()).map(doc => [doc.id, decode(doc)]));
      const writes = [];
      const wanted = new Set();
      let unchanged = 0;
      for (const draft of drafts) {
        const docId = docIdFor(DRAFT_NS, draft.id);
        if (docId === null || !usableDraft(draft)) continue;
        wanted.add(docId);
        const known = remote.get(docId);
        const j = canonical(draft);
        if (known && !known.del && known.j === j) { unchanged += 1; continue; }
        writes.push({ docId, e: encodedKeyFor(draft.id), rev: (known?.rev || 0) + 1, j, del: false });
      }
      let removed = 0;
      for (const [docId, known] of remote) {
        if (wanted.has(docId) || known.del) continue;
        const id = known.payload?.id;
        if (typeof id !== 'string' || docIdFor(DRAFT_NS, id) !== docId) continue;   // not one of ours: never touch it
        writes.push({ docId, e: encodedKeyFor(id), rev: known.rev + 1, j: canonical({ id }), del: true });
        removed += 1;
      }
      // One batch keeps a replacement atomic: another device never downloads a mix of the old and the new backup.
      // A pure removal (clearing everything) has no "new" half, so it may run in several batches: a partial run only means
      // fewer drafts remain, and running it again finishes the job.
      const removalOnly = writes.every(w => w.del);
      if (writes.length > MAX_WRITES && !removalOnly) throw fail('too-many-changes', '一次要更新的草稿超過 ' + MAX_WRITES + ' 筆，請先清除不需要的草稿再存到雲端');
      for (let i = 0; i < writes.length; i += MAX_WRITES) {
        const batch = fs.writeBatch(firestore);
        for (const w of writes.slice(i, i + MAX_WRITES)) {
          batch.set(fs.doc(firestore, 'users', uid, 'records', w.docId),
            { ns: DRAFT_NS, e: w.e, rev: w.rev, ua: fs.serverTimestamp(), v: 1, j: w.j, del: w.del });
        }
        await withTimeout(batch.commit());
      }
      return { uploaded: writes.length - removed, removed, unchanged };
    },

    /** The drafts currently stored in the cloud (tombstones and unusable documents are skipped and counted). */
    async download() {
      const drafts = [];
      let skipped = 0;
      const docs = await readRemote();
      for (const doc of docs) {
        const known = decode(doc);
        if (known.del) continue;
        if (usableDraft(known.payload) && docIdFor(DRAFT_NS, known.payload.id) === known.docId) drafts.push(known.payload);
        else skipped += 1;
      }
      drafts.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      // `exists`: a backup was saved at some point (even an empty one: its documents are tombstones), as opposed to never saved.
      return { drafts, skipped, exists: docs.length > 0 };
    },
  };
}
