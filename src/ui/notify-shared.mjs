// Small DOM + wording helpers shared by the notification settings page (左側「通知中心」) and the notification history panel (右上鈴鐺).
import { SUPPORT_TEXT } from '../push/client.mjs';

export const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = String(text);
  return node;
};
export const button = (label, className) => { const b = el('button', className, label); b.type = 'button'; return b; };

export const PERMISSION_TEXT = Object.freeze({ granted: '已允許', denied: '已封鎖', default: '尚未詢問' });

const ERRORS = {
  'permission-denied': SUPPORT_TEXT['permission-denied'],
  'permission-dismissed': '尚未允許通知。需要時可再按一次「啟用通知」。',
  'not-allowlisted': '此預覽版僅開放給已登記的測試帳號。',
  'rate-limited': '操作太頻繁，請稍後再試。',
  'subscription-gone': '此裝置的訂閱已失效，請重新啟用通知。',
  'too-many-devices': '已達裝置數量上限，請先在其他裝置停用通知。',
  unauthenticated: '請先登入 Google 帳號。',
  'access-blocked': '請重新整理頁面後再試。',
  unreachable: '目前無法連線，請確認網路後再試。',
  'bad-response': '目前無法完成操作，請重新整理頁面後再試。',
};
export const errorText = result => ERRORS[result?.code] || result?.message || '發生問題，請稍後再試。';

/** Why the notification service cannot be used, in words (reason codes come from client.loadConfig / client.status). */
export function unavailableText(reason) {
  switch (reason) {
    case 'disabled': return '通知功能目前尚未開放，請稍後再試。';
    case 'unreachable': return '目前無法連線，請確認網路後按「重新檢查」。';
    case 'access-blocked': return '登入狀態可能已過期，請重新整理頁面後再試。';
    case 'bad-response': return '目前無法完成操作，請重新整理頁面後再試。';
    default: return '通知功能暫時無法使用，請稍後按「重新檢查」。';
  }
}

const zoneFormat = zone => new Intl.DateTimeFormat('zh-Hant-TW', { timeZone: zone, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const taipei = zoneFormat('Asia/Taipei'), tokyo = zoneFormat('Asia/Tokyo');
export const timeLabel = ms => (Number.isFinite(ms) ? `台灣時間 ${taipei.format(new Date(ms))} ／ 日本時間 ${tokyo.format(new Date(ms))}` : '');

/** 日本時間 form fields -> the same moment in Taiwan time, for the hint next to the input. Empty when the fields are incomplete. */
export function taiwanHint(date, time) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '') || !/^\d{2}:\d{2}$/.test(time || '')) return '';
  const ms = Date.parse(`${date}T${time}:00+09:00`);
  return Number.isFinite(ms) ? `台灣時間 ${taipei.format(new Date(ms))}` : '';
}
export const REMINDER_ERRORS = {
  'bad-title': '請輸入提醒標題（最多 60 字）。', 'bad-body': '提醒內容最多 200 字。', 'bad-datetime': '日期或時間不正確。', 'bad-timezone': '時區不正確。',
  'past-datetime': '提醒時間必須在現在之後。', 'too-far': '提醒時間太遠了（最多兩年內）。', 'too-many-reminders': '未觸發的提醒已達上限（50 筆）。', 'no-reminder': '找不到這筆提醒（可能已被刪除）。',
  'bad-request': '資料不正確。',
};
export const ADMIN_ERRORS = {
  'not-admin': '需要管理員權限。', 'bad-title': '請輸入活動名稱（最多 80 字）。', 'bad-source-url': '來源網址必須是官方 AKB48 頁面（https）。', 'bad-round-id': '輪次識別碼只能用小寫英數、: _ -（3–80 字）。',
  'bad-start': '抽選開始時間不正確。', 'bad-end': '抽選截止時間不正確。', 'bad-claim': '領券公告時間不正確。', 'no-times': '請至少輸入一個時間。', 'end-before-start': '截止時間必須晚於開始時間。',
  'bad-lead': '提醒提前時間不正確。', 'bad-notes': '備註最多 200 字。', 'round-id-exists': '這個輪次識別碼已經存在。', conflict: '這筆排程已被其他人修改，請重新載入後再編輯。', 'no-schedule': '找不到這筆排程。',
  'already-published': '這則領券公告已經發布過了（已送出的通知無法撤回或重送）。', 'not-active': '排程未啟用，無法發布。', 'too-many-schedules': '排程數量已達上限。',
};
