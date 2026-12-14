// Rebuilds vendor/firebase.js from the pinned lockfile. CI re-runs this and fails if the committed file differs.
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const root = new URL('../', import.meta.url);
const result = await build({
  entryPoints: [new URL('src/cloud/firebase-entry.mjs', root).pathname],
  bundle: true, format: 'esm', minify: true, target: 'es2022', platform: 'browser', legalComments: 'none',
  write: false, charset: 'ascii', define: { 'process.env.NODE_ENV': '"production"' },
  banner: { js: `/* firebase ${JSON.parse(readFileSync(new URL('node_modules/firebase/package.json', root))).version} bundled by tools/build-vendor.mjs (Apache-2.0, Google LLC) */` },
});
const text = result.outputFiles[0].text;
if (process.argv.includes('--check')) {
  const committed = readFileSync(new URL('vendor/firebase.js', root), 'utf8');
  if (committed !== text) { console.error('vendor/firebase.js is out of date; run node tools/build-vendor.mjs'); process.exit(1); }
  console.log('vendor/firebase.js is up to date');
} else {
  (await import('node:fs')).writeFileSync(new URL('vendor/firebase.js', root), text);
  console.log(`vendor/firebase.js ${text.length} bytes sha256=${createHash('sha256').update(text).digest('hex').slice(0, 16)}`);
}
