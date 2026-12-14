# Production 通知服務：上線準備與回滾手冊

此文件只準備上線流程。本 PR 不部署 Production、不修改 Pages Production 設定、不建立 Cloudflare Named Tunnel、不啟動正式 Cron 或派送。PR #81 保持 Draft，Owner 明確授權前不得執行下列上線步驟。

## 隔離設計

- 使用 `deploy/push-production/compose.yaml`，與 Preview 使用不同 Compose project、API/Tunnel container、Rootless Docker network、SQLite volume、VAPID key pair、dispatch token、snapshot sync token 及固定 Named Tunnel。
- API 使用 `seigan48` Firebase project ID，沿用現有 Auth/Firestore 與 `seiganPro`／`seiganAdmin` claims。Production project ID 不接受其他值；角色只由 Firebase ID Token 的伺服器端驗證結果決定。
- Production Pages 僅在 `CF_PAGES_BRANCH=main`、`PUSH_ENV=production`、`PUSH_PRODUCTION_ENABLED=yes` 時連線到獨立 `PUSH_PRODUCTION_BACKEND_URL`。Preview 的 backend/origin 設定不會作為 Production fallback。
- Snapshot sync endpoint 只允許 GET、兩個固定發布檔名、Production main branch、精確 Production Origin 與獨立 bearer token。Pages Function 從部署資產讀取目前發布的 snapshots；Node 不向 AKB48 官方 API 輪詢。
- 排程器啟用時，每 5 分鐘先經受保護 Pages relay 同步已發布快照，再執行既有巡檢並從 SQLite 重建下一個未派送官方事件的 one-shot `fire_at` 計時器；已知未來事件到點會先刷新 relay，再立即走既有 dispatch API。Production 會在官方銷售快照刷新失敗、缺少完整來源結果或銷售快照過期時略過該次 dispatch；curated 公告若過期或刷新失敗，既有來源載入器只排除其事件類別及待複核輪次，仍可使用新鮮官方銷售快照，不會讓有效銷售事件一起停派。容器啟動時也從 SQLite 恢復未來計時器。`PUSH_SNAPSHOT_REFRESH_INTERVAL_MS` 控制排程器未啟動時的背景刷新。Node 不輪詢官店。若發布器直到官方開放後才首次取得事件，系統無法在尚未知曉的時間發送；推播服務接受後，iPhone 的實際接收仍可能延遲。sale `fetchedAt` 的固定硬上限為 25.5 小時（每日台灣 12:30 發布週期 + 最多 90 分鐘發布寬限），不可由環境變數放寬。此同一時間規則用於 cache 驗證、dispatch、readiness 與快照監控。12:45 複查不延長快照年齡。超過上限、時間倒退或無有效 `fetchedAt` 時，Readiness 回 503 且官方通知暫停；Relay 失敗保留 last-known-good；陳舊快照不會觸發通知或通過 Readiness，pending/retry delivery 保持原狀，不消耗重試次數。來源恢復後，先以新鮮快照重算事件、取消／更正、事件期限、去重及當下 Pro/Admin 授權，再決定是否發送。
- `push-schedule.json` schema v2 要有文件級 `sourceConfirmedAt` 與 `validUntil`，有效期不得超過 24 小時。事件時間和來源確認時間分開判定。確認有效時沿用人工核實的更正、取消及公告；確認過期、缺失或內容不完整時，所有 curated 公告／領券通知停止，受影響的同 ID 官方回合也停止，但其他由新鮮官方 sales snapshot 核實的抽選／付款事件繼續。過期或內容不完整但仍可讀的 curated 檔不會讓獨立 sales 來源變成不完整。整份檔案缺失時 dispatch 整體 Fail-Closed，避免無法核實歷史取消資料。較舊確認不會覆蓋較新的快取版本。
- `/health/ready` 以 sales 新鮮度、資料庫和既有派送控制狀態作為 readiness gate，並分別回報 curated 新鮮度。Sales stale 回 503；只有 curated 過期或內容不完整時維持 sales readiness，並回報 `production-curated-events-suppressed`。該狀態會停用人工核實的領券公告，且仍保留已知取消／更正回合的抑制；它不阻擋新鮮 Sales 已核實的抽選及付款提醒。整份 curated 檔完全缺失時 dispatch 額外 Fail-Closed，避免失去取消證據而誤發。Publisher 失敗仍由既有 workflow 建立／更新 GitHub Issue。
- **販售快照發布：**PR #82 沿用目前 Publisher，每日台灣 12:30 擷取及發布，12:45 再查一次；資料相同時不重複部署，若 12:30 失敗則 12:45 可補發。#82 已合併，由 GitHub Actions 以 UTC 觸發（`30 4 * * *`、`45 4 * * *`），job 失敗／資料 stale 會建立或更新 Issue。#81 以 25.5 小時硬上限容納下一日 12:30 首發及截至 14:00 的有限延遲窗口；不設定可延長該上限的環境變數。這是 Publisher 的低頻官方資料更新，不是通知後端新增 API 輪詢。
- Production Cron 預設 `no`，派送預設暫停。全體派送只有 `PUSH_DISPATCH_ENABLED=yes`、`PUSH_DISPATCH_PAUSED=no` 且 control file 內容為 `enabled` 才可執行；Node scheduler 還要求 `PUSH_CRON_ENABLED=yes`。目前必須保留 `PUSH_DISPATCH_ENABLED=no`、`PUSH_CRON_ENABLED=no`、`PUSH_DISPATCH_PAUSED=yes`，control file 初始內容為 `paused`。

## Production 環境變數清單

將範本複製為 `deploy/push-production/.env`，由 `seigan-codex` 持有且 mode `0600`。範本只含佔位符，不得把實際值提交 Git、貼入 PR 或輸出到日誌。

| 變數 | 設定要求 | 初始安全值 |
| --- | --- | --- |
| `PUSH_IMAGE_TAG` | 經審核的 PR commit SHA | 不部署 |
| `PUSH_PRODUCTION_ORIGIN` | 正式 Pages 實際 Origin，HTTPS、無 path | 空值直到 Owner 設定 |
| `PUSH_PRODUCTION_ENABLED` | API 發布 gate | `no` |
| `PUSH_FIREBASE_PROJECT_ID` | 固定為 `seigan48` | `seigan48` |
| `PUSH_SNAPSHOT_SOURCE_ENABLED` | Pages 發布快照 relay gate；Pages 與 API 兩側都要設 `yes` 才能讀取 | `no` |
| `PUSH_SNAPSHOT_SYNC_TOKEN` | Pages 與 API 間獨立隨機 bearer secret，至少 32 字元 | 未配置 |
| `PUSH_SNAPSHOT_REFRESH_INTERVAL_MS` | 排程器未啟動時的背景刷新間隔，1h–24h，預設 6h；排程器啟用時另有每 5 分鐘同步 | `21600000` |
| `PUSH_DISPATCH_TOKEN` | 後端排程授權 token，至少 24 字元 | 未配置 |
| `FIREBASE_ADMIN_CREDENTIALS_FILE` | Production 專用、project_id=`seigan48` 的最小權限 Auth lookup service-account JSON 檔案 | 未配置 |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | Production 專用 key pair，不得重用 Preview | 未配置 |
| `VAPID_SUBJECT` | Production 維運聯絡 URI | 範本佔位符 |
| `PUSH_DISPATCH_ENABLED` | 全體派送總開關 | `no` |
| `PUSH_DISPATCH_PAUSED` | 靜態 fail-closed 派送開關 | `yes` |
| `PUSH_PRODUCTION_CONTROL_DIRECTORY` | Rootless host 上的唯讀掛載控制目錄，內含 `state` | 未配置；`state` 初始為 `paused` |
| `PUSH_CRON_ENABLED` | 自動排程開關 | `no` |
| `PUSH_CRON_INTERVAL_MS` | 最小 60 秒、最大 1 小時；計畫值 5 分鐘 | `300000` |
| `PUSH_PRODUCTION_TUNNEL_TOKEN_FILE` | 固定 Named Tunnel token 檔案路徑；檔案不可進 repository | 未配置 |

Pages **Production environment** 另需 `PUSH_ENV=production`、`PUSH_PRODUCTION_ENABLED=no` 初始值、`PUSH_PRODUCTION_ORIGIN`、`PUSH_PRODUCTION_BACKEND_URL`（固定 Named Tunnel HTTPS hostname）、`PUSH_PRODUCTION_FIREBASE_PROJECT_ID=seigan48`、`PUSH_SNAPSHOT_SOURCE_ENABLED=no`、`PUSH_SNAPSHOT_SYNC_TOKEN`。Firebase 前端沿用目前正式 `/firebase-config.json`，不增加 Firebase 專案、不改動券同步。

Cloudflare Named Tunnel route 必須把固定 hostname 指向 `http://push-api:8787` 的私有網路服務。Tunnel token 以 `cloudflared tunnel run --token-file` 從唯讀掛載檔案讀取，不放入 Compose environment 或命令列參數。

## Owner 授權後的部署步驟

1. 確認 PR 審核、main SHA、CircleCI 四個 workflow jobs（`unit`、`browser`、`browser_pull`、`firebase`）成功，並取得正式通知上線授權。
2. 由 Owner 在 Cloudflare 建立固定 Named Tunnel 與 hostname route；完成 Production Pages environment 變數及 snapshot sync secret 設定。這些操作不屬於本 PR 的執行範圍。
3. 在 `seigan-codex` 身分建立 Production `.env` mode `0600`、Firebase Admin JSON 和 Tunnel token 檔 mode `0640`（owner/group 均為 seigan-codex），以及控制目錄 `state` 檔內容 `paused`。Compose 以容器 supplementary GID 0 對應 rootless host 使用者群組讀取唯讀 secret mounts；容器程序仍以非 root 身分執行。先核對 Production 值和 Preview 值彼此不同，並核對 `PUSH_FIREBASE_PROJECT_ID=seigan48`、`PUSH_CRON_ENABLED=no`、`PUSH_DISPATCH_ENABLED=no`、`PUSH_DISPATCH_PAUSED=yes`。
4. 僅用 seigan Rootless Docker socket 檢查 Compose：

   ```sh
   seigan-qa docker compose --env-file deploy/push-production/.env -f deploy/push-production/compose.yaml config --quiet
   ```

5. Owner 批准後才可建立 Production image/container/volume。先啟動 API；確認 `/health/live`、`/health/ready`（含新鮮快照年齡與控制檔狀態）、Pages `/api/push/config`、正式 Firebase OAuth 與受控測試帳號。先配置現有 monitor 告警 `/health/ready` 非 200 和 snapshot age；此時仍保持 Cron/dispatch 停用。Named Tunnel 由 Owner 確認路由後才啟動。
6. 正式 Pro/Admin/Free、iPhone PWA、通知點擊、SQLite 還原與撤權驗收通過後，通知系統仍維持 paused。**另一次明確 Owner 授權**才可把正式排程改為 5 分鐘；啟用前必須再確認測試對象隔離和 production allowlist。

## 備份及還原

SQLite 使用獨立命名 volume `seigan48-notify-production-data`。備份前停止 API，讓 SQLite WAL 狀態完整落盤；不要在 API 持續寫入時只複製 `.sqlite` 主檔。備份目錄應為 `seigan-codex` 專用、容量足夠且不在 Git 工作樹。

只更新 API image 時，先記錄目前 image SHA、ready 狀態及 dispatch 開關；停止 API 後建立並驗證 volume 備份，再用新 image SHA 執行同一 Compose service。保留原本 `.env` 中的 Production gate 值與 control file，不重建或清除 volume。若健康檢查失敗，立即用原 image SHA 回滾；除非 schema migration 無法向後相容，否則不還原資料 volume。

```sh
seigan-qa docker stop seigan48-notify-production-api
backup="/srv/seigan48/backups/push-production/push-production-$(date -u +%Y%m%dT%H%M%SZ).tar.gz"
seigan-qa docker run --rm -v seigan48-notify-production-data:/data:ro -v /srv/seigan48/backups/push-production:/backup alpine:3.22 sh -c "tar -czf /backup/$(basename "$backup") -C /data ."
sha256sum "$backup"
seigan-qa docker start seigan48-notify-production-api
```

還原前先停止 API，保留目前 volume 的另一份備份，核對待還原檔案 checksum，再解開到相同 Production volume；啟動後先查 `/health/ready`、schema migration、訂閱數量和通知歷史抽樣。禁止還原 Preview volume 到 Production 或反向操作。Production 還原須由 Owner 執行並記錄備份時間與 SHA-256。

## 立即停送與回滾

**立即停送：** 先在 host 控制目錄原子寫入 `paused`（同目錄暫存檔再 `mv` 覆蓋 `state`），每次 `/dispatch` 和 `admin-claim-now` 都會重新讀檔，毋須重建 container。再使用 `seigan-qa docker stop seigan48-notify-production-tunnel` 關閉外部入口。若檔案不可寫或需要不依賴程式的停機，另執行 `seigan-qa docker stop seigan48-notify-production-api`。確認派送 API 已停止接受全體派送；不要觸碰 Preview 或交易服務。恢復服務前由 Owner 檢查原因、DB 狀態和待派送佇列，只有 Owner 可將 state 改回 `enabled`。

**設定式停送：** 將後端 `PUSH_DISPATCH_ENABLED=no`、`PUSH_DISPATCH_PAUSED=yes`、`PUSH_CRON_ENABLED=no` 並重建 Production API container。這三個值皆預設 fail-closed。只有 Owner 明確批准後才可重新解除。

**程式回滾：** 停止 Production API，將 `PUSH_IMAGE_TAG` 改回上一個已驗證 image SHA，使用同一個 Production Compose project 重建 API，再確認 ready 與 `/api/push/config`。不要刪除 volume、重設 SQLite 或覆寫 Preview 資料。若 migration 不向後相容，先以已驗證備份還原 Production volume，再啟動舊版。

## 上線驗收紀錄模板

以下項目必須在正式環境獲 Owner 授權後實測；本地測試、CI、Preview 實機通過都不能替代：

- Firebase Admin／Pro 可讀寫預期通知 API；Free 對受保護 API 為 403，UI 完全隱藏；撤銷 claims 後強制刷新 token 即停止通知。
- 正式 iPhone Safari OAuth、加入主畫面 standalone PWA、訂閱、背景/關閉狀態點擊皆導向「我的日程」。
- 同一帳號重複訂閱只保留一個有效 subscription；取消訂閱和過期 endpoint 清理成功。
- 測試推播只到已登入呼叫者的裝置；不可使用全體派送作為 smoke test。
- SQLite 備份/還原在隔離備份副本成功；dedupe、重試與重啟後待送佇列符合預期。
- Production Cron 確認保持停用；在獨立授權前不得啟用全體排程。

## 目前狀態

**NO-GO**：目前只準備程式、設定範本與驗收手冊；沒有 Production Cloudflare 設定、Production Docker 部署、正式 OAuth/Push、Named Tunnel、SQLite Production 備份還原、正式角色驗收，也沒有啟動 Cron/派送。Owner 尚需完成正式上線授權及上述雲端/裝置驗收。
