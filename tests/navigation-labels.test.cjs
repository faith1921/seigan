'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const html = fs.readFileSync('index.html', 'utf8');
const NAV = ['我的日程', '匯入券數', '抽選規劃', '統計中心', '通知中心', '販售情報', '資料設定'];

test('the seven navigation items keep their fixed order and names (phone drawer and desktop sidebar share one <nav>)', () => {
  const nav = html.match(/<nav class="app-tabs"[\s\S]*?<\/nav>/)[0];
  assert.equal(html.match(/<nav /g).length, 1, 'one navigation element serves both layouts');
  const labels = [...nav.matchAll(/<button[^>]*>[\s\S]*?<span>([^<]+)<\/span><\/button>/g)].map(match => match[1]);
  assert.deepEqual(labels, NAV);
  assert.deepEqual([...nav.matchAll(/data-app-tab="([a-z]+)"/g)].map(match => match[1]), ['schedule', 'import', 'lottery', 'statistics', 'notifications', 'sales', 'data'], 'seven pages; the original six ids and routes are unchanged');
  assert.match(nav, /id="notify-tab"[^>]*aria-controls="notifications-panel"[^>]*data-app-tab="notifications"/, '通知中心 is a real page: the notification settings');
  assert.match(html, /id="notifications-panel"[^>]*data-app-panel="notifications"[\s\S]*?<h2>通知中心<\/h2>[\s\S]*?id="notify-settings-root"/);
  assert.doesNotMatch(nav, /通知設定|<h[1-6]/, 'no eighth 通知設定 item and no category headings');
});

test('page titles match the navigation labels they were renamed to, and the old names are gone from the UI', () => {
  const heading = id => html.match(new RegExp(`id="${id}"[\\s\\S]*?<h2>([^<]+)</h2>`))[1];
  assert.equal(heading('import-panel'), '匯入券數');
  assert.equal(heading('data-panel'), '資料設定');
  for (const stale of ['資料與設定']) {
    assert.ok(!html.includes(stale), `index.html still says ${stale}`);
    for (const file of ['src/main.mjs', 'src/ui/schedule.mjs', 'src/ui/statistics.mjs', 'src/services/backup.mjs', 'src/push/client.mjs']) {
      const text = fs.readFileSync(file, 'utf8').split('\n').filter(line => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n');
      assert.ok(!text.includes(stale), `${file} still tells users about ${stale}`);
    }
  }
});

test('ids, panels and routes are untouched by the renaming', () => {
  for (const id of ['schedule', 'import', 'lottery', 'statistics', 'sales', 'data']) {
    assert.match(html, new RegExp(`id="${id}-tab"[^>]*aria-controls="${id}-panel"[^>]*data-app-tab="${id}"`));
    assert.match(html, new RegExp(`id="${id}-panel"[^>]*data-app-panel="${id}"`));
  }
  assert.ok(html.includes('id="data-management-root"'));
});
