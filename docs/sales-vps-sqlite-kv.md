# AKB48 公開販售資料：VPS SQLite -> Cloudflare KV -> Pages（不用買網域）

## 狀態與範圍

這是 opt-in 接線，不等於 Production 已啟用。必須先建立 KV namespace、
將 Pages Production 綁定到 `SALES_SNAPSHOT_KV` 並重新部署一次，
再安裝 VPS 排程。未綁定或 KV 故障時，網站仍使用原本經驗證的靜態快照。

訪客透過原有的 `seigan.pages.dev/api/sales/akb48-69th/*` 讀取資料。
Pages Function 從 Workers KV 取得單一原子公開快照；
**訪客不連 VPS、不連官店 API**，也不需要 Quick Tunnel 或自購網域。

VPS 端每次只執行既有四個官店唯讀 GET，資料清理、驗證後以 SQLite
transaction 儲存在獨立 `public-sales.sqlite`，再 PUT 一個完整
`sales:v1:akb48-69th` KV 值。Cloudflare 發布失敗不會毀掉 SQLite，
可以執行 `--publish-only` 重試，不必再打一次官店 API。
這和既有的 Push Production SQLite 完全分開。

## 安裝（Owner 審核 Cloudflare 權限後）

1. Cloudflare 先建立標準 **Workers KV** namespace，
   建議名 `seigan48-sales-public-production`；記錄 Account ID、Namespace ID。
2. Pages 專案 `seigan`：Settings > Bindings > Production >
   KV namespace，Binding name **`SALES_SNAPSHOT_KV`**，選上述 namespace。
   儲存後**重新部署一次**讓 binding 生效。Preview 可以不綁，
   也可以使用不同 namespace，避免測試污染正式資料。
3. 建立最小權限 Cloudflare API token，限目標帳戶的 Workers KV Storage Edit。
   只保存在 VPS 獨立檔案（0400、服務帳戶可讀），不可提交 Git。
4. 建立獨立使用者 `seigan-sales` 和目錄 `/var/lib/seigan48-sales`。
   將已審核程式部署到 `/opt/seigan48-sales`（服務帳戶唯讀），
   設定 `SALES_DB_PATH=/var/lib/seigan48-sales/public-sales.sqlite`、
   `CF_ACCOUNT_ID`、`CF_KV_NAMESPACE_ID`、`CF_API_TOKEN_FILE`。
   變數樣本在 `deploy/sales-sync/sales.env.example`。
5. 用可信任的既有快照初始化：
   `node scripts/refresh-sales-sqlite-kv.mjs --import-file snapshots/akb48-69th.json`。
   平常更新用 `--refresh`，Cloudflare 單次失敗重試用 `--publish-only`。
6. 比對正式網站回應 `x-ticketly-snapshot-source: vps-sqlite-kv`
   及 `x-ticketly-fetched-at`，再核對資料筆數和 SQLite 相符。
7. 驗收完成後才評估啟用 `deploy/sales-sync/seigan48-sales.timer`。
   範例為台灣時間 12:30、12:45、16:00、16:10、16:25；每輪販售公告可能不同，
   啟用前需用 `systemd-analyze calendar` 查核時區及下一次時間。
   不要高頻輪詢官店，也不要修改 Push Production 服務或資料庫。

## 安全與回退

- 切換不改動券務 IndexedDB、Firebase、Push API 或正式推播排程。
- Pages KV 驗證失敗會退回部署內靜態快照；瀏覽器快取約 120 秒，
  KV 跨區更新也可能有短暫延遲。
- 停用 systemd timer 可停止官店刷新；撤銷 Production KV binding
  並重新部署，網站會恢復讀原本靜態快照。
- 久未更新的靜態快照可能過期，遇到 KV 故障應明確顯示最後更新時間，
  不得謊稱正在即時同步。
- KV 免費方案有限額：讀取 10 萬次/天、寫入 1,000 次/天、
  最大單一值 25 MiB。監測用量，勿將私人票券資料送進此 namespace。

## 2026-10-21 Production release and follow-up review

Review bundle adds these protections without writing to Production until approved:

- The **authenticated Production Push relay** selects the latest validated sales snapshot from the same KV namespace and bundled ASSETS. Preview/non-main branches cannot use the protected Production source.
- The **public Pages sales route** also chooses the latest of KV and ASSETS, and preserves its latest-known validated isolate snapshot against short-lived rollbacks. During a rollback, the 6-hour last-known-good cutoff is anchored to the first read; a separate lastReadAt maintains the ordinary 120-second per-isolate polling memo, preventing KV request amplification.
- SQLite validates comparisons **inside** `BEGIN IMMEDIATE`; the systemd service uses `flock -n /var/lib/seigan48-sales/.publish.lock` so even two service invocations cannot interleave the Cloudflare GET/PUT sequence. Manual direct CLI invocation must also use that same lock to prevent KV TOCTOU races.
- **FOLLOW-UP PR #92:** the old scheduled GitHub Action still contains four cron triggers until PR #92 merges. PR #92 removes schedule but keeps workflow_dispatch as emergency fallback. The live Push KV source fix from PR #91 is already deployed.
- An **enabled** hourly `seigan48-sales-watch.timer` monitors the public API for source `vps-sqlite-kv`, a valid response with at least 100 records, and sales capture time under 22 hours. It never sends Push notifications or requests the official API.
- `OnFailure=` is wired for the sales oneshot; the hourly watchdog emits its own warning directly to avoid duplicate alerts. The alert unit invokes `scripts/sales-watchdog.mjs --unit-failed UNIT`. It always logs to systemd's journal, but **external notifications require explicit configuration** of `/etc/seigan48-sales/alert.env` with either Telegram Bot API credentials in two protected files or a compatible HTTPS webhook. Provision secrets with 0400 permissions, owned by `seigan-sales`. If unconfigured, this is a LOCAL WARNING ONLY and P1 external alert acceptance remains **NO-GO**. The webhook must not point at a general untrusted destination. Never commit it.
### Telegram alert transport (prepared, not yet activated)

The preferred long-term notification channel is Telegram Bot API (sendMessage via POST to the fixed api.telegram.org endpoint). The Bot Token is read from a 0400 local file and is NEVER logged, placed in Git, or returned to a caller. Chat routing is restricted to a positive numeric **private chat ID** kept in a separate file; negative group/channel IDs are rejected; redirects are rejected. Bot API success requires HTTP 200 and ok:true with a message ID. All failure logs contain only generic reason/status codes. Telegram retries at most once for 429, 5xx, or transient network failure; waits up to 6 seconds for rate limiting and uses 5-second per-request deadlines under the 20-second systemd unit limit, leaving at least about 4 seconds for process overhead. Since Telegram sendMessage lacks idempotency keys, an ambiguous network failure can cause one duplicate alert when retried.

To connect later, create /etc/seigan48-sales/alert.env from deploy/sales-sync/alert.env.example, explicitly choose SALES_ALERT_CHANNEL=telegram, and create /etc/seigan48-sales/telegram-bot-token and /etc/seigan48-sales/telegram-chat-id as two protected files, owned by seigan-sales, mode 0400 (root-owned env file 0600 is also supported because systemd reads it). Use your own bot and numeric chat ID, obtain them outside chat; send /start to the bot before attempting a private alert. Never put Bot Token in an interactive command-line URL or commit it. telegram-chat-id must be a positive numeric private-chat ID identifying the exact recipient; check it carefully to avoid sending operational information elsewhere. Do not configure Telegram or send a test notification before Owner approval.

The watchdog and seigan48-sales-alert@.service call the same alertSalesProblem routing function. Telegram and existing HTTPS webhook are mutually exclusive (SALES_ALERT_CHANNEL=telegram|webhook); default remains webhook for backwards compatibility only when no Telegram credential paths are configured. Explicit Telegram mode with missing credentials, or Telegram credential paths without an explicit channel, exits with a nonzero error, never success. An unreadable secret file logs a sanitized error code without its path. Missing config MUST NOT be reported as external alert acceptance. Once configured, explicitly test delivery with an authorized isolated test alert (not the Push notification service), and verify failure status in journal. This interface has isolated Telegram API mock tests, including 429/5xx retries, private recipient validation, and missing configuration exit code; CI/Preview must never send a real message. The systemd OnFailure path sends a generic unit-failed reason; extracting deeper details from privileged journal logs is intentionally deferred rather than granting additional log permissions.

- Monitor's hourly freshness check detects major failure but cannot guarantee every short outage is immediately detected; inspect logs and configure external monitoring for stronger availability guarantees.
- Timer checks remain Asia/Taipei **12:30, 12:45, 16:00, 16:10, 16:25**; timer execution must be tested after release independently of manual invocations.

Future change deployment gates after Claude review: confirm `systemd-analyze verify`, service ownership and `flock` availability, configure/verify Telegram only after explicit Owner approval, deploy only the isolated sales systemd files and checker from the reviewed commit, `daemon-reload`, activate the optional watcher after observing good requests, verify KV and Push protected relay freshness, inspect existing Production push readiness and scheduling WITHOUT sending any notification.

### 16:00 UTC+8 production finding (2026-10-21)

Production systemd timer correctly fired at 16:00 but its oneshot exited 1 with `sales-sync-failed: fetch failed`. SQLite already contained the new 08:00:01Z snapshot, while Pages still served the earlier 07:22Z KV value. Therefore this was the **KV publication network stage**, not an official source or systemd scheduling failure. The candidate now makes only the KV REST GET/PUT retry bounded transient network errors and 408/429/5xx, up to three attempts. It does **not** recontact the four official APIs during retries. The isolated service timeout grows to 180 seconds. This still needs a Production proof after independent review; the 16:00 attempt itself was FAIL.

External alert delivery is **not activated** until Telegram Bot credentials (or a webhook) are securely provisioned and test delivery is explicitly approved. Do not claim the P1 notification requirement is solved merely because the systemd OnFailure unit exists. The watchdog is active in Production, but external alerts remain unconfigured pending Owner-provided Telegram credentials and delivery acceptance.
