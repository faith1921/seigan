const STATUSES = Object.freeze(['available', 'remaining_few', 'sold_out', 'unknown']);
const EMPTY_COUNTS = () => ({ available: 0, remaining_few: 0, sold_out: 0, unknown: 0 });
const UNKNOWN_PRODUCT = '販售項目待確認';

function text(value, fallback = '') {
  return typeof value === 'string' && value ? value : fallback;
}

function sectionNumber(row) {
  if (Number.isSafeInteger(row.sectionNumber) && row.sectionNumber > 0) return row.sectionNumber;
  const match = String(row.sectionName || '').match(/\d+/);
  return match ? Number(match[0]) : Number.MAX_SAFE_INTEGER;
}

function compareText(left, right) {
  return left.localeCompare(right, 'ja', { numeric: true, sensitivity: 'base' });
}

function officialMemberOrder(a, b) {
  // Group-wide entries are not individual idols; place them after actual members.
  const collective = Number(Boolean(a.collective)) - Number(Boolean(b.collective));
  if (collective) return collective;
  const rankA = Number.isFinite(a.memberRank) ? a.memberRank : Infinity;
  const rankB = Number.isFinite(b.memberRank) ? b.memberRank : Infinity;
  if (rankA !== rankB) return rankA - rankB;
  const teamA = Number.isFinite(a.teamRank) ? a.teamRank : Infinity;
  const teamB = Number.isFinite(b.teamRank) ? b.teamRank : Infinity;
  return teamA - teamB || compareText(a.name, b.name) || compareText(String(a.id), String(b.id));
}

function statusOf(row) {
  return STATUSES.includes(row.status) ? row.status : 'unknown';
}

export function summarizeSalesRows(rows = []) {
  const summary = { total: rows.length, ...EMPTY_COUNTS() };
  for (const row of rows) summary[statusOf(row)] += 1;
  return summary;
}

export function getSalesFilterOptions(rows = []) {
  const dates = new Set();
  const venues = new Set();
  const sections = new Set();
  const members = new Map();
  for (const row of rows) {
    if (row.date) dates.add(String(row.date));
    if (row.venue) venues.add(String(row.venue));
    if (row.sectionName) sections.add(String(row.sectionName));
    const id = text(row.memberId, text(row.memberName, 'member-unknown'));
    if (!members.has(id)) members.set(id, {
      id, name: text(row.memberName, '成員待確認'),
      memberRank: row.memberRank, teamRank: row.teamRank, collective: Boolean(row.collective),
    });
  }
  return {
    dates: [...dates].sort(),
    venues: [...venues].sort(compareText),
    sections: [...sections].sort((left, right) => {
      const a = Number(left.match(/\d+/)?.[0] || Number.MAX_SAFE_INTEGER);
      const b = Number(right.match(/\d+/)?.[0] || Number.MAX_SAFE_INTEGER);
      return a - b || compareText(left, right);
    }),
    members: [...members.values()].sort(officialMemberOrder),
  };
}

function matches(row, filters) {
  if (filters.date && row.date !== filters.date) return false;
  if (filters.venue && row.venue !== filters.venue) return false;
  // Status chips are OR filters: available + remaining_few should show
  // either status while excluding sold_out and unknown.
  if (filters.status && filters.status !== 'all') {
    const selected = String(filters.status).split(',').filter(status => STATUSES.includes(status));
    if (!selected.includes(statusOf(row))) return false;
  }
  if (filters.section && row.sectionName !== filters.section) return false;
  if (filters.memberIds) {
    const selected = filters.memberIds instanceof Set ? filters.memberIds : new Set(filters.memberIds);
    const memberId = text(row.memberId, text(row.memberName, 'member-unknown'));
    if (!selected.has(memberId)) return false;
  }
  if (filters.member && !text(row.memberName).toLocaleLowerCase().includes(filters.member.toLocaleLowerCase())) return false;
  return true;
}

function compareItem(left, right, mode) {
  if (STATUSES.includes(mode) && mode !== 'unknown') {
    const priority = mode === 'available'
      ? ['available', 'remaining_few', 'sold_out', 'unknown']
      : mode === 'remaining_few'
        ? ['remaining_few', 'available', 'sold_out', 'unknown']
        : ['sold_out', 'remaining_few', 'available', 'unknown'];
    const statusOrder = priority.indexOf(statusOf(left.row)) - priority.indexOf(statusOf(right.row));
    if (statusOrder) return statusOrder;
  }
  const productOrder = compareText(left.product, right.product);
  return productOrder || left.index - right.index;
}

function memberComparator(mode) {
  if (STATUSES.includes(mode) && mode !== 'unknown') {
    return (left, right) => right.statusCounts[mode] - left.statusCounts[mode]
      || compareText(left.name, right.name)
      || compareText(left.id, right.id)
      || left.order - right.order;
  }
  return (left, right) => mode === 'member'
    ? Number(Boolean(left.collective)) - Number(Boolean(right.collective))
      || compareText(left.name, right.name) || compareText(String(left.id), String(right.id))
    : officialMemberOrder(left, right) || left.order - right.order;
}

function countItemsAndParts(members) {
  return [...members.values()].reduce((result, member) => {
    result.parts += member.parts.size;
    result.items += member.itemCount;
    return result;
  }, { parts: 0, items: 0 });
}

/** Group official availability as date → member → section while preserving each product status row. */
export function buildSalesGroups(rows = [], filters = {}, sortMode = 'date-asc') {
  const dateGroups = new Map();
  rows.forEach((row, index) => {
    if (!matches(row, filters)) return;
    const date = text(row.date);
    const venue = text(row.venue, '場地待確認');
    const placeId = text(row.placeId);
    const dateKey = JSON.stringify([date, venue, placeId]);
    let dateGroup = dateGroups.get(dateKey);
    if (!dateGroup) {
      dateGroup = {
        date, venue, placeId, totalParts: 0, totalItems: 0, memberCount: 0,
        statusCounts: EMPTY_COUNTS(), members: new Map(), order: index,
      };
      dateGroups.set(dateKey, dateGroup);
    }

    const memberId = text(row.memberId, text(row.memberName, 'member-unknown'));
    const memberName = text(row.memberName, '成員待確認');
    let member = dateGroup.members.get(memberId);
    if (!member) {
      member = {
        id: memberId, name: memberName, memberRank: row.memberRank, teamRank: row.teamRank,
        collective: Boolean(row.collective), totalParts: 0, itemCount: 0,
        statusCounts: EMPTY_COUNTS(), parts: new Map(), order: index,
      };
      dateGroup.members.set(memberId, member);
    }

    const name = text(row.sectionName, '部別待確認');
    const number = sectionNumber(row);
    const partKey = `${number}|${name}`;
    let part = member.parts.get(partKey);
    if (!part) {
      part = { name, sectionNumber: number, items: [], order: index };
      member.parts.set(partKey, part);
      member.totalParts += 1;
    }
    const product = text(row.privilege || row.productName, UNKNOWN_PRODUCT);
    part.items.push({ row, index, product });
    const status = statusOf(row);
    dateGroup.totalItems += 1;
    dateGroup.statusCounts[status] += 1;
    member.itemCount += 1;
    member.statusCounts[status] += 1;
  });

  const groups = [...dateGroups.values()];
  for (const group of groups) {
    group.memberCount = group.members.size;
    const counts = countItemsAndParts(group.members);
    group.totalParts = counts.parts;
    group.totalItems = counts.items;
    group.members = [...group.members.values()].sort(memberComparator(sortMode));
    for (const member of group.members) {
      member.parts = [...member.parts.values()].sort((left, right) => left.sectionNumber - right.sectionNumber
        || compareText(left.name, right.name) || left.order - right.order);
      for (const part of member.parts) {
        part.items = part.items.sort((left, right) => compareItem(left, right, sortMode)).map(item => ({
          ...item.row,
          productName: item.product,
        }));
        delete part.order;
      }
      delete member.order;
    }
    delete group.order;
  }

  groups.sort((left, right) => {
    const dateOrder = left.date.localeCompare(right.date);
    const directedDate = sortMode === 'date-desc' ? -dateOrder : dateOrder;
    return directedDate || compareText(left.venue, right.venue) || compareText(left.placeId, right.placeId);
  });
  return groups;
}

/** Invert the same product-preserving data into member → date/venue → part. */
export function buildSalesMemberGroups(rows = [], filters = {}, sortMode = 'date-asc') {
  const members = new Map();
  for (const date of buildSalesGroups(rows, filters, sortMode)) {
    for (const member of date.members) {
      if (!members.has(member.id)) members.set(member.id, {
        id: member.id, name: member.name, memberRank: member.memberRank, teamRank: member.teamRank,
        collective: member.collective, dates: [], totalParts: 0, totalItems: 0, statusCounts: EMPTY_COUNTS(),
      });
      const group = members.get(member.id);
      group.dates.push({ ...date, members: [member], member, totalParts: member.totalParts, totalItems: member.itemCount });
      group.totalParts += member.totalParts;
      group.totalItems += member.itemCount;
      for (const status of STATUSES) group.statusCounts[status] += member.statusCounts[status];
    }
  }
  return [...members.values()].sort(memberComparator(sortMode));
}

/** Classify one date/member/section once, not once per sellable product.
 * Products with conflicting statuses remain visibly mixed, never silently sold out.
 */
export function classifySalesPart(items = []) {
  const kinds = new Set(items.map(statusOf));
  if (!kinds.size || kinds.has('unknown')) return 'unknown';
  return kinds.size > 1 ? 'mixed' : [...kinds][0];
}

export function summarizeSelectedMemberParts(rows = [], filters = {}) {
  const members = buildSalesMemberGroups(rows, { ...filters, status: 'all' });
  return members.map(member => {
    const counts = { available: 0, remaining_few: 0, sold_out: 0, mixed: 0, unknown: 0 };
    for (const date of member.dates) {
      for (const part of date.member.parts) counts[classifySalesPart(part.items)] += 1;
    }
    return { id: member.id, name: member.name, total: Object.values(counts).reduce((a, b) => a + b, 0), counts };
  });
}

/**
 * Cheap collapsed-accordion summaries: a single pass without sorting thousands
 * of products. Build full member/part/product trees only for sections users open.
 */
export function buildSalesBrowseSummaries(rows = [], filters = {}, sortMode = 'date-asc', browseMode = 'date') {
  const groups = new Map();
  for (const row of rows) {
    if (!matches(row, filters)) continue;
    const memberId = text(row.memberId, text(row.memberName, 'member-unknown'));
    const date = text(row.date);
    const venue = text(row.venue, '場地待確認');
    const placeId = text(row.placeId);
    const dateKey = JSON.stringify([date, venue, placeId]);
    const key = browseMode === 'member' ? memberId : dateKey;
    let group = groups.get(key);
    if (!group) {
      group = browseMode === 'member'
        ? {
          id: memberId, name: text(row.memberName, '成員待確認'),
          memberRank: row.memberRank, teamRank: row.teamRank, collective: Boolean(row.collective),
          statusCounts: EMPTY_COUNTS(), rows: [], uniqueParts: new Set(),
          uniqueDates: new Set(), totalParts: 0, dateCount: 0,
        }
        : {
          date, venue, placeId, rows: [], uniqueParts: new Set(),
          uniqueMembers: new Set(), memberCount: 0, totalParts: 0,
        };
      groups.set(key, group);
    }
    group.rows.push(row);
    const partKey = `${memberId}|${sectionNumber(row)}|${text(row.sectionName)}`;
    if (browseMode === 'member') {
      group.uniqueParts.add(`${dateKey}|${partKey}`);
      group.uniqueDates.add(dateKey);
      group.statusCounts[statusOf(row)] += 1;
    } else {
      group.uniqueParts.add(partKey);
      group.uniqueMembers.add(memberId);
    }
  }
  const result = [...groups.values()];
  for (const group of result) {
    group.totalParts = group.uniqueParts.size;
    delete group.uniqueParts;
    if (browseMode === 'member') {
      group.dateCount = group.uniqueDates.size;
      delete group.uniqueDates;
    } else {
      group.memberCount = group.uniqueMembers.size;
      delete group.uniqueMembers;
    }
  }
  if (browseMode === 'member') return result.sort(memberComparator(sortMode));
  result.sort((left, right) => {
    const dateOrder = left.date.localeCompare(right.date);
    return (sortMode === 'date-desc' ? -dateOrder : dateOrder)
      || compareText(left.venue, right.venue) || compareText(left.placeId, right.placeId);
  });
  return result;
}
