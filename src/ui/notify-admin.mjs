// 通知中心 › 官方排程 (administrators only). The server decides who is an administrator; this tab is only rendered after it said so,
// and every call is checked again there. Official AKB48 times are entered in Japan time with a Taiwan-time hint.
// One start/end pair automatically generates the three lottery notifications; nothing is created by hand.
import { el, button, ADMIN_ERRORS, errorText, taiwanHint } from './notify-shared.mjs';
import { askConfirm } from './sync-dialog.mjs';

const EVENT_STATUS = {
  upcoming: ['尚未到時間', 'neutral'], due: ['已到時間，等待派送', 'warn'], pending: ['派送中', 'warn'], sent: ['已發送', 'good'], failed: ['發送失敗', 'bad'],
  expired: ['已過期（未發送）', 'warn'], paused: ['已暫停', 'neutral'], cancelled: ['已取消', 'neutral'], 'no-device': ['已處理（沒有可送的裝置）', 'neutral'],
};
const SCHEDULE_STATUS = { active: ['啟用中', 'good'], paused: ['已暫停', 'neutral'], cancelled: ['已取消', 'neutral'] };
const reason = result => ADMIN_ERRORS[result?.code] || errorText(result);
const input = (type, field, extra = {}) => Object.assign(document.createElement('input'), { type, ...extra }, { });
const labelled = (label, control, hint) => { const wrap = el('label', 'notify-field'); wrap.append(el('span', 'notify-field-label', label), control); if (hint) wrap.append(hint); return wrap; };

export function createAdmin(root, { client }) {
  const page = el('div', 'notify-admin');
  root.append(page);
  const emptyDraft = () => ({ title: '', sourceUrl: '', roundId: '', notes: '', start: {}, end: {}, claim: {} });
  let draft = emptyDraft();   // typed values survive previews, errors and repaints
  let schedules = [], official = null, officialError = '', scheduledFeedback = '', oneShotPending = false, editing = null, preview = null, message = '', bad = false, busy = false, token = 0;

  const dt = (field, label, required, value) => {
    const date = input('date'); date.dataset.adminField = field + '-date'; const time = input('time', {}); time.step = 60; time.dataset.adminField = field + '-time';
    if (value) { date.value = value.date || ''; time.value = value.time || ''; }
    const hint = el('span', 'notify-hint');
    const update = () => { hint.textContent = taiwanHint(date.value, time.value); draft[field] = { date: date.value, time: time.value }; };
    date.addEventListener('input', update); time.addEventListener('input', update); hint.textContent = taiwanHint(date.value, time.value);
    const row = el('div', 'notify-field-row'); row.append(date, time);
    const wrap = el('div', 'notify-field'); wrap.append(el('span', 'notify-field-label', `${label}（日本時間${required ? '' : '，選填'}）`), row, hint);
    return { wrap, read: () => (date.value && time.value ? { date: date.value, time: time.value } : undefined) };
  };

  function formCard() {
    const card = el('section', 'notify-card');
    card.append(el('h3', '', editing ? '編輯官方排程' : '新增官方排程'), el('p', 'data-note', '輸入一組開始與截止時間，系統會自動產生「抽選開始」「截止前 3 小時提醒」「抽選截止」三則通知。時間一律以日本時間輸入。'));
    const title = input('text', 'title', { maxLength: 80, placeholder: '活動名稱，例如 AKB48 69th 第1販売 第6次' }); title.dataset.adminField = 'title';
    const url = input('url', 'sourceUrl', { placeholder: 'https://www.akb48.co.jp/news/detailpage/…' }); url.dataset.adminField = 'sourceUrl';
    const roundId = input('text', 'roundId', { maxLength: 80, placeholder: 'akb48-69th:round:1-6' }); roundId.dataset.adminField = 'roundId';
    const notes = Object.assign(document.createElement('textarea'), { maxLength: 200, rows: 2, placeholder: '領券公告的通知內容（選填）' }); notes.dataset.adminField = 'notes';
    const start = dt('start', '抽選開始', false, draft.start), end = dt('end', '抽選截止', false, draft.end), claim = dt('claim', '領券公告的官方發布時間（日本時間；尚未發布請留空）', false, draft.claim);
    title.value = draft.title; url.value = draft.sourceUrl; roundId.value = draft.roundId; notes.value = draft.notes;
    for (const [control, key] of [[title, 'title'], [url, 'sourceUrl'], [roundId, 'roundId'], [notes, 'notes']]) control.addEventListener('input', () => { draft[key] = control.value; });
    const read = () => ({ title: title.value, sourceUrl: url.value, roundId: roundId.value, notes: notes.value, start: start.read(), end: end.read(), claim: claim.read() });
    const status = el('p', 'data-status notify-message', message); status.setAttribute('role', 'status'); status.dataset.kind = bad ? 'error' : '';
    const previewBox = el('div', 'notify-preview'); previewBox.dataset.adminPreview = 'true';
    if (preview) { previewBox.append(el('h4', '', '預覽：將產生的通知與預計發送時間')); for (const e of preview) { const row = el('div', 'notify-preview-row'); row.append(el('strong', '', e.label), el('span', '', e.when), el('span', 'data-note', e.body)); if (e.inPast) row.append(el('span', 'notify-badge notify-badge-warn', '時間已過：發布後不會補發過期事件')); previewBox.append(row); } }
    const actions = el('div', 'data-actions');
    const previewButton = button('預覽', 'sub-button'); previewButton.dataset.adminAction = 'preview';
    previewButton.addEventListener('click', async () => {
      const result = await client.adminPreview(read());
      if (result.ok) { preview = result.data.events; message = ''; } else { preview = null; message = reason(result); bad = true; }
      paint();
    });
    const save = button(busy ? '儲存中…' : editing ? '儲存變更' : '建立排程', 'primary-button'); save.dataset.adminAction = 'save'; save.disabled = busy;
    save.addEventListener('click', async () => {
      if (busy) return;
      busy = true; save.disabled = true; save.textContent = '儲存中…';
      const form = read();
      const result = editing ? await client.adminUpdate(editing.id, editing.version, form) : await client.adminCreate(form);
      busy = false;
      if (result.ok) { editing = null; draft = emptyDraft(); preview = null; message = '排程已儲存。'; bad = false; await load(); } else { message = reason(result); bad = true; paint(); }
    });
    actions.append(previewButton, save);
    if (editing) { const cancel = button('取消編輯', 'sub-button'); cancel.addEventListener('click', () => { editing = null; draft = emptyDraft(); preview = null; message = ''; paint(); }); actions.append(cancel); }
    card.append(labelled('活動名稱', title), labelled('官方新聞網址（領券公告須為官方新聞頁）', url), labelled('活動／輪次識別碼', roundId), start.wrap, end.wrap, claim.wrap, labelled('領券公告內容／備註', notes), actions, previewBox, status);
    return card;
  }

  function scheduleCard(s) {
    const card = el('section', 'notify-card'); card.dataset.scheduleId = s.id;
    const [label, tone] = SCHEDULE_STATUS[s.status] || [s.status, 'neutral'];
    const head = el('div', 'notify-reminder-head'); head.append(el('strong', '', s.title), el('span', `notify-badge notify-badge-${tone}`, label));
    const link = el('a', 'notify-source', '官方來源'); link.href = s.sourceUrl; link.target = '_blank'; link.rel = 'noopener noreferrer';
    card.append(head, el('p', 'data-status', `識別碼 ${s.roundId}`), link);
    for (const e of s.events) {
      const [text, eTone] = EVENT_STATUS[e.status] || [e.status, 'neutral'];
      const row = el('div', 'notify-preview-row'); row.append(el('strong', '', e.label), el('span', '', e.when), el('span', `notify-badge notify-badge-${eTone}`, text + (e.status === 'sent' ? `（${e.devices} 台裝置）` : '')));
      card.append(row);
    }
    const actions = el('div', 'data-actions notify-reminder-actions');
    const act = (text, key, handler, cls = 'sub-button') => { const b = button(text, cls); b.dataset.adminAction = key; b.addEventListener('click', async () => { if (b.disabled) return; b.disabled = true; await handler(); b.disabled = false; }); actions.append(b); };
    const run = async (promise, okText) => { const result = await promise; message = result.ok ? okText : reason(result); bad = !result.ok; await load(); };
    if (s.status !== 'cancelled') act('編輯', 'edit', async () => { editing = s; draft = { title: s.title, sourceUrl: s.sourceUrl, roundId: s.roundId, notes: s.notes || '', start: s.start || {}, end: s.end || {}, claim: s.claim || {} }; preview = null; message = ''; paint(); root.scrollIntoView?.({ block: 'start' }); });
    if (s.status === 'active') act('暫停', 'pause', () => run(client.adminUpdate(s.id, s.version, { action: 'pause' }), '排程已暫停。'));
    if (s.status === 'paused') act('重新啟用', 'resume', () => run(client.adminUpdate(s.id, s.version, { action: 'resume' }), '排程已重新啟用。'));
    if (s.status === 'active' && s.events.some(e => e.kind === 'claim_notice' && e.status === 'due')   /* a recorded, already published notice that has not gone out yet */) act('立即送出已記錄的領券公告', 'claim-now', async () => {
      if (await askConfirm({ title: '立即發布領券公告', confirmLabel: '立即發布', lines: [`將立刻把「${s.title}」已記錄的官方領券公告（發布時間與新聞連結已登錄）推播給所有目前有權限且已啟用的裝置。`, '已送出的通知無法撤回。'] })) await run(client.adminClaimNow(s.id), '領券公告已發布。');
    });
    if (s.status !== 'cancelled') act('取消排程', 'cancel', async () => { if (await askConfirm({ title: '取消排程', confirmLabel: '取消排程', lines: ['尚未發送的通知將不再送出；已經送出的通知無法撤回。'] })) await run(client.adminUpdate(s.id, s.version, { action: 'cancel' }), '排程已取消。'); });
    act('刪除', 'delete', async () => { if (await askConfirm({ title: '刪除排程', confirmLabel: '刪除', lines: [`確定刪除「${s.title}」嗎？尚未發送的通知將不再送出；已經送出的通知無法撤回。`] })) await run(client.adminDelete(s.id), '排程已刪除。'); }, 'sub-button');
    card.append(actions);
    return card;
  }

  // Automatically derived from the private, publisher-validated sales snapshot.
  // Every action below is a TEST to this signed-in account's OWN registered device.
  // It never queues a real notification or enables the production/Preview Cron.
  function officialCard() {
    const card = el('section', 'notify-card');
    card.append(el('h3', '', '官方販售 API 排程預覽'));
    if (scheduledFeedback) { const feedback = el('p', 'data-status', scheduledFeedback); feedback.setAttribute('role', 'status'); feedback.setAttribute('aria-live', 'polite'); card.append(feedback); }
    card.append(el('p', 'data-note', '由既有官方販售快照產生提醒。按「2 分鐘後自動通知我」，由 VPS 倒數並單次試送到你的 iPhone，PWA 可關閉。不會啟動正式 Cron 或全體派送。'));
    if (!official) { card.append(el('p', 'data-status', officialError || '排程資料讀取中。')); return card; }
    const stamp = official.fetchedAt ? new Date(official.fetchedAt).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false }) : '無';
    card.append(el('p', 'data-status', `官方快照更新：台灣時間 ${stamp}${official.stale ? '（已超過派送新鮮度門檻）' : ''}`));
    if (official.stale || !official.complete) card.append(el('p', 'data-note', '⚠️ 官方快照過期或不完整。只能核對既有排程與試送，禁止啟用自動派送，需先更新官方發布快照。'));
    if (officialError) card.append(el('p', 'data-note', officialError));
    if (!official.events?.length) { card.append(el('p', 'data-note', '沒有可用的未過期排程。')); return card; }
    const zone = (ms, zone) => new Date(ms).toLocaleString('zh-TW', { timeZone: zone, hour12: false, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    for (const event of official.events.slice(0, 12)) {
      const row = el('div', 'notify-preview-row');
      row.append(el('strong', '', event.title), el('span', '', `日本 ${zone(event.fireAt, 'Asia/Tokyo')} · 台灣 ${zone(event.fireAt, 'Asia/Taipei')}`), el('span', 'data-note', event.body));
      const test = button('試送至我的裝置', 'sub-button');
      test.dataset.adminAction = 'source-test';
      test.addEventListener('click', async () => {
        test.disabled = true;
        const sent = await client.sendTest(event.kind, event.eventKey);
        message = sent.ok ? `已向推播服務送出「${event.title}」測試，請檢查這台裝置。` : reason(sent);
        bad = !sent.ok;
        paint();
      });
      const scheduled = button('2 分鐘後自動通知我', 'primary-button');
      scheduled.dataset.adminAction = 'source-test-schedule';
      scheduled.disabled = oneShotPending;
      scheduled.addEventListener('click', async () => {
        if (oneShotPending) return;
        oneShotPending = true;
        scheduled.disabled = true;
        scheduledFeedback = '正在向 VPS 建立 2 分鐘測試排程…';
        paint();
        try {
          const result = await client.sendTest(event.kind, event.eventKey, 120);
          if (result.ok && result.data?.scheduled === true) {
            const at = new Date(result.data.scheduledFor).toLocaleTimeString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false });
            scheduledFeedback = '✅ 已排程「' + event.title + '」，預計台灣時間 ' + at + ' 自動推播到這台 iPhone。可以關閉 PWA。';
          } else {
            oneShotPending = false;
            scheduledFeedback = '❌ 排程未建立：' + reason(result);
          }
        } catch {
          oneShotPending = false;
          scheduledFeedback = '❌ 無法連線到排程服務，請稍後重試。';
        }
        paint();
      });
      row.append(test, scheduled); card.append(row);
    }
    if (official.events.length > 12) card.append(el('p', 'data-note', `另有 ${official.events.length - 12} 筆未列出。`));
    return card;
  }

  function paint() {
    page.replaceChildren(officialCard(), formCard(), ...(schedules.length ? schedules.map(scheduleCard) : [(() => { const c = el('section', 'notify-card'); c.append(el('h3', '', '人工排程'), el('p', 'data-note', '還沒有人工排程。')); return c; })()]));
  }

  async function load() {
    const mine = ++token;
    const [result, source] = await Promise.all([client.adminSchedules(), client.adminSourcePreview()]);
    if (mine !== token) return;
    if (result.ok) schedules = result.data.schedules || []; else { message = reason(result); bad = true; }
    if (source.ok) { official = source.data; officialError = ''; }
    else { official = null; officialError = '官方排程無法讀取：' + reason(source); }
    paint();
  }
  return { refresh: load };
}
