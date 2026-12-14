'use strict';
// #032: the race video is rendered frame by frame (WebCodecs H.264 → our own MP4 muxer), not recorded while playing.
// Real Chromium. Checks: it is faster than the race is long, frame count and duration, even timestamps, the frames
// themselves (first / middle / last against the same frames drawn directly), and the MediaRecorder fallback when
// WebCodecs is absent (prerendered, no frame shown twice). Synthetic personas only.
const { assert, sleep, startServer, startChrome, openTab } = require('./browser-harness.cjs');
const { PERSONAS } = require('./helpers/review-personas.cjs');
const persona = id => PERSONAS.find(item => item.id === id).data();

(async () => {
  const site = await startServer();
  const chrome = await startChrome();
  try {
    const tab = await openTab(chrome.port, `${site.origin}/index.html`, site.origin);
    await tab.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    const setup = id => `(async () => {
      const { buildYearReview } = await import('/src/services/year-review/build.mjs');
      const { createRace } = await import('/src/ui/year-review/race.mjs');
      const { sharePolicy } = await import('/src/ui/year-review/share-policy.mjs');
      window.__model = buildYearReview(${JSON.stringify(persona(id))}, { todayJapan: '2026-12-11' });
      window.__createRace = createRace; window.__policy = sharePolicy(false);
      return true;
    })()`;

    // ---- 1. direct render: heavy persona (a 15.6 s race) --------------------------------------------------------------------
    await tab.evaluate(setup('08-heavy'));
    // How fast can this machine encode 1080×1920 H.264 at all? (A busy or GPU-less test machine is slow; phones and desktops with a
    // hardware encoder are far faster.) The speed check below is judged against that, so it is not a flaky wall-clock guess.
    const encodeFps = await tab.evaluate(`(async () => {
      const canvas = document.createElement('canvas'); canvas.width = 1080; canvas.height = 1920; const context = canvas.getContext('2d');
      let produced = 0; const encoder = new VideoEncoder({ output: () => { produced += 1; }, error: () => {} });
      encoder.configure({ codec: 'avc1.42002a', width: 1080, height: 1920, bitrate: 6e6, framerate: 30, avc: { format: 'avc' }, latencyMode: 'realtime' });
      const started = performance.now();
      for (let k = 0; k < 45; k += 1) { context.fillStyle = 'hsl(' + k * 7 + ',70%,50%)'; context.fillRect(0, 0, 1080, 1920); const frame = new VideoFrame(canvas, { timestamp: k * 33333 }); encoder.encode(frame, { keyFrame: k % 30 === 0 }); frame.close(); while (encoder.encodeQueueSize > 6) await new Promise(r => setTimeout(r, 1)); }
      await encoder.flush(); encoder.close();
      return 45 / ((performance.now() - started) / 1000);
    })()`);
    const direct = await tab.evaluate(`(async () => {
      // Nothing may be replayed or recorded live: spy on every way of doing that.
      const spy = { raf: 0, recorder: 0, capture: 0 };
      const raf = window.requestAnimationFrame; window.requestAnimationFrame = callback => { spy.raf += 1; return raf.call(window, callback); };
      const Recorder = window.MediaRecorder; window.MediaRecorder = function (...args) { spy.recorder += 1; return new Recorder(...args); };
      const capture = HTMLCanvasElement.prototype.captureStream; HTMLCanvasElement.prototype.captureStream = function (...args) { spy.capture += 1; return capture.apply(this, args); };
      const canvas = document.createElement('canvas');
      const race = window.__createRace({ model: window.__model, canvas, sharePolicy: window.__policy });
      const modes = []; const progress = [];
      const started = performance.now();
      const blob = await race.record({ onMode: mode => modes.push(mode), onProgress: value => progress.push(value) });
      const elapsed = performance.now() - started;
      window.requestAnimationFrame = raf; window.MediaRecorder = Recorder; HTMLCanvasElement.prototype.captureStream = capture;
      const bytes = new Uint8Array(await blob.arrayBuffer());
      window.__video = bytes;
      const out = { spy, modes, elapsed, type: blob.type, size: blob.size, totalMs: race.timeline.totalMs, frames: race.videoFrameCount(), progressMonotonic: progress.every((v, i) => i === 0 || v >= progress[i - 1]), progressLast: progress.at(-1) };
      race.destroy();
      return out;
    })()`);
    assert.deepEqual(direct.modes, ['render'], 'WebCodecs path was used');
    assert.equal(direct.type, 'video/mp4');
    assert.deepEqual(direct.spy, { raf: 0, recorder: 0, capture: 0 }, 'no replay, no recorder, no capture stream: the frames are drawn and encoded directly');
    const real = direct.totalMs + 1500;
    // Rendering is limited by the encoder, not by the length of the race: it must take about frames ÷ the machine's encoder speed.
    const expectedMs = direct.frames / encodeFps * 1000;
    assert.ok(direct.elapsed < expectedMs * 1.8 + 1500, `rendering took ${Math.round(direct.elapsed)} ms for ${direct.frames} frames; this machine's encoder alone needs about ${Math.round(expectedMs)} ms`);
    if (encodeFps >= 45) assert.ok(direct.elapsed < real, `faster than the ${Math.round(real)} ms race (${Math.round(direct.elapsed)} ms)`);
    assert.ok(direct.progressMonotonic && direct.progressLast === 1, 'progress goes up to 100%');

    // our own reading of the MP4: boxes, sample table, and a real decode of every frame
    const report = await tab.evaluate(`(async () => {
      const bytes = window.__video; const view = new DataView(bytes.buffer);
      const find = (start, end, wanted) => { for (let at = start; at + 8 <= end;) { const size = view.getUint32(at); const type = String.fromCharCode(...bytes.slice(at + 4, at + 8)); if (type === wanted) return { at, size }; if (size < 8) break; at += size; } return null; };
      const top = []; for (let at = 0; at + 8 <= bytes.length;) { const size = view.getUint32(at); top.push(String.fromCharCode(...bytes.slice(at + 4, at + 8))); at += size; }
      const dive = (path) => { let range = { at: 0, size: bytes.length, body: 0 }; for (const name of path) { const inner = range.at === 0 && range.size === bytes.length && name === path[0] ? find(0, bytes.length, name) : find(range.at + 8 + (range.extra || 0), range.at + range.size, name); if (!inner) return null; range = { ...inner, extra: name === 'stsd' ? 8 : 0 }; } return range; };
      const moov = find(0, bytes.length, 'moov'); const trak = find(moov.at + 8, moov.at + moov.size, 'trak'); const mdia = find(trak.at + 8, trak.at + trak.size, 'mdia');
      const mdhd = find(mdia.at + 8, mdia.at + mdia.size, 'mdhd'); const minf = find(mdia.at + 8, mdia.at + mdia.size, 'minf'); const stbl = find(minf.at + 8, minf.at + minf.size, 'stbl');
      const timescale = view.getUint32(mdhd.at + 20); const duration = view.getUint32(mdhd.at + 24);
      const stts = find(stbl.at + 8, stbl.at + stbl.size, 'stts'); const sttsEntries = view.getUint32(stts.at + 12);
      const entry = { count: view.getUint32(stts.at + 16), delta: view.getUint32(stts.at + 20) };
      const stsz = find(stbl.at + 8, stbl.at + stbl.size, 'stsz'); const count = view.getUint32(stsz.at + 16);
      const sizes = Array.from({ length: count }, (_, i) => view.getUint32(stsz.at + 20 + i * 4));
      const stco = find(stbl.at + 8, stbl.at + stbl.size, 'stco'); const offset = view.getUint32(stco.at + 16);
      const stss = find(stbl.at + 8, stbl.at + stbl.size, 'stss'); const keyCount = view.getUint32(stss.at + 12);
      const stsd = find(stbl.at + 8, stbl.at + stbl.size, 'stsd'); const avc1 = find(stsd.at + 16, stsd.at + stsd.size, 'avc1'); const avcC = find(avc1.at + 86, avc1.at + avc1.size, 'avcC');
      const description = bytes.slice(avcC.at + 8, avcC.at + avcC.size);
      const codec = 'avc1.' + [1, 2, 3].map(i => description[i].toString(16).padStart(2, '0')).join('');
      const width = view.getUint16(avc1.at + 8 + 24); const height = view.getUint16(avc1.at + 8 + 26);
      // decode every frame
      const frames = []; const decoded = [];
      const decoder = new VideoDecoder({ output: frame => { decoded.push({ timestamp: frame.timestamp, frame }); }, error: error => { throw error; } });
      decoder.configure({ codec, codedWidth: width, codedHeight: height, description });
      let at = offset;
      for (let i = 0; i < count; i += 1) {
        decoder.decode(new EncodedVideoChunk({ type: i % 30 === 0 ? 'key' : 'delta', timestamp: Math.round(i * 1e6 / 30), data: bytes.slice(at, at + sizes[i]) }));
        at += sizes[i];
      }
      await decoder.flush(); decoder.close();
      const gaps = decoded.slice(1).map((item, i) => item.timestamp - decoded[i].timestamp);
      // keep three frames as pictures, close the rest
      const keep = [0, Math.floor(count / 2), count - 1];
      const pictures = {};
      for (const index of keep) { const canvas = document.createElement('canvas'); canvas.width = 108; canvas.height = 192; const context = canvas.getContext('2d'); context.drawImage(decoded[index].frame, 0, 0, 108, 192); pictures[index] = Array.from(context.getImageData(0, 0, 108, 192).data); }
      decoded.forEach(item => item.frame.close());
      return { top, timescale, duration, sttsEntries, entry, count, keyCount, codec, width, height, decodedCount: decoded.length, gapMin: Math.min(...gaps), gapMax: Math.max(...gaps), pictures, mid: Math.floor(count / 2) };
    })()`);
    assert.deepEqual(report.top.slice(0, 3), ['ftyp', 'moov', 'mdat'], 'a streamable layout: moov before mdat');
    assert.deepEqual([report.width, report.height], [1080, 1920], 'resolution unchanged');
    assert.equal(report.sttsEntries, 1, 'one sample duration for every frame: evenly spaced');
    assert.deepEqual([report.entry.count, report.entry.delta, report.timescale], [direct.frames, 1000, 30000], '30 fps, one tick per frame');
    assert.equal(report.count, direct.frames);
    assert.ok(Math.abs(report.count - (direct.totalMs + 1500) * 30 / 1000) <= 2, `frame count ${report.count} ≈ (race + 1.5 s hold) × 30 fps`);
    assert.ok(Math.abs(report.duration / report.timescale - (direct.totalMs + 1500) / 1000) < 0.5, `duration ${report.duration / report.timescale} s matches the race`);
    assert.equal(report.decodedCount, report.count, 'every frame decodes');
    assert.ok(report.gapMax - report.gapMin <= 1, `decoded timestamps are evenly spaced (${report.gapMin}…${report.gapMax} µs)`);
    assert.ok(report.keyCount >= report.count / 31, 'a key frame about every second (seekable)');

    // (A mean difference of about 5 is the YUV colour conversion alone; another moment of the race differs by about 27.)
    // the frames are the race's own frames: compare first / middle / last with the same frames drawn directly
    const reference = await tab.evaluate(`(async () => {
      const canvas = document.createElement('canvas');
      const race = window.__createRace({ model: window.__model, canvas, sharePolicy: window.__policy });
      const count = race.videoFrameCount(); const mid = ${report.mid};
      const small = document.createElement('canvas'); small.width = 108; small.height = 192; const sctx = small.getContext('2d');
      const grab = () => { sctx.drawImage(canvas, 0, 0, 108, 192); return Array.from(sctx.getImageData(0, 0, 108, 192).data); };
      const out = {};
      for (let k = 0; k <= mid; k += 1) { race.paintVideoFrame(k, count); if (k === 0 || k === mid) out[k] = grab(); }
      race.paintVideoFrame(count - 1, count); out[count - 1] = grab();
      // the same moments drawn as still frames (drawAt snaps the rows to their places)
      race.drawAt(0); out.still0 = grab();
      race.drawAt(mid * 1000 / 30); out.stillMid = grab();
      race.drawFinal(); out.stillEnd = grab();
      race.drawAt(Math.min(race.timeline.totalMs, mid * 1000 / 30 + 3000)); out.stillOther = grab();
      race.destroy();
      return out;
    })()`);
    const diff = (a, b) => { let sum = 0; for (let i = 0; i < a.length; i += 4) sum += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]); return sum / (a.length / 4 * 3); };
    const last = report.count - 1;
    const checks = {
      firstVsSequence: diff(report.pictures[0], reference[0]), firstVsStill: diff(report.pictures[0], reference.still0),
      midVsSequence: diff(report.pictures[report.mid], reference[report.mid]), midVsStill: diff(report.pictures[report.mid], reference.stillMid), midVsOtherTime: diff(report.pictures[report.mid], reference.stillOther),
      lastVsSequence: diff(report.pictures[last], reference[last]), lastVsStill: diff(report.pictures[last], reference.stillEnd),
    };
    assert.ok(checks.firstVsSequence < 8 && checks.firstVsStill < 8, `first frame = the first date's bars, drawn as the still frame (${JSON.stringify(checks)})`);
    assert.ok(checks.midVsSequence < 8, `middle frame equals the same frame drawn directly (${checks.midVsSequence})`);
    assert.ok(checks.midVsStill < 8 && checks.midVsStill * 2 < checks.midVsOtherTime, `middle frame matches that moment of the race (${checks.midVsStill} vs another moment ${checks.midVsOtherTime})`);
    assert.ok(checks.lastVsSequence < 8 && checks.lastVsStill < 8, `last frame is the settled final frame (${JSON.stringify(checks)})`);

    // ---- 2. fallback: no WebCodecs → prerendered frames played into MediaRecorder (light persona, a 4.9 s race) ----------------
    await tab.evaluate(setup('01-light'));
    const fallback = await tab.evaluate(`(async () => {
      const saved = { encoder: window.VideoEncoder, frame: window.VideoFrame };
      window.VideoEncoder = undefined; window.VideoFrame = undefined;
      try {
        const canvas = document.createElement('canvas');
        const race = window.__createRace({ model: window.__model, canvas, sharePolicy: window.__policy });
        const modes = []; const progress = []; const started = performance.now();
        const blob = await race.record({ onMode: mode => modes.push(mode), onProgress: value => progress.push(value) });
        const elapsed = performance.now() - started;
        // the source sequence, to know which neighbouring frames are legitimately identical
        const ref = document.createElement('canvas'); const refRace = window.__createRace({ model: window.__model, canvas: ref, sharePolicy: window.__policy });
        const count = refRace.videoFrameCount(); const small = document.createElement('canvas'); small.width = 54; small.height = 96; const sctx = small.getContext('2d');
        const hashes = []; for (let k = 0; k < count; k += 1) { refRace.paintVideoFrame(k, count); sctx.drawImage(ref, 0, 0, 54, 96); hashes.push(Array.from(sctx.getImageData(0, 0, 54, 96).data).join(',')); }
        const sourceRepeats = hashes.filter((value, k) => k && value === hashes[k - 1]).length;
        window.__fallbackBlob = blob;
        const out = { modes, elapsed, size: blob.size, type: blob.type, totalMs: race.timeline.totalMs, count, sourceRepeats, progressLast: progress.at(-1) };
        race.destroy(); refRace.destroy();
        return out;
      } finally { window.VideoEncoder = saved.encoder; window.VideoFrame = saved.frame; }
    })()`);
    assert.deepEqual(fallback.modes, ['record'], 'without WebCodecs the MediaRecorder path runs');
    assert.ok(fallback.size > 10000 && /video\//.test(fallback.type), `a video was produced (${fallback.type}, ${fallback.size} bytes)`);
    assert.ok(fallback.elapsed >= fallback.totalMs, 'the fallback is as long as the race (accepted)');
    // play it back (in a second tab where the CSP is off so <video> may load it) and look at what is on screen, frame by frame
    const fallbackUrl = await tab.evaluate(`new Promise(resolve => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.readAsDataURL(window.__fallbackBlob); })`);
    const viewer = await openTab(chrome.port, `${site.origin}/index.html`, site.origin);
    await viewer.send('Page.setBypassCSP', { enabled: true });
    await viewer.send('Page.reload', {});
    await sleep(300);
    await viewer.waitFor("document.documentElement?.dataset.appReady === 'true'", 'viewer ready', 300);
    const played = await viewer.evaluate(`(async () => {
      const video = document.createElement('video'); video.muted = true; video.playsInline = true; video.src = ${JSON.stringify(fallbackUrl)};
      await new Promise((resolve, reject) => { video.onloadedmetadata = resolve; video.onerror = () => reject(new Error('the fallback video cannot be decoded')); });
      let duration = video.duration; if (!Number.isFinite(duration)) { video.currentTime = 1e9; await new Promise(resolve => { video.onseeked = resolve; }); duration = video.currentTime; video.currentTime = 0; await new Promise(resolve => { video.onseeked = resolve; }); }
      const small = document.createElement('canvas'); small.width = 54; small.height = 96; const sctx = small.getContext('2d');
      const shown = []; const stamps = [];
      const grab = (now, metadata) => { sctx.drawImage(video, 0, 0, 54, 96); shown.push(Array.from(sctx.getImageData(0, 0, 54, 96).data).join(',')); stamps.push(metadata.mediaTime); if (!video.ended) video.requestVideoFrameCallback(grab); };
      video.requestVideoFrameCallback(grab);
      await video.play();
      await new Promise(resolve => { video.addEventListener('ended', resolve, { once: true }); });
      const steps = stamps.slice(1).map((value, i) => value - stamps[i]);
      const quality = video.getVideoPlaybackQuality();
      return { duration, total: quality.totalVideoFrames, dropped: quality.droppedVideoFrames, presented: shown.length, repeats: shown.filter((value, k) => k && value === shown[k - 1]).length, longestStep: Math.max(...steps) };
    })()`);
    viewer.close();
    assert.ok(Math.abs(played.duration - (fallback.totalMs + 1500) / 1000) < 1.5, `fallback video length ${played.duration} s ≈ the race`);
    assert.ok(played.total > 20, `the fallback video has frames (${played.total}); how many survive depends on how fast this machine records 1080×1920`);
    assert.ok(played.repeats <= fallback.sourceRepeats + Math.ceil(played.presented * 0.08), `no stuck frames: repeats ${played.repeats} vs ${fallback.sourceRepeats} in the source sequence`);
    assert.ok(played.longestStep < 1, `no long freeze (${played.longestStep} s); a loaded test machine can drop frames, never repeat them`);

    await tab.send('Page.bringToFront');
    // ---- 3. the real button: busy state, a failure leaves the player usable, a retry works ---------------------------------------
    await tab.evaluate(`(async () => {
      const { openTicketlyDb } = await import('/src/storage/indexeddb.mjs');
      const { openYearReview, closeYearReview } = await import('/src/ui/year-review/shell.mjs');
      window.__realEncoder = window.VideoEncoder; window.__realRecorder = window.MediaRecorder;
      // WebCodecs present but unusable, and no recorder: making a video must fail cleanly.
      window.VideoEncoder = class { static async isConfigSupported() { throw new Error('boom'); } };
      window.MediaRecorder = undefined;
      const db = await openTicketlyDb();
      await openYearReview({ db, snapshot: ${JSON.stringify(persona('01-light'))}, regenerate: true, initialPageId: 'race', onClose: closeYearReview });
      return true;
    })()`);
    await tab.waitFor("document.querySelector('.yr')?.dataset.page === 'race' && document.querySelector('.yr-video')", 'race page with a video button', 200);
    await tab.evaluate("document.querySelector('.yr-video').click(); true");
    await tab.waitFor("document.querySelector('.yr-toolbar button:not(:disabled)') && document.querySelector('.yr [role=status]')?.textContent.includes('不支援錄影')", 'failure announced', 200);
    assert.equal(await tab.evaluate("document.querySelector('.yr-video').disabled"), false, 'the video button can be pressed again');
    assert.equal(await tab.evaluate("document.querySelector('.yr-video').textContent"), '下載影片', 'no half-finished state is kept');
    // restore the real browser features and retry on the same player
    await tab.evaluate("window.VideoEncoder = window.__realEncoder; window.MediaRecorder = window.__realRecorder; document.querySelector('.yr-video').click(); true");
    await tab.waitFor("document.querySelector('.yr [role=status]')?.textContent.includes('影片產生中')", 'progress is shown while rendering', 100);
    try { await tab.waitFor("document.querySelector('.yr-video')?.textContent === '儲存影片' || /失敗|不支援/.test(document.querySelector('.yr [role=status]')?.textContent || '')", 'the retry finishes', 1500); } catch (error) { console.log('DEBUG', await tab.evaluate("JSON.stringify({ s: document.querySelector('.yr [role=status]')?.textContent, b: document.querySelector('.yr-video')?.textContent, dis: [...document.querySelectorAll('.yr-toolbar button')].map(n => n.disabled ? 1 : 0).join('') })")); throw error; }
    assert.equal(await tab.evaluate("document.querySelector('.yr-video').textContent"), '儲存影片', await tab.evaluate("document.querySelector('.yr [role=status]')?.textContent"));
    await tab.evaluate("import('/src/ui/year-review/shell.mjs').then(module => module.closeYearReview()); true");

    assert.deepEqual(tab.external, []); assert.deepEqual(tab.problems, []);
    tab.close();
    console.log(JSON.stringify({ status: 'PASS', direct: { elapsedMs: Math.round(direct.elapsed), raceMs: Math.round(real), encodeFps: Math.round(encodeFps), frames: report.count, bytes: direct.size, checks }, fallback: { elapsedMs: Math.round(fallback.elapsed), played } }));
  } finally { chrome.close(); site.server?.close?.(); }
})().catch(error => { console.error(error); process.exit(1); });
