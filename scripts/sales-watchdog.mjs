#!/usr/bin/env node
// Monitoring-only probe. This endpoint only serves public sanitized sales data.
import { readFile } from 'node:fs/promises';
const ENDPOINT = 'https://seigan.pages.dev/api/sales/akb48-69th/membersecs';
const MAX_AGE_MS = 22 * 60 * 60_000; // Warn before Push 25.5h hard cutoff.

export async function checkSalesHealth({ fetchImpl = globalThis.fetch, now = Date.now() } = {}) {
  const response = await fetchImpl(ENDPOINT, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(10_000), headers: { accept: 'application/json', 'cache-control':'no-cache' } });
  if (!response.ok) throw Error('sales-watch-http-' + response.status);
  const source = response.headers.get('x-ticketly-snapshot-source');
  if (source !== 'vps-sqlite-kv') throw Error('sales-watch-source-fallback');
  const fetchedAt = response.headers.get('x-ticketly-fetched-at');
  const timestamp = Date.parse(fetchedAt);
  const ageMs = now - timestamp;
  if (!Number.isFinite(timestamp) || ageMs < -300_000 || ageMs > MAX_AGE_MS)
    throw Error('sales-watch-stale');
  const payload = await response.json();
  if (!Array.isArray(payload) || payload.length < 100) throw Error('sales-watch-invalid-rows');
  return { ok: true, fetchedAt, ageMinutes: Math.round(ageMs/60_000), count: payload.length };
}

/**
 * Telegram Bot API transport. Disabled until BOTH protected files and
 * SALES_ALERT_CHANNEL=telegram are configured on the VPS. Never log request URLs.
 * The entire request is directed to the fixed Telegram API host, no redirects.
 */
export async function sendTelegramSalesAlert(message, {
  tokenFile = process.env.SALES_ALERT_TELEGRAM_BOT_TOKEN_FILE,
  chatIdFile = process.env.SALES_ALERT_TELEGRAM_CHAT_ID_FILE,
  fetchImpl = globalThis.fetch,
  read = readFile,
  pause = ms => new Promise(resolve => setTimeout(resolve, ms)),
} = {}) {
  if (!tokenFile || !chatIdFile) throw Error('sales-alert-telegram-unconfigured');
  let tokenRaw, chatRaw;
  try {
    [tokenRaw, chatRaw] = await Promise.all([read(tokenFile, 'utf8'), read(chatIdFile, 'utf8')]);
  } catch { throw Error('sales-alert-telegram-credential-unreadable'); }
  const token = String(tokenRaw).trim();
  const chatId = String(chatRaw).trim();
  if (!/^[0-9]{5,16}:[A-Za-z0-9_-]{20,128}$/.test(token))
    throw Error('sales-alert-telegram-invalid-token');
  // Positive numeric IDs only: this alert is intentionally private, not a group/channel broadcast.
  if (!/^[1-9][0-9]{0,19}$/.test(chatId))
    throw Error('sales-alert-telegram-invalid-chat-id');
  const body = { chat_id: chatId, text: String(message).slice(0, 800),
    disable_notification: false, link_preview_options: { is_disabled: true } };
  const url = 'https://api.telegram.org/bot' + token + '/sendMessage';
  for (let attempt = 0; attempt < 2; attempt++) {
    let response;
    try {
      response = await fetchImpl(url, {
        method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(5_000),
        headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
    } catch {
      // A timed-out send may have succeeded remotely; one retry is at-least-once delivery.
      // Never include the URL, exception text, or bot token in the failure logs.
      if (attempt === 0) { await pause(750); continue; }
      throw Error('sales-alert-telegram-network-failed');
    }
    if (response.status === 200) {
      let result;
      try { result = await response.json(); }
      catch { throw Error('sales-alert-telegram-invalid-response'); }
      if (result?.ok !== true || !Number.isInteger(result?.result?.message_id))
        throw Error('sales-alert-telegram-send-rejected');
      return true;
    }
    const retryable = response.status === 429 || (response.status >= 500 && response.status <= 599);
    if (!retryable || attempt !== 0) throw Error('sales-alert-telegram-http-' + response.status);
    let delay = 750;
    if (response.status === 429) {
      // Telegram normally includes parameters.retry_after in the JSON body.
      // Clamp at 8 s so two 5 s requests still fit the alert unit's 20 s timeout.
      let retrySeconds = Number(response.headers.get('retry-after'));
      if (!Number.isFinite(retrySeconds) || retrySeconds <= 0) {
        try { retrySeconds = Number((await response.json())?.parameters?.retry_after); }
        catch { retrySeconds = 1; }
      }
      delay = Math.min(6_000, Math.max(0, Math.ceil((retrySeconds || 1) * 1000)));
    }
    await pause(delay);
  }
  throw Error('sales-alert-telegram-network-failed');
}

export async function alertSalesProblem(reason, {
  file = process.env.SALES_ALERT_WEBHOOK_URL_FILE,
  channel = process.env.SALES_ALERT_CHANNEL,
  telegramBotTokenFile = process.env.SALES_ALERT_TELEGRAM_BOT_TOKEN_FILE,
  telegramChatIdFile = process.env.SALES_ALERT_TELEGRAM_CHAT_ID_FILE,
  fetchImpl = globalThis.fetch,
} = {}) {
  // A token-free alert reason; never send headers, upstream bodies or user data.
  const message = 'seigan48 official sales sync warning: ' + String(reason).slice(0, 100);
  if (!channel && (telegramBotTokenFile || telegramChatIdFile))
    throw Error('sales-alert-telegram-channel-required');
  if (channel === 'telegram') {
    return sendTelegramSalesAlert(message, {
      tokenFile: telegramBotTokenFile, chatIdFile: telegramChatIdFile, fetchImpl,
    });
  }
  if (channel && channel !== 'webhook') throw Error('sales-alert-unsupported-channel');
  if (!file) { console.warn('sales-alert-webhook-unconfigured', { reason: String(reason).slice(0, 90) }); return false; }
  const target = (await readFile(file, 'utf8')).trim();
  let url;
  try { url = new URL(target); } catch { throw Error('sales-alert-invalid-url'); }
  if (url.protocol !== 'https:' || url.username || url.password || !url.hostname || url.hash)
    throw Error('sales-alert-invalid-url');
  const res = await fetchImpl(url, { method: 'POST', redirect:'manual', signal:AbortSignal.timeout(10_000), headers: {'content-type':'application/json'}, body: JSON.stringify({text:message,content:message}) });
  if (!res.ok) throw Error('sales-alert-webhook-failed-' + res.status);
  return true;
}

if (process.argv[1] && import.meta.url === new URL('file://' + process.argv[1]).href) {
  const failureReason = process.argv[2];
  const main = async () => {
    if (failureReason === '--unit-failed') {
      await alertSalesProblem('systemd-unit-failed:' + String(process.argv[3] || 'unknown').replace(/[^a-zA-Z0-9@._-]/g, '').slice(0,60));
      return;
    }
    try { console.info('sales-watch-ok', await checkSalesHealth()); }
    catch (error) {
      const reason = String(error?.message || 'unknown').slice(0,100);
      console.warn('sales-watch-failed', {reason});
      await alertSalesProblem(reason);
      process.exitCode = 1;
    }
  };
  main().catch(error=>{console.error('sales-watch-error',String(error?.message||'unknown').slice(0,100));process.exitCode=1;});
}
