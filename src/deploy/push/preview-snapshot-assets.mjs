// Private, read-only snapshot adapter for the isolated Node Preview service.
// Pages ASSETS.fetch can read files denied by the public Pages middleware;
// Node's plain fetch cannot. Read only the three published/bundled fixtures.
// Never contact the official AKB48 origin from this API or expose raw assets.
import { readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';

const FILES = new Map([
  ['/snapshots/akb48-69th.json', 'akb48-69th.json'],
  ['/snapshots/push-schedule.json', 'push-schedule.json'],
  ['/snapshots/push-schedule.synthetic.json', 'push-schedule.synthetic.json'],
]);
const MAX_BYTES = 8 * 1024 * 1024;

export function createPreviewSnapshotAssets({ origin, directory = resolve('snapshots'), read = readFile } = {}) {
  return {
    async fetch(input) {
      let url;
      try { url = new URL(typeof input === 'string' ? input : input.url); } catch { return new Response('Not found', { status: 404 }); }
      const name = FILES.get(url.pathname);
      if (!name || url.origin !== origin || url.search || url.hash
        || (input instanceof Request && input.method !== 'GET')) return new Response('Not found', { status: 404 });
      try {
        const body = await read(join(directory, name));
        if (body.byteLength > MAX_BYTES) return new Response('Snapshot too large', { status: 413 });
        return new Response(body, { status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
      } catch { return new Response('Snapshot unavailable', { status: 503 }); }
    },
  };
}
