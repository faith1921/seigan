#!/usr/bin/env node
// VPS-only: official API (4 allowlisted GETs) -> independent SQLite -> Cloudflare KV.
// Modes: --refresh, --publish-only, --import-file <trusted validated JSON snapshot>
import { readFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { produceSaleSnapshot } from './publish-sales-snapshot.mjs';
import { openPublicSalesDb, publishPublicSalesToKv } from '../src/deploy/sales/sqlite-publication.mjs';

async function run() {
  const mode = process.argv[2] || '--refresh';
  if (!['--refresh', '--publish-only', '--import-file'].includes(mode)
    || mode === '--import-file' && (!process.argv[3] || process.argv.length !== 4)
    || mode !== '--import-file' && process.argv.length > 3) throw Error('invalid-invocation');
  const file = process.env.SALES_DB_PATH;
  if (!file || !file.startsWith('/') || file === '/:memory:') throw Error('SALES_DB_PATH must be an absolute filename');
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const store = openPublicSalesDb(file);
  let snapshot;
  try {
    if (mode === '--refresh') {
      snapshot = store.save(await produceSaleSnapshot('akb48-69th'));
    } else if (mode === '--import-file') {
      // One-time bootstrapping from a trusted existing publication, no upstream API calls.
      snapshot = store.save(JSON.parse(await readFile(process.argv[3], 'utf8')));
    } else {
      snapshot = store.current();
      if (!snapshot) throw Error('no-cached-sales-snapshot');
    }
  } finally {
    store.close();
  }
  const tokenFile = process.env.CF_API_TOKEN_FILE;
  if (!tokenFile || !tokenFile.startsWith('/')) throw Error('CF_API_TOKEN_FILE is required (SQLite snapshot saved, KV not published)');
  const token = await readFile(tokenFile, 'utf8');
  const result = await publishPublicSalesToKv(snapshot, {
    accountId: process.env.CF_ACCOUNT_ID,
    namespaceId: process.env.CF_KV_NAMESPACE_ID,
    apiToken: token,
  });
  console.log(JSON.stringify({ ok: true, source: 'vps-sqlite-kv', fetchedAt: result.fetchedAt, bytes: result.bytes }));
}

run().catch(error => {
  // Intentional: only reason codes; never dump upstream content or credentials.
  console.error('sales-sync-failed:', String(error?.message || 'unknown').slice(0, 120));
  process.exitCode = 1;
});
