'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const m = JSON.parse(fs.readFileSync('manifest.webmanifest', 'utf8'));
test('PWA app icons are declared and deployed', () => {
  assert.equal(m.short_name, '星願');
  assert.equal(m.display, 'standalone');
  for (const icon of m.icons) assert(fs.existsSync(icon.src.replace(/^\.\//, '')));
});

test('Browser favicon reuses the existing header brand star', () => {
  const html = fs.readFileSync('index.html', 'utf8');
  const logo = './icons/brand-star.webp';
  assert.ok(fs.existsSync(logo), 'brand star asset must exist');
  assert.ok(html.includes(`src="${logo}"`), 'header should use the brand star');
  assert.ok(html.includes(`<link rel="icon" type="image/webp" href="${logo}">`),
    'browser favicon should reuse the header brand star');
});
