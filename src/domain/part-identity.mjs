/** Identity of one admission part inside a dated member slot: a positive part number, or the unnumbered
 * 振替部 label qualified by its session time so two rescheduled sessions of one day stay separate. */
export function partIdentity(row) {
  if (Number.isSafeInteger(row?.part) && row.part > 0) return String(row.part);
  return row?.partLabel === '振替部' ? `振替部@${row.sessionTime || ''}` : '';
}

/** Numbered parts first (ascending), then 振替部, then unrecorded. */
export function comparePartIdentity(a, b) {
  const rank = id => /^\d+$/.test(id) ? 0 : id.startsWith('振替部') ? 1 : 2;
  return (rank(a) - rank(b)) || (rank(a) === 0 ? Number(a) - Number(b) : a.localeCompare(b));
}

export function partIdentityName(id) {
  if (/^\d+$/.test(id)) return `第 ${id} 部`;
  if (!id.startsWith('振替部')) return '部別未記錄';
  const time = id.slice('振替部@'.length);
  return time ? `振替部 ${time}` : '振替部';
}

/** An unnumbered 振替部 row without a session time joins the only timed session of its member and day. */
export function resolveSessionTimes(rows, memberKeyOf = row => String(row.memberId || row.memberName || '')) {
  const dateOf = row => row.eventDate || row.event?.date || '';
  const times = new Map();
  for (const row of rows) {
    if (row.partLabel !== '振替部' || !row.sessionTime) continue;
    const key = `${dateOf(row)}|${memberKeyOf(row)}`;
    if (!times.has(key)) times.set(key, new Set());
    times.get(key).add(row.sessionTime);
  }
  return rows.map(row => {
    if (row.partLabel !== '振替部' || row.sessionTime) return row;
    const known = times.get(`${dateOf(row)}|${memberKeyOf(row)}`);
    return known?.size === 1 ? { ...row, sessionTime: [...known][0] } : row;
  });
}
