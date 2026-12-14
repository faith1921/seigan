import { daysBetween } from './build.mjs';

/** Whether the lead before the last two activity dates is close enough to label them as a sprint. */
export function hasCloseFinish(race) {
  const series = Object.values(race?.series || {});
  const activityDays = Array.isArray(race?.dates) ? race.dates.length : Math.min(...series.map(values => values.length));
  if (activityDays < 3 || !series.length) return false;
  const beforeSprint = activityDays - 3;
  const values = series.map(values => values[beforeSprint] || 0).sort((a, b) => b - a);
  return values.length > 1 && values[0] > 0 && (values[0] - values[1]) / values[0] <= 0.15;
}

/**
 * Bar chart race timeline for 推しレース. Pure: ReviewModel.race -> steps with durations and events.
 * Renderer (WP5) interpolates between consecutive steps with valuesAt().
 *
 * - Each date with tickets is one step. Its duration grows gently with the calendar gap before it, but long
 *   quiet spells are swept through fast (capped), so empty months never drag.
 * - The last `slowMotionMs` of the race is stretched for the finish.
 * - Events: 'enter-top3' (a member climbs into the top three), 'leader-change' (換人領先).
 */
export function buildRaceTimeline(race, options = {}) {
  const topN = options.topN ?? 10;
  const baseMs = options.stepMs ?? 420;
  const maxGapMs = options.maxGapMs ?? 900;
  const slowMotionSteps = options.slowMotionSteps ?? 2;
  const slowMotionFactor = options.slowMotionFactor ?? 2.5;
  const ids = Object.keys(race?.series || {});
  const dates = race?.dates || [];
  const steps = [];
  let previousRanks = new Map();
  let previousLeader = null;

  dates.forEach((date, index) => {
    const values = Object.fromEntries(ids.map(id => [id, race.series[id][index] || 0]));
    const order = ids.filter(id => values[id] > 0)
      .sort((a, b) => values[b] - values[a] || (previousRanks.get(a) ?? Infinity) - (previousRanks.get(b) ?? Infinity) || a.localeCompare(b));
    const ranks = new Map(order.map((id, rank) => [id, rank]));
    const events = [];
    const leader = order[0] || null;
    if (index > 0 && leader && previousLeader && leader !== previousLeader) events.push({ type: 'leader-change', from: previousLeader, to: leader });
    for (const id of order.slice(0, 3)) {
      const before = previousRanks.get(id);
      if (index > 0 && (before === undefined || before > 2)) events.push({ type: 'enter-top3', memberId: id, rank: ranks.get(id) + 1 });
    }
    const gapDays = index ? daysBetween(dates[index - 1], date) - 1 : 0;
    let durationMs = index ? Math.min(maxGapMs, baseMs + Math.log2(Math.max(1, gapDays)) * 80) : baseMs;
    if (index >= dates.length - slowMotionSteps) durationMs *= slowMotionFactor;
    steps.push({ date, values, order: order.slice(0, topN), events, gapDays, durationMs, slowMotion: index >= dates.length - slowMotionSteps });
    previousRanks = ranks;
    previousLeader = leader;
  });

  const totalMs = steps.reduce((sum, step) => sum + step.durationMs, 0);
  const champion = steps.at(-1)?.order[0] || null;
  return { steps, totalMs, champion, maxValue: Math.max(0, ...steps.flatMap(step => Object.values(step.values))) };
}

/** Interpolated values at time t (ms). Returns { index, progress, values, date }. */
export function valuesAt(timeline, t) {
  const { steps } = timeline;
  if (!steps.length) return { index: -1, progress: 1, values: {}, date: '' };
  let elapsed = 0;
  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index];
    if (t < elapsed + step.durationMs || index === steps.length - 1) {
      const progress = Math.min(1, Math.max(0, (t - elapsed) / step.durationMs));
      // The race opens on the first date's bars as they are (no growing out of nothing), so the first frame already is a chart.
      const from = index ? steps[index - 1].values : step.values;
      const eased = progress < 0.5 ? 2 * progress * progress : 1 - (-2 * progress + 2) ** 2 / 2;
      const values = Object.fromEntries(Object.keys(step.values).map(id => [id, from[id] + (step.values[id] - from[id]) * eased]));
      return { index, progress, values, date: step.date };
    }
    elapsed += step.durationMs;
  }
  return { index: steps.length - 1, progress: 1, values: steps.at(-1).values, date: steps.at(-1).date };
}

// ---- MP4 (H.264) muxer for the race video ------------------------------------------------------------------------
// The browser has no muxer, so this writes the few boxes a player needs: ftyp, moov (one video track) and mdat.
// Input comes straight from WebCodecs (`avc: { format: 'avc' }`: length-prefixed NAL units plus an avcC description).
// Samples have a fixed duration of one frame, so playback is exactly as even as the timestamps given to the encoder.

function box(type, ...parts) {
  const payload = parts.map(part => (part instanceof Uint8Array ? part : Uint8Array.from(part)));
  const size = 8 + payload.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  view.setUint32(0, size);
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
  let offset = 8;
  for (const part of payload) { out.set(part, offset); offset += part.length; }
  return out;
}
const u32 = (...values) => { const out = new Uint8Array(values.length * 4); const view = new DataView(out.buffer); values.forEach((value, i) => view.setUint32(i * 4, value >>> 0)); return out; };
const u16 = (...values) => { const out = new Uint8Array(values.length * 2); const view = new DataView(out.buffer); values.forEach((value, i) => view.setUint16(i * 2, value)); return out; };
const fullBox = (type, version, flags, ...parts) => box(type, u32(((version & 0xff) << 24) | (flags & 0xffffff)), ...parts);
const MATRIX = u32(0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000);

/**
 * `chunks`: [{ data: Uint8Array, key: boolean, timestamp: µs }] in decode order, `description`: the avcC record.
 * Returns the whole file as a Uint8Array. Throws if the chunks are not in presentation order (no B-frame support).
 */
export function muxMp4({ chunks, description, width, height, fps = 30 }) {
  if (!chunks?.length) throw new Error('no video frames');
  if (!description?.length) throw new Error('no avcC description');
  for (let i = 1; i < chunks.length; i += 1) if (!(chunks[i].timestamp > chunks[i - 1].timestamp)) throw new Error('frames are not in display order');
  const TIMESCALE = fps * 1000;
  const FRAME = 1000;
  const count = chunks.length;
  const durationMs = Math.round((count * FRAME * 1000) / TIMESCALE);
  const keys = chunks.map((chunk, i) => (chunk.key ? i + 1 : 0)).filter(Boolean);
  if (keys[0] !== 1) throw new Error('the first frame is not a key frame');

  const avc1 = box('avc1', new Uint8Array(6), u16(1), new Uint8Array(16), u16(width, height), u32(0x00480000, 0x00480000, 0), u16(1), new Uint8Array(32), u16(0x0018, 0xffff), box('avcC', description));
  const stsd = fullBox('stsd', 0, 0, u32(1), avc1);
  const stts = fullBox('stts', 0, 0, u32(1, count, FRAME));
  const stss = fullBox('stss', 0, 0, u32(keys.length, ...keys));
  const stsc = fullBox('stsc', 0, 0, u32(1, 1, count, 1));
  const stsz = fullBox('stsz', 0, 0, u32(0, count, ...chunks.map(chunk => chunk.data.length)));
  const stcoFor = offset => fullBox('stco', 0, 0, u32(1, offset));
  const moovFor = offset => box('moov',
    fullBox('mvhd', 0, 0, u32(0, 0, 1000, durationMs, 0x00010000), u16(0x0100, 0), new Uint8Array(8), MATRIX, new Uint8Array(24), u32(2)),
    box('trak',
      fullBox('tkhd', 0, 3, u32(0, 0, 1, 0, durationMs), new Uint8Array(8), u16(0, 0, 0, 0), MATRIX, u32(width << 16, height << 16)),
      box('mdia',
        fullBox('mdhd', 0, 0, u32(0, 0, TIMESCALE, count * FRAME), u16(0x55c4, 0)),
        fullBox('hdlr', 0, 0, u32(0), new TextEncoder().encode('vide'), new Uint8Array(12), new TextEncoder().encode('VideoHandler\0')),
        box('minf',
          fullBox('vmhd', 0, 1, u16(0, 0, 0, 0)),
          box('dinf', fullBox('dref', 0, 0, u32(1), fullBox('url ', 0, 1))),
          box('stbl', stsd, stts, stss, stsc, stsz, stcoFor(offset))))));
  const ftyp = box('ftyp', new TextEncoder().encode('isom'), u32(512), new TextEncoder().encode('isomiso2avc1mp41'));
  const mdatSize = 8 + chunks.reduce((sum, chunk) => sum + chunk.data.length, 0);
  const moovLength = moovFor(0).length;           // the box sizes do not depend on the offset value
  const dataStart = ftyp.length + moovLength + 8;
  const moov = moovFor(dataStart);
  const out = new Uint8Array(ftyp.length + moov.length + mdatSize);
  out.set(ftyp, 0);
  out.set(moov, ftyp.length);
  const view = new DataView(out.buffer);
  const mdatAt = ftyp.length + moov.length;
  view.setUint32(mdatAt, mdatSize);
  out.set(new TextEncoder().encode('mdat'), mdatAt + 4);
  let offset = mdatAt + 8;
  for (const chunk of chunks) { out.set(chunk.data, offset); offset += chunk.data.length; }
  return out;
}
