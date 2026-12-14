import { calculateStatistics } from './statistics.mjs';
import { selectScheduleLots } from './tickets.mjs';
import { getScheduleSessionTime } from '../ui/schedule.mjs';

// Same default day as selectScheduleLots (Asia/Taipei) so the .ics export and the schedule tab agree.
const taipeiToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' });

/** Match the visible upcoming schedule: Shop wins are usable even if participation was never marked. */
export function mapUnattendedScheduleRows(snapshot, { today = taipeiToday() } = {}) {
  const records = calculateStatistics(snapshot).rows;
  return selectScheduleLots(records, { today }).flatMap(row => {
    if (!Number.isSafeInteger(row.ownedQuantity) || row.ownedQuantity <= 0) return [];
    const remaining = Number.isSafeInteger(row.remainingQuantity)
      ? row.remainingQuantity
      : Number.isSafeInteger(row.attendedQuantity)
        ? Math.max(0, row.ownedQuantity - row.attendedQuantity)
        : row.ownedQuantity;
    if (remaining <= 0) return [];
    return [{
      id: '', date: row.eventDate || row.event?.date || '',
      venue: row.event?.venue || row.venue || '',
      eventName: row.eventName || row.event?.name || 'AKB48',
      activityType: row.activityType || row.event?.activityType || 'unknown',
      member: row.member?.name || row.memberName || '', part: row.part, partLabel: row.partLabel || '',
      sessionTime: getScheduleSessionTime(row),
      perk: row.benefit || '', kind: row.format === 'online' ? '線上' : '現地',
      applied: remaining, won: remaining, lost: 0, price: 0, amount: 0, order: '',
    }];
  });
}
