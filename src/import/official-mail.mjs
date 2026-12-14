import { hashText } from '../utils/fingerprint.mjs';

const norm = value => String(value || '').normalize('NFKC').replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ');

/**
 * 「ご注文完了のご案内」: the order-confirmation mail (ご注文番号, no 申込番号). Recognised by its heading, or by
 * ご注文番号 together with 商品名. The application-result mail (申込番号) keeps its own parser.
 */
export function isOrderCompleteMail(text) {
  const t = norm(String(text || '').slice(0, 1_000_000));
  if (/申込番号\s*[:：]/.test(t)) return false;
  return /ご注文完了のご案内/.test(t) || (/ご注文番号\s*[:：]/.test(t) && /商品名\s*[:：]/.test(t));
}

const ITEM_TITLE_RE = /【\s*(?:(\d{4})年)?(\d{1,2})月(\d{1,2})日(?:\(([^)]*)\))?\s*([^】]*)】\s*(?:AKB48\s*)?(.+?)\s*第\s*(\d+)\s*部(?:\s*【([^】]+)】)?(?:\s*[|｜]\s*(.+))?$/;

/** The year of a day written without one: the first such date from the mail's own date on (same rule as the application mail). */
function inferDate(month, day, anchor) {
  const valid = (y) => { const at = new Date(Date.UTC(y, month - 1, day)); return at.getUTCMonth() === month - 1 && at.getUTCDate() === day ? at : null; };
  for (let year = anchor.getUTCFullYear() - 1; year <= anchor.getUTCFullYear() + 4; year += 1) {
    const at = valid(year);
    if (!at) continue;
    const delta = (at.getTime() - anchor.getTime()) / 86400000;
    if (delta >= -2 && delta < 900) return at.toISOString().slice(0, 10);
  }
  return '';
}

function parseOrderComplete(text, today) {
  const t = norm(text);
  const when = t.match(/(?:ご注文日時?|メール受信日時)\s*[:：]\s*(\d{4})[-\/年](\d{1,2})[-\/月](\d{1,2})/);
  const anchor = when ? new Date(Date.UTC(+when[1], +when[2] - 1, +when[3]))
    : new Date(Date.UTC((today || new Date()).getFullYear(), (today || new Date()).getMonth(), (today || new Date()).getDate()));
  const order = (t.match(/ご注文番号\s*[:：]\s*([\w-]+)/) || [])[1] || '';
  const starts = [...t.matchAll(/(?:^|\n)[ \t]*商品名[ \t]*[:：][ \t]*([^\n]+)/g)];
  if (starts.length > 1000) return { records: [], summary: null, warnings: ['官方郵件商品明細超過單封安全上限，請分段貼上'] };
  const records = [];
  const warnings = [];
  starts.forEach((start, index) => {
    const block = t.slice(start.index, index + 1 < starts.length ? starts[index + 1].index : t.length);
    const title = start[1].trim();
    const match = title.match(ITEM_TITLE_RE);
    const quantity = (block.match(/数量[ \t]*[:：][ \t]*([\d,]+)/) || [])[1];
    const unit = (block.match(/単価[ \t]*[:：][ \t]*[¥￥]?[ \t]*([\d,]+)/) || [])[1];
    const date = match ? inferDate(Number(match[2]), Number(match[3]), anchor) : '';
    if (!match || !quantity || !date) { warnings.push(`無法辨識：${title.slice(0, 50)}`); return; }
    const venue = match[5].trim();
    const member = match[6].replace(/\s+/g, '');
    const part = Number(match[7]);
    const perk = (match[8] || '').trim();
    const count = Number(quantity.replace(/,/g, ''));
    const price = unit ? Number(unit.replace(/,/g, '')) : null;
    const online = /オンライン|お話し会|online/i.test(title);
    records.push({
      eventName: (match[9] || 'AKB48 Official Shop盤').trim(),
      eventDate: date,
      eventDateText: date,
      eventDateConfidence: 'inferred',
      venue,
      memberName: member,
      part,
      format: online ? 'online' : 'physical',
      activityType: online ? 'talk' : 'unknown',
      benefit: perk,
      appliedQuantity: count,
      wonQuantity: count,
      lostQuantity: 0,
      ownedQuantity: null,
      attendedQuantity: null,
      unitPrice: price,
      amount: price === null ? null : price * count,
      paymentStatus: 'unknown',
      participationStatus: 'unknown',
      usageStatus: '',
      ticketComposition: [],
      sourceRecordId: `mail-${hashText([order, date, venue, member, part, perk, ''].join('|'))}`,
      validationErrors: [],
    });
  });
  if (!records.length) return { records: [], summary: null, warnings: warnings.length ? warnings : ['官方郵件沒有可匯入的明細'] };
  return {
    records,
    summary: {
      orderCount: order ? 1 : null,
      detailCount: records.length,
      appliedQuantity: records.reduce((sum, row) => sum + row.appliedQuantity, 0),
      wonQuantity: records.reduce((sum, row) => sum + row.wonQuantity, 0),
      totalAmount: records.every(row => row.amount !== null) ? records.reduce((sum, row) => sum + row.amount, 0) : null,
    },
    warnings: warnings.length ? ['官方郵件含有未解析的明細，請確認後再匯入'] : [],
  };
}

/** Adapt the existing bounded mail parser without persisting its order IDs. */
export function parseOfficialMail(text, legacyParser, { today } = {}) {
  if (isOrderCompleteMail(text)) return parseOrderComplete(text, today);
  if (typeof legacyParser !== 'function') {
    return {
      records: [],
      summary: null,
      warnings: ['官方抽選郵件請使用既有郵件解析器完成驗證後再匯入'],
    };
  }

  try {
    const parsed = legacyParser(text);
    const items = Array.isArray(parsed?.items) ? parsed.items : [];
    const check = parsed?.check || {};
    if (!items.length) {
      return { records: [], summary: null, warnings: ['官方郵件沒有可匯入的明細'] };
    }
    const records = items.map(item => {
      const format = item.kind === '線上' ? 'online' : 'physical';
      return {
        eventName: [item.event, item.round].filter(Boolean).join(' '),
        eventDate: item.date || null,
        eventDateText: item.date || '',
        eventDateConfidence: 'inferred',
        venue: item.venue || '',
        memberName: item.member || '',
        part: item.part ?? null,
        format,
        activityType: format === 'online' ? 'talk' : 'unknown',
        benefit: item.perk || '',
        appliedQuantity: item.applied ?? null,
        wonQuantity: item.won ?? null,
        lostQuantity: item.lost ?? null,
        ownedQuantity: null,
        attendedQuantity: null,
        unitPrice: item.price ?? null,
        amount: item.amount ?? null,
        paymentStatus: 'unknown',
        participationStatus: 'unknown',
        usageStatus: '',
        ticketComposition: [],
        sourceRecordId: `mail-${hashText(item.id || `${item.order || ''}|${item.member || ''}|${item.part || ''}`)}`,
        validationErrors: [],
      };
    });
    const warnings = Array.isArray(check.issues) && check.issues.length
      ? ['官方郵件含有未解析或不一致的明細，請先在郵件匯入器確認']
      : [];
    return {
      records,
      summary: {
        orderCount: Number.isSafeInteger(check.orders) ? check.orders : null,
        detailCount: Number.isSafeInteger(check.parsed) ? check.parsed : records.length,
        appliedQuantity: Number.isSafeInteger(check.applied) ? check.applied : null,
        wonQuantity: Number.isSafeInteger(check.won) ? check.won : null,
        totalAmount: Number.isSafeInteger(check.amount) ? check.amount : null,
      },
      warnings,
    };
  } catch {
    return { records: [], summary: null, warnings: ['官方郵件格式無法解析，原始內容未匯入'] };
  }
}
