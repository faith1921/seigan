/**
 * Arrange independent source records by date and session. Official product rows
 * must never be mistaken for personally owned or pending tickets.
 */
function nameOf(row) {
  return row.memberName || row.member?.name || '成員待確認';
}
function dateOf(row) {
  return row.date || row.eventDate || row.event?.date || '';
}
function venueOf(row) {
  return row.venue || row.event?.venue || '';
}
function partOf(row) {
  return Number(row.sectionNumber || row.part);
}
function norm(text) {
  return String(text || '').normalize('NFKC').replace(/\s+/g, '').trim();
}
function isLiveRecord(row) {
  return row && !row.deletedAt && row.paymentStatus !== 'cancelled';
}
function sortByPerson(a, b) {
  return nameOf(a).localeCompare(nameOf(b), 'ja', { numeric: true });
}

export function groupLotteryDays(salesRows = [], heldRows = [], pendingRows = [], drafts = [], slug = '', memberIds = []) {
  const selected = new Set(memberIds.map(String));
  const scopedSales = salesRows.filter(r => selected.has(String(r.memberId)) && dateOf(r)
    && Number.isInteger(partOf(r)) && partOf(r) > 0);
  const availableDates = new Set(salesRows.map(dateOf).filter(Boolean));
  const dayMap = new Map();

  function partEntry(date, venue, part) {
    if (!availableDates.has(date) || !Number.isInteger(part) || part < 1) return null;
    let day = dayMap.get(date);
    if (!day) {
      day = { date, parts: new Map() };
      dayMap.set(date, day);
    }
    const key = JSON.stringify([venue, part]);
    if (!day.parts.has(key)) day.parts.set(key, {
      key, date, venue, part, sales: [], held: [], pending: [], drafts: [],
    });
    return day.parts.get(key);
  }
  // Keep a complete map of official places so held and pending items can be
  // matched to a venue without guessing from another similarly named place.
  const officialVenues = new Map();
  for (const r of salesRows) {
    const date = dateOf(r);
    const venue = venueOf(r);
    if (!officialVenues.has(date)) officialVenues.set(date, new Set());
    if (venue) officialVenues.get(date).add(venue);
  }
  function matchingVenue(row) {
    const date = dateOf(row);
    const venue = venueOf(row);
    const known = officialVenues.get(date) || new Set();
    if (venue && known.has(venue)) return venue;
    if (!venue && known.size === 1) return [...known][0];
    // Do not attach a different event in the same date to an unrelated venue.
    return null;
  }

  for (const row of scopedSales) {
    const p = partEntry(dateOf(row), venueOf(row), partOf(row));
    if (p) p.sales.push(row);
  }
  for (const row of heldRows) {
    if (!isLiveRecord(row) || row.recordType === 'application') continue;
    const qty = row.remainingQuantity ?? row.ownedQuantity;
    if (qty != null && (!Number.isSafeInteger(qty) || qty <= 0)) continue;
    const venue = matchingVenue(row);
    if (venue === null) continue;
    const p = partEntry(dateOf(row), venue, partOf(row));
    if (p) p.held.push(row);
  }
  for (const row of pendingRows) {
    if (!isLiveRecord(row) || row.wonQuantity !== null && row.wonQuantity !== undefined) continue;
    const venue = matchingVenue(row);
    if (venue === null) continue;
    const p = partEntry(dateOf(row), venue, partOf(row));
    if (p) p.pending.push(row);
  }
  for (const row of drafts) {
    if (row.eventSlug !== slug) continue;
    const p = partEntry(dateOf(row), venueOf(row), partOf(row));
    if (p) p.drafts.push(row);
  }

  return [...dayMap.values()].sort((a, b) => a.date.localeCompare(b.date)).map(day => {
    const parts = [...day.parts.values()]
      .filter(p => p.sales.length || p.held.length || p.pending.length || p.drafts.length)
      .sort((a, b) => a.part - b.part || a.venue.localeCompare(b.venue, 'ja'));
    for (const p of parts) {
      p.sales.sort(sortByPerson);
      p.held.sort(sortByPerson);
      p.pending.sort(sortByPerson);
      p.drafts.sort(sortByPerson);
    }
    return {
      date: day.date,
      // Venue labels come only from official sales rows, never user-held tickets or drafts.
      venues: [...(officialVenues.get(day.date) || [])].sort((a, b) => a.localeCompare(b, 'ja')),
      parts,
      saleAvailable: parts.reduce((count, p) => count + p.sales.filter(r => r.status === 'available' || r.status === 'remaining_few').length, 0),
      heldCount: parts.reduce((count, p) => count + summarizeHeldTickets(p.held).length, 0),
      draftCount: parts.reduce((count, p) => count + p.drafts.length, 0),
      draftQuantity: parts.reduce((sum, p) => sum + p.drafts.reduce((subtotal, row) => subtotal + (Number.isSafeInteger(row.quantity) ? row.quantity : 0), 0), 0),
    };
  }).filter(day => day.parts.length);
}

/**
 * Merge displayed holdings for the same member within one date/venue/part.
 * Privilege labels are details, not separate sessions. Original ticket lots
 * remain unchanged for editing, importing, and backups.
 */
export function summarizeHeldTickets(rows = []) {
  const byMember = new Map();
  for (const row of rows) {
    const name = nameOf(row);
    const key = norm(name);
    if (!byMember.has(key)) {
      byMember.set(key, { memberName: name, total: 0, known: true, benefits: new Map() });
    }
    const group = byMember.get(key);
    const amount = row.remainingQuantity ?? row.ownedQuantity;
    const valid = Number.isSafeInteger(amount) && amount > 0;
    if (valid) group.total += amount;
    else group.known = false;
    const label = String(row.benefit || row.privilege || '').trim();
    if (label) {
      if (!group.benefits.has(label)) group.benefits.set(label, { total: 0, known: true });
      const detail = group.benefits.get(label);
      if (valid) detail.total += amount;
      else detail.known = false;
    }
  }
  return [...byMember.values()].map(group => ({
    memberName: group.memberName,
    remainingQuantity: group.known && Number.isSafeInteger(group.total) ? group.total : null,
    benefitDetails: [...group.benefits].map(([label, detail]) =>
      label + ' ' + (detail.known && Number.isSafeInteger(detail.total) ? detail.total + ' 張' : '張數待確認')),
  }));
}

/** Display only official section times, without inferring missing time slots. */
export function formatPartTiming(salesRows = []) {
  function clock(value) {
    if (typeof value !== 'string' || !/^\d{2}:\d{2}(?::\d{2})?$/.test(value)) return '';
    const parts = value.split(':').map(Number);
    if (parts[0] > 23 || parts[1] > 59 || (parts.length === 3 && parts[2] > 59)) return '';
    return value.slice(0, 5);
  }
  const actual = salesRows.map(row => ({
    start: clock(row.startTime),
    end: clock(row.endTime),
    reception: clock(row.receptionTime),
  })).filter(slot => slot.start && slot.end);
  if (!actual.length) return '';
  const first = actual[0];
  // A part must not display a single time range if different products disagree.
  if (actual.some(slot => slot.start !== first.start || slot.end !== first.end || slot.reception !== first.reception)) return '';
  return first.start + '～' + first.end + (first.reception ? '（受付截止 ' + first.reception + '）' : '');
}

export function countHeldTickets(rows = []) {
  return rows.reduce((sum, row) => {
    const value = row.remainingQuantity ?? row.ownedQuantity;
    return sum + (Number.isSafeInteger(value) && value > 0 ? value : 0);
  }, 0);
}

export function memberIdentity(row) {
  return norm(nameOf(row));
}
