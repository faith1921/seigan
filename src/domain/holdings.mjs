/** Non-destructive compatibility projection for both new and existing local records. */
export function effectiveTicketLot(lot) {
  const next = { ...lot };
  if (lot.source?.kind?.startsWith('official_shop') && lot.ownedQuantity == null
      && !Object.hasOwn(lot.userEdits || {}, 'ownedQuantity') && lot.wonQuantity > 0
      && !lot.deletedAt && lot.paymentStatus !== 'cancelled') {
    next.ownedQuantity = lot.wonQuantity;
    next.holdingBasis = 'shop-win';
  }
  if (lot.source?.kind?.startsWith('official_shop') && !Object.hasOwn(lot.userEdits || {}, 'ownedQuantity')
      && next.ownedQuantity > 0 && next.ownedQuantity === lot.wonQuantity) next.holdingBasis = 'shop-win';
  // Unknown attendance is independent of the known holding count.
  if (next.remainingQuantity == null && next.ownedQuantity != null && next.attendedQuantity != null) {
    next.remainingQuantity = Math.max(0, next.ownedQuantity - next.attendedQuantity);
  }
  return next;
}

const compact = value => String(value || '').normalize('NFKC').replace(/\s/g, '');
const family = lot => lot.source?.kind?.startsWith('official_shop') ? 'shop'
  : lot.source?.kind?.startsWith('withlive_') ? 'live' : '';
export const originalHoldingQuantity = lot => lot.source?.kind?.startsWith('official_shop')
  ? lot.wonQuantity : lot.userEdits?.ownedQuantity?.previous ?? lot.ownedQuantity;

/** A dated member/part is one holding pool across shop awards and issued electronic tickets. */
export function automaticHoldingLinks(lots, events = new Map(), members = new Map()) {
  const slots = new Map();
  for (const lot of lots) {
    if (!family(lot)) continue;
    const event = events.get(lot.eventId) || {};
    const date = lot.eventDate || event.date;
    const name = compact(lot.memberName || members.get(lot.memberId)?.name || lot.memberId);
    const format = lot.format || event.format;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '') || !name || !lot.part || !['online', 'physical'].includes(format)) continue;
    const key = JSON.stringify([date, name, lot.part, format]);
    if (!slots.has(key)) slots.set(key, []);
    slots.get(key).push(lot);
  }
  const links = [];
  const benefitOf = lot => compact(lot.benefit).replace(/^追加抽選企画[:：]/u, '');
  // Different perks are different products; sales rounds of the SAME perk share one holding pool.
  // The extra-drawing prefix is not part of the actual benefit. A lot with no recorded perk joins
  // the pool only while the slot has at most one named perk; otherwise it is ambiguous and left alone.
  const pools = [];
  for (const slot of slots.values()) {
    const named = new Set(slot.map(benefitOf).filter(Boolean));
    if (named.size <= 1) { pools.push(slot); continue; }
    for (const benefit of named) pools.push(slot.filter(lot => benefitOf(lot) === benefit));
  }
  for (const slot of pools) {
    const shop = slot.filter(lot => family(lot) === 'shop');
    const live = slot.filter(lot => family(lot) === 'live');
    // Multiple Shop wins are additive even before any WithLIVE tickets are issued.
    // A Shop+WithLIVE pool still counts the same physical tickets only once.
    if (!shop.length || (!live.length && shop.length < 2)) continue;
    const distinct = values => new Set(values.filter(Boolean));
    const activities = distinct(slot.map(lot => lot.activityType || events.get(lot.eventId)?.activityType).filter(value => value !== 'unknown'));
    const venues = distinct(slot.map(lot => compact(lot.venue || events.get(lot.eventId)?.venue)));
    const editions = distinct(slot.map(lot => (lot.eventName || events.get(lot.eventId)?.name || '').match(/\d+(?:th|st|nd|rd|枚目)/i)?.[0]));
    const benefits = distinct(slot.map(lot => compact(lot.benefit).replace(/^追加抽選企画[:：]/u, '')));
    // Different products/venues/releases and incomplete identities stay separate.
    if (activities.size > 1 || venues.size > 1 || editions.size > 1 || benefits.size > 1) continue;
    const sum = rows => rows.every(row => Number.isSafeInteger(originalHoldingQuantity(row)) && originalHoldingQuantity(row) > 0)
      ? rows.reduce((total, row) => total + originalHoldingQuantity(row), 0) : null;
    const total = sum(shop);
    if (total === null || sum(live) === null) continue;
    // Shop-only pools (no WithLIVE issued yet) are anchored on their first Shop lot.
    const canonicalId = (live[0] || shop[0]).id;
    for (const lot of slot) if (lot.id !== canonicalId) links.push({
      leftId: lot.id, rightId: canonicalId, canonicalId, status: 'confirmed', automatic: true,
    });
  }
  return links;
}
