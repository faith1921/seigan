import { buildRaceTimeline, hasCloseFinish, muxMp4, valuesAt } from '../../services/year-review/race-series.mjs';
import { daysBetween } from '../../services/year-review/build.mjs';
import { WIDTH, HEIGHT, FONT, fmt } from './svg.mjs';
import { photoBox } from './photos.mjs';
import { tiedAtTop, verdict } from '../../services/year-review/showdown.mjs';
import { say } from '../../services/year-review/wording.mjs';
import { outroLine } from '../../services/year-review/picks.mjs';
import { isSharePolicy } from './share-policy.mjs';

/**
 * 推しレース: the cumulative-tickets bar chart race on a 1080×1920 canvas. The same canvas is shown on screen,
 * saved as PNG and recorded to video, so all three always match.
 */

const ROWS = 10;
const ROW_TOP = 430;
const ROW_HEIGHT = 135;
const BAR_FULL = 760;
const BAR_MIN = 110;    // room for the name; the same in both modes
const HOLD_MS = 1500;   // the finished frame stays still for a moment
const VIDEO_TYPES = ['video/mp4', 'video/webm;codecs=vp9', 'video/webm'];
export const VIDEO_FPS = 30;
const FRAME_MS = 1000 / VIDEO_FPS;
const VIDEO_BITRATE = 6_000_000;
// Baseline 4.2 first: the cheapest profile for a software encoder, and every phone plays it. Then Main / High 4.2, High 5.2.
const AVC_CODECS = ['avc1.42002a', 'avc1.4d002a', 'avc1.64002a', 'avc1.640034'];

/** Frames in the finished video: the whole race, then the held last frame (what the player shows), one step per 1/30 s. */
export const videoFrameCount = totalMs => Math.ceil((totalMs + HOLD_MS) / FRAME_MS) + 1;

const MEDIA_RECORDER = scope => {
  const Recorder = scope.MediaRecorder;
  if (!Recorder?.isTypeSupported || !scope.HTMLCanvasElement?.prototype?.captureStream) return '';
  return VIDEO_TYPES.find(type => Recorder.isTypeSupported(type)) || '';
};

/** True when this browser has the WebCodecs pieces needed to encode H.264 frame by frame. */
export const canEncodeFrames = (scope = globalThis) => typeof scope.VideoEncoder === 'function' && typeof scope.VideoFrame === 'function';

/**
 * Whether the video button is offered: either direct rendering (WebCodecs, MP4) or the MediaRecorder fallback works.
 * Returns the container type that would be produced, or '' (then the button is not offered).
 */
export function supportedVideoType(scope = globalThis) {
  return MEDIA_RECORDER(scope) || (canEncodeFrames(scope) ? 'video/mp4' : '');
}

const pause_ = ms => new Promise(resolve => setTimeout(resolve, ms));
/** Give the page a turn without a timer: timers in a background tab are slowed to a crawl, messages are not. */
const turn = () => new Promise(resolve => {
  const channel = new MessageChannel();
  channel.port1.onmessage = () => { channel.port1.close(); resolve(); };
  channel.port2.postMessage(0);
});

function addDays(date, days) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
}

export function createRace({ model, canvas, onState = () => {}, sharePolicy = null }) {
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const context = canvas.getContext('2d');
  const share = isSharePolicy(sharePolicy);
  const timeline = buildRaceTimeline(model.race, { topN: ROWS });
  const members = new Map(model.members.map(member => [member.id, member]));
  // A year with few members would leave the lower half empty: centre the rows in the space instead.
  const rowTop = ROW_TOP + Math.round((ROWS - Math.min(ROWS, model.members.length)) * ROW_HEIGHT * 0.4);
  const closeFinish = !share || (sharePolicy.showTicketCounts && hasCloseFinish(model.race));
  let clock = 0;
  let last = 0;
  let frame = 0;
  let playing = false;
  let rows = new Map();
  let crown = null;   // the crown glides to whoever is first now; it never jumps
  let finishedAt = 0;
  let waiters = [];
  let cancelled = false;

  function reset() {
    clock = 0; rows = new Map(); crown = null; finishedAt = 0;
  }

  function write(value, x, y, size, { weight = 800, fill = '#fff', align = 'left', max } = {}) {
    context.font = `${weight} ${size}px ${FONT}`;
    context.fillStyle = fill;
    context.textAlign = align;
    context.fillText(value, x, y, max);
  }

  function background() {
    const gradient = context.createLinearGradient(0, 0, WIDTH * 0.35, HEIGHT);
    gradient.addColorStop(0, '#2a1240');
    gradient.addColorStop(0.55, '#7a2461');
    gradient.addColorStop(1, '#e0548c');
    context.fillStyle = gradient;
    context.fillRect(-40, -40, WIDTH + 80, HEIGHT + 80);
    let seed = 41;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    context.fillStyle = '#ffd5e4';
    for (let i = 0; i < 90; i += 1) {
      const x = random() * WIDTH;
      const y = random() * HEIGHT;
      context.globalAlpha = 0.2 + random() * 0.45;
      context.beginPath();
      context.arc(x, y, 1.5 + random() * 3, 0, Math.PI * 2);
      context.fill();
    }
    context.globalAlpha = 1;
  }

  function roundRect(x, y, width, height, radius) {
    const r = Math.min(radius, width / 2, height / 2);
    context.beginPath();
    context.moveTo(x + r, y);
    context.arcTo(x + width, y, x + width, y + height, r);
    context.arcTo(x + width, y + height, x, y + height, r);
    context.arcTo(x, y + height, x, y, r);
    context.arcTo(x, y, x + width, y, r);
    context.closePath();
  }

  /** The circle at the start of a bar: photo ringed in the member's colour, or the initial. */
  function head(member, cx, cy, r) {
    context.beginPath();
    context.arc(cx, cy, r, 0, Math.PI * 2);
    context.fillStyle = member.photo ? '#fff' : member.color;
    context.fill();
    if (member.photo) {
      const box = photoBox(member.photo, cx, cy, r);
      context.save();
      context.clip();
      context.drawImage(member.photo.image, box.x, box.y, box.size, box.size);
      context.restore();
    }
    context.beginPath();
    context.arc(cx, cy, r, 0, Math.PI * 2);
    context.lineWidth = member.photo ? 8 : 4;
    context.strokeStyle = member.photo ? member.color : '#fff';
    context.stroke();
    if (!member.photo) write(member.initial, cx, cy + r * 0.3, Math.round(r * 0.87), { align: 'center' });
  }

  /** Paint one frame. `dt` eases rows toward their rank; Infinity snaps them (static frame). */
  function paint(state, now, dt) {
    const step = timeline.steps[state.index];
    const order = share
      ? [...(step?.order || [])]
      : Object.keys(state.values).filter(id => state.values[id] > 0)
        .sort((a, b) => state.values[b] - state.values[a] || (rows.get(a)?.rank ?? 99) - (rows.get(b)?.rank ?? 99) || a.localeCompare(b));
    const leaderValue = Math.max(1, state.values[order[0]] || 1);
    context.save();
    background();
    write(say(share ? 'share.raceTitle' : 'race.title'), WIDTH / 2, 140, 92, { weight: 900, align: 'center' });
    write(say(share ? 'share.raceSubtitle' : 'race.subtitle', { 年: model.year }), WIDTH / 2, 200, 44, { weight: 700, align: 'center', fill: '#ffe3ee' });

    if (step) {
      const previous = timeline.steps[state.index - 1]?.date || step.date;
      const date = share ? step.date : addDays(previous, Math.round(daysBetween(previous, step.date) * Math.min(1, state.progress)));
      write(date.replaceAll('-', '.'), WIDTH / 2, 285, 72, { align: 'center', fill: '#ffd5e4' });
      const gap = model.race.gaps.find(item => item.from === previous && item.to === step.date);
      if (gap && state.progress < 0.999) write(say('race.gap', { 天數: gap.days }), WIDTH / 2, 355, 40, { weight: 600, align: 'center' });
      else if (closeFinish && step.slowMotion && state.progress < 0.999) write(say('race.sprint'), WIDTH / 2, 355, 40, { weight: 600, align: 'center', fill: '#ffd166' });
    }

    const hiddenCounts = share && !sharePolicy.showTicketCounts;
    // Hidden counts: the leader is the largest value in this frame (the drawn order may lag behind it mid-step).
    order.forEach((id, rank) => {
      const target = rowTop + Math.min(rank, ROWS + 1) * ROW_HEIGHT;
      const row = rows.get(id) || { y: rowTop + (ROWS + 1) * ROW_HEIGHT };
      row.y = dt === Infinity ? target : row.y + (target - row.y) * Math.min(1, dt / 360);
      row.rank = rank;
      rows.set(id, row);
    });
    for (const id of order) {
      const row = rows.get(id);
      if (row.y > rowTop + (ROWS - 0.2) * ROW_HEIGHT) continue;
      const member = members.get(id);
      if (!member) continue;
      const value = state.values[id];
      const width = Math.max(BAR_MIN, (value / leaderValue) * BAR_FULL);
      context.save();
      context.fillStyle = member.color;
      roundRect(170, row.y, width, 104, 24);
      context.fill();
      context.restore();
      head(member, 100, row.y + 52, 60);
      context.save();
      context.shadowColor = '#000a';
      context.shadowBlur = 8;
      write(member.name, 192, row.y + 67, 42, { max: 560 });
      if (!share || sharePolicy.showTicketCounts) {
        // The count sits after the bar (and after a name that overflows a short bar), or inside a nearly full bar.
        context.font = `800 42px ${FONT}`;
        const nameEnd = 22 + Math.min(560, context.measureText(member.name).width);
        const inside = width > 640;
        write(fmt(Math.round(value)), inside ? 170 + width - 20 : 170 + Math.max(width, nameEnd) + 20, row.y + 69, 48, { weight: 900, align: inside ? 'right' : 'left' });
      }
      context.restore();
    }

    if (model.members.some(member => member.photo?.official)) write(say('common.credit'), WIDTH - 20, HEIGHT - 10, 28, { weight: 500, align: 'right', fill: '#ffe3ee' });

    // One crown, sitting above the head of whoever is first right now; it glides with the rows instead of jumping.
    const leader = rows.get(order[0]);
    if (leader) {
      const target = leader.y - 6;
      crown = crown === null || dt === Infinity ? target : crown + (target - crown) * Math.min(1, dt / 360);
      write('👑', 100, crown, 58, { align: 'center' });
    }
    context.restore();
  }

  /** The ending line, on the final frame and so in the saved image and the video. */
  function paintEnding() {
    // The closing line has four modes (auto / wry / custom / off); off draws nothing in the player, the PNG or the video.
    const line = outroLine(model, share
      ? (tiedAtTop(model) > 1 ? say('share.routeTie') : say('share.raceEnding', { 名字: model.members[0]?.name || '' }))
      : verdict(model));
    if (!line) return;
    context.fillStyle = '#ffd166';
    roundRect(40, 1762, 1000, 124, 62);
    context.fill();
    write(line, WIDTH / 2, 1840, 46, { weight: 900, align: 'center', fill: '#3b1636', max: 950 });
  }

  function drawFinal() {
    pause();
    reset();
    clock = timeline.totalMs;
    paint(valuesAt(timeline, clock), 0, Infinity);
    finishedAt = 0;
    paintEnding();
  }

  /** A still frame at `ms` into the race (tests scan these). */
  function drawAt(ms) {
    pause();
    reset();
    clock = Math.max(0, Math.min(timeline.totalMs, ms));
    paint(valuesAt(timeline, clock), 0, Infinity);
  }

  function tick(now) {
    if (!playing) return;
    const dt = Math.min(64, last ? now - last : 16);
    last = now;
    clock = Math.min(timeline.totalMs, clock + dt);
    const state = valuesAt(timeline, clock);
    paint(state, now, dt);
    if (clock >= timeline.totalMs) {
      if (!finishedAt) finishedAt = now;
      paintEnding();
      if (now - finishedAt > HOLD_MS) {
        playing = false;
        drawFinal();
        onState('ended');
        waiters.splice(0).forEach(resolve => resolve(true));
        return;
      }
    }
    frame = requestAnimationFrame(tick);
  }

  function play() {
    if (playing) return;
    if (clock >= timeline.totalMs) reset();
    playing = true;
    last = 0;
    onState('playing');
    frame = requestAnimationFrame(tick);
  }

  function pause() {
    if (playing) onState('paused');
    playing = false;
    cancelAnimationFrame(frame);
  }

  function restart() {
    pause();
    reset();
    play();
  }

  // ---- video: frames are drawn one by one on a fixed 30 fps clock, never against the wall clock -------------------------

  /** Frame k of the video (call with k = 0, 1, 2 … in order: the rows glide from one frame to the next as in the player). */
  function paintVideoFrame(k, count) {
    if (k === count - 1) { drawFinal(); return; }          // the last frame is the settled final one, ending line included
    const ms = k * FRAME_MS;
    if (k === 0) reset();
    clock = Math.min(timeline.totalMs, ms);
    paint(valuesAt(timeline, clock), ms, k === 0 ? Infinity : FRAME_MS);
    if (ms >= timeline.totalMs) paintEnding();
  }

  async function encoderConfig() {
    for (const codec of AVC_CODECS) {
      const config = { codec, width: WIDTH, height: HEIGHT, bitrate: VIDEO_BITRATE, framerate: VIDEO_FPS, avc: { format: 'avc' }, latencyMode: 'realtime' };
      try { if ((await VideoEncoder.isConfigSupported(config)).supported) return config; } catch { /* try the next profile */ }
    }
    return null;
  }

  /** Render every frame and encode it as H.264 into an MP4. Takes as long as the machine needs, not as long as the race. */
  async function renderMp4(config, onProgress) {
    const chunks = [];
    let description = null;
    let failure = null;
    let lastOutput = performance.now();
    const encoder = new VideoEncoder({
      output: (chunk, meta) => {
        lastOutput = performance.now();
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        chunks.push({ data, key: chunk.type === 'key', timestamp: chunk.timestamp });
        if (!description && meta?.decoderConfig?.description) description = new Uint8Array(meta.decoderConfig.description);
      },
      error: error => { failure = error; },
    });
    try {
      encoder.configure(config);
      const count = videoFrameCount(timeline.totalMs);
      for (let k = 0; k < count; k += 1) {
        if (cancelled) return null;
        if (failure) throw failure;
        paintVideoFrame(k, count);
        const frame = new VideoFrame(canvas, { timestamp: Math.round(k * FRAME_MS * 1000), duration: Math.round(FRAME_MS * 1000) });
        try { encoder.encode(frame, { keyFrame: k % VIDEO_FPS === 0 }); } finally { frame.close(); }
        while (encoder.encodeQueueSize > 6) {
          if (failure || encoder.state === 'closed') throw failure || new Error('the video encoder stopped');
          if (performance.now() - lastOutput > 20000) throw new Error('the video encoder stalled');
          if (cancelled) return null;
          await turn();
        }
        if (k % 4 === 3) { onProgress(Math.min(0.98, k / count)); await turn(); }
      }
      await encoder.flush();
      if (failure) throw failure;
      onProgress(1);
      const file = muxMp4({ chunks, description, width: WIDTH, height: HEIGHT, fps: VIDEO_FPS });
      return new Blob([file], { type: 'video/mp4' });
    } finally {
      try { encoder.close(); } catch { /* already closed */ }
    }
  }

  const canvasBlob = (type, quality) => new Promise((resolve, reject) => canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error('frame could not be stored'))), type, quality));

  /**
   * Fallback for browsers without H.264 WebCodecs: every frame is drawn first (kept as a compressed picture, so a long
   * race does not fill memory), then played back into the recorder as plain drawImage calls, one per 1/30 s. The
   * drawing cost is not paid while recording. The file is as long as the race.
   */
  async function recordPrerendered(type, onProgress) {
    const count = videoFrameCount(timeline.totalMs);
    const pictures = [];
    for (let k = 0; k < count; k += 1) {
      if (cancelled) return null;
      paintVideoFrame(k, count);
      pictures.push(await canvasBlob('image/jpeg', 0.92));
      if (k % 4 === 3) { onProgress(k / count / 2); await turn(); }
    }
    onProgress(0.5);
    const AHEAD = 12;
    const decoded = new Map();
    const want = k => { if (k < count && !decoded.has(k)) decoded.set(k, createImageBitmap(pictures[k])); };
    for (let k = 0; k < AHEAD; k += 1) want(k);
    let stream = canvas.captureStream(0);
    let track = stream.getVideoTracks()[0];
    if (typeof track?.requestFrame !== 'function') { stream.getTracks().forEach(item => item.stop()); stream = canvas.captureStream(VIDEO_FPS); track = null; }
    const recorder = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: VIDEO_BITRATE });
    const parts = [];
    recorder.ondataavailable = event => { if (event.data.size) parts.push(event.data); };
    const stopped = new Promise(resolve => { recorder.onstop = resolve; });
    recorder.start(500);
    const started = performance.now();
    try {
      for (let k = 0; k < count; k += 1) {
        if (cancelled) { recorder.stop(); await stopped; return null; }
        const wait = started + k * FRAME_MS - performance.now();
        if (wait > 1) await pause_(wait);
        const bitmap = await decoded.get(k);
        decoded.delete(k);
        want(k + AHEAD);
        context.drawImage(bitmap, 0, 0);
        bitmap.close();
        track?.requestFrame();
        if (k % 8 === 7) onProgress(0.5 + (k / count) / 2);
      }
      await pause_(FRAME_MS * 2);
    } finally {
      if (recorder.state !== 'inactive') recorder.stop();
      await stopped;
      stream.getTracks().forEach(item => item.stop());
      for (const pending of decoded.values()) pending.then(bitmap => bitmap.close(), () => {});
    }
    return new Blob(parts, { type: type.split(';')[0] });
  }

  /**
   * Make the video. WebCodecs available: every frame is rendered and encoded straight into an MP4 (no replay). Otherwise
   * the prerendered MediaRecorder fallback. `onMode('render' | 'record')` says which one is running, `onProgress(0..1)`
   * how far along it is. Resolves with the Blob, or null if the race was destroyed meanwhile.
   */
  async function record({ onProgress = () => {}, onMode = () => {} } = {}) {
    pause();
    cancelled = false;
    if (canEncodeFrames()) {
      const config = await encoderConfig();
      if (config) {
        onMode('render');
        try { return await renderMp4(config, onProgress); } catch (error) { if (cancelled) return null; if (!MEDIA_RECORDER(globalThis)) throw error; }
      }
    }
    const type = MEDIA_RECORDER(globalThis);
    if (!type) throw new Error(say('player.noRecording'));
    onMode('record');
    return recordPrerendered(type, onProgress);
  }

  function destroy() {
    cancelled = true;
    playing = false;
    cancelAnimationFrame(frame);
    waiters.splice(0).forEach(resolve => resolve(false));
  }

  return {
    play, pause, restart, drawFinal, drawAt, record, destroy, timeline, isPlaying: () => playing,
    // The video's own frames (k = 0, 1, 2 … in order); the video is made from exactly these.
    paintVideoFrame, videoFrameCount: () => videoFrameCount(timeline.totalMs),
  };
}
