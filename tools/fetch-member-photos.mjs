#!/usr/bin/env node
/**
 * Development-time only: copy the official AKB48 profile photos into assets/members/ as 400×400 JPEGs and write
 * the name → file table the year review reads. The website itself never contacts akb48.co.jp for these.
 *
 *   CHROME_BIN=/usr/bin/chromium node tools/fetch-member-photos.mjs
 *
 * Re-run after new members join or new uniform photos are published. Members no longer listed (graduates) keep the
 * photo they had. No npm packages: resizing is done by headless Chromium.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PAGE = 'https://www.akb48.co.jp/about/members';
const IMAGE_HOST = 'd2r1lkk9i7row.cloudfront.net';   // the CDN the official member page itself uses
const OUT = path.join(ROOT, 'assets/members');
const TABLE = path.join(ROOT, 'src/ui/year-review/photo-manifest.mjs');
const SIZE = 400;
const MINIMUM_EXPECTED = 30;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function get(url) {
  const response = await fetch(url, { headers: { 'user-agent': 'member-photo-sync' }, signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`${response.status} for ${url}`);
  return response;
}

export function parseMembers(html) {
  const members = [];
  for (const [, block] of html.matchAll(/<li class="memberList[^"]*">([\s\S]*?)<\/li>/g)) {
    const id = block.match(/detail\?mid=(\d+)/)?.[1];
    const name = block.match(/<p class="name[^"]*">([^<]*)<\/p>/)?.[1].trim();
    const photo = block.match(/<img src="([^"]+)"/)?.[1];
    if (!id || !name || !photo) continue;
    const url = new URL(photo, PAGE);
    if (url.protocol !== 'https:' || url.hostname !== IMAGE_HOST) throw new Error(`unexpected photo host for ${name}: ${url.hostname}`);
    members.push({ id, name, url: url.href });
  }
  return members;
}

/** A tiny DevTools client around one headless Chromium page. */
async function startResizer() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'member-photos-'));
  const chrome = spawn(process.env.CHROME_BIN || '/usr/bin/chromium', ['--headless=new', '--no-sandbox', '--disable-gpu',
    '--remote-allow-origins=*', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
  let port;
  for (let i = 0; i < 100 && !port; i += 1) {
    try { port = Number(fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]); } catch { await sleep(100); }
  }
  if (!port) { chrome.kill('SIGKILL'); throw new Error('Chromium did not start (set CHROME_BIN)'); }
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise(resolve => { socket.onopen = resolve; });
  let next = 0;
  const pending = new Map();
  socket.onmessage = event => { const message = JSON.parse(event.data); pending.get(message.id)?.(message); pending.delete(message.id); };
  const evaluate = expression => new Promise((resolve, reject) => {
    const id = ++next;
    pending.set(id, message => (message.error || message.result.exceptionDetails
      ? reject(new Error(message.error?.message || 'image could not be decoded')) : resolve(message.result.result.value)));
    socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
  });
  return {
    /** Square crop anchored at the top (faces sit in the upper half), centred horizontally, then scaled. */
    async resize(bytes) {
      const base64 = await evaluate(`(async () => {
        const bitmap = await createImageBitmap(await (await fetch('data:image/jpeg;base64,${bytes.toString('base64')}')).blob());
        const side = Math.min(bitmap.width, bitmap.height);
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = ${SIZE};
        const context = canvas.getContext('2d');
        context.imageSmoothingQuality = 'high';
        context.drawImage(bitmap, (bitmap.width - side) / 2, 0, side, side, 0, 0, ${SIZE}, ${SIZE});
        return canvas.toDataURL('image/jpeg', 0.84).split(',')[1];
      })()`);
      return Buffer.from(base64, 'base64');
    },
    close() { socket.close(); chrome.kill('SIGKILL'); try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* temp */ } },
  };
}

async function previousTable() {
  try { return (await import(`${TABLE}?t=${Date.now()}`)).MEMBER_PHOTOS; } catch { return {}; }
}

async function main() {
  const members = parseMembers(await (await get(PAGE)).text());
  if (members.length < MINIMUM_EXPECTED) throw new Error(`only ${members.length} members found; the page layout probably changed. Nothing was written.`);
  const before = await previousTable();
  fs.mkdirSync(OUT, { recursive: true });
  const table = {};
  const failed = [];
  const resizer = await startResizer();
  try {
    for (const member of members) {
      try {
        const bytes = Buffer.from(await (await get(member.url)).arrayBuffer());
        fs.writeFileSync(path.join(OUT, `${member.id}.jpg`), await resizer.resize(bytes));
        table[member.name] = `${member.id}.jpg`;
      } catch (error) { failed.push(`${member.name}（${error.message}）`); }
      await sleep(300);
    }
  } finally { resizer.close(); }
  const kept = Object.entries(before).filter(([name, file]) => !table[name] && fs.existsSync(path.join(OUT, file)));
  for (const [name, file] of kept) table[name] = file;
  const rows = Object.entries(table).sort(([, a], [, b]) => a.localeCompare(b, 'en', { numeric: true }))
    .map(([name, file]) => `  ${JSON.stringify(name)}: ${JSON.stringify(file)},`);
  fs.writeFileSync(TABLE, `// Generated by tools/fetch-member-photos.mjs — do not edit by hand.\n// Official profile photos © AKB48, from ${PAGE}\nexport const MEMBER_PHOTOS = Object.freeze({\n${rows.join('\n')}\n});\n`);
  const bytes = Object.values(table).reduce((sum, file) => sum + fs.statSync(path.join(OUT, file)).size, 0);
  console.log(`listed on the official page: ${members.length}`);
  console.log(`saved: ${members.length - failed.length}; kept from earlier runs: ${kept.length}; total ${(bytes / 1024 / 1024).toFixed(2)} MB`);
  if (failed.length) console.log(`failed: ${failed.join('、')}`);
  const roster = JSON.parse(fs.readFileSync(path.join(ROOT, 'snapshots/member-roster.json'), 'utf8')).members;
  const plain = name => name.normalize('NFKC').replace(/\s+/g, '');
  const have = new Set(Object.keys(table).map(plain));
  console.log(`in the roster snapshot without a photo: ${roster.map(row => row.member_name).filter(name => !have.has(plain(name))).join('、') || 'none'}`);
}

main().catch(error => { console.error(error.message); process.exit(1); });
