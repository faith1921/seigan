# Pro/Admin 通知 Preview 部署

此整合保留 PR #71 的通知 API、排程資料模型、通知中心與 Service Worker，並讓同一份 API 在 Rootless Docker 的專用 SQLite Preview 服務執行。Pages 僅代理該整合分支；其他 Pages Preview branch 不會共用後端。正式 Pages、正式 Firebase 與排程皆不會由這份設定啟用。

## 隔離邊界

- Docker Compose 專案、API Container、Cloudflare Quick Tunnel、SQLite Volume、網路名稱皆使用 `seigan48-notify-preview` 前綴，和既有 VPS / PR #72 服務分開。
- Container 使用非 root `node`、唯讀 root filesystem、`no-new-privileges`、移除全部 Linux capabilities、有限 CPU／記憶體／PID；唯一可寫路徑是專用 `/data` Volume。
- Pages `/api/push/*` 先比對 `CF_PAGES_BRANCH === PUSH_PREVIEW_BRANCH`，再透過 HTTPS 連線。Pages Preview secrets 是整個 Preview 環境共用，不能安全地當分支代理憑證；因此不設定共享代理 secret。此 API 僅轉送同源 Origin，後端逐次驗證精確 Preview Origin、Firebase ID Token 和 `seiganPro`／`seiganAdmin` claims；管理派送另需獨立 dispatch token。
- `/firebase-config.json` 在 `main` 呼叫現有靜態 Production 資產；在整合 Preview branch 只回傳**獨立 Preview Firebase 專案**的公開 Web 設定。缺少設定、專案不匹配、使用 `demo-*` Emulator project ID 或誤指 Production 專案時回 `{"enabled":false}`。其他 branch 同樣關閉。
- 後端的 SQLite Volume 和 VAPID key pair 專屬 Preview。測試訂閱／歷史只寫入這個 Volume。正式 Cloudflare Pages 不設定 Preview proxy、VAPID 或排程旗標。
- `PUSH_CRON_ENABLED=no`、`PUSH_DISPATCH_ENABLED=no`、`PUSH_DISPATCH_PAUSED=yes`、`PUSH_PREVIEW_ISOLATION_VERIFIED=no` 是初始值。排程只有在 Owner 驗證 Firebase 專案、Preview 網址、資料庫 Volume 與測試帳號隔離後，明確改成 `PUSH_CRON_ENABLED=yes`、`PUSH_DISPATCH_ENABLED=yes`、`PUSH_PREVIEW_ISOLATION_VERIFIED=yes`、`PUSH_DISPATCH_PAUSED=no` 才會啟動。

## 建置及啟動

複製範例設定到未追蹤、權限 `0600` 的 `deploy/push-preview/.env`。設定下表中的值；不要把 `.env` 或 `node tools/generate-vapid.mjs` 的輸出貼入 Git、PR、CI log 或對話。

| 後端變數 | 值 |
| --- | --- |
| `PUSH_ENV` | Compose 固定為 `preview` |
| `PUSH_PREVIEW_ORIGIN` | 目前已由 Cloudflare deployment API 驗證、指向此分支最新部署的 HTTPS Origin。使用穩定 branch alias 可避免每次部署 hash URL 改變時必須同步重啟後端；不得使用未驗證或指向其他分支的 alias |
| `PUSH_FIREBASE_PROJECT_ID` | 專用 Preview Firebase project ID，不能是 Production `seigan48` |
| `PUSH_PRODUCTION_FIREBASE_PROJECT_ID` | Production 專案 ID `seigan48`，供後端拒絕 Preview 共用使用 |
| `PUSH_DISPATCH_TOKEN` | 至少 24 bytes 隨機值；只供 Preview 手動派送 |
| `PUSH_DISPATCH_ENABLED` | 全體派送明確 opt-in；初始為 `no` |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | 以 `node tools/generate-vapid.mjs` 產生的 Preview 專用 key pair |
| `VAPID_SUBJECT` | `mailto:` 聯絡地址或受控 HTTPS 聯絡 URI |
| `PUSH_DISPATCH_PAUSED` | `yes` |
| `PUSH_CRON_ENABLED` | `no` |
| `PUSH_PREVIEW_ISOLATION_VERIFIED` | `no` |

使用 VPS 的 seigan Rootless Docker socket：

```sh
seigan-qa docker compose --env-file deploy/push-preview/.env -f deploy/push-preview/compose.yaml config --quiet
seigan-qa docker compose --env-file deploy/push-preview/.env -f deploy/push-preview/compose.yaml build
seigan-qa docker compose --env-file deploy/push-preview/.env -f deploy/push-preview/compose.yaml up -d push-api
seigan-qa docker compose --env-file deploy/push-preview/.env -f deploy/push-preview/compose.yaml ps
```

Container 內部 readiness 為 `GET /health/ready`，只回環境、布林狀態和非機密錯誤代碼。Liveness 為 `GET /health/live`。用專用 SQLite Volume 保存訂閱、通知偏好、歷史、排程、去重與 retry 狀態。備份時先暫停此 Preview Container，再複製 `seigan48-notify-preview-data` Volume；不要使用正式 SQLite 路徑。

## Pages Preview 連線

快速測試可以用 Compose 的 `quick-tunnel` profile。Cloudflare Quick Tunnel 會產生暫時性 `*.trycloudflare.com` URL；Container 重啟後 URL 會變，屬於測試用隧道。確認網址仍在 TLS 下可連後，只把下列值設到 Cloudflare Pages 專案 `seigan` 的 **Preview** environment，再重新部署這個 PR：

| Pages Preview 變數／Secret | 設定 |
| --- | --- |
| `PUSH_PREVIEW_BRANCH` | `codex/pro-notify-preview-20261019` |
| `PUSH_BACKEND_URL` | Quick Tunnel 印出的 HTTPS Origin |
| `PUSH_PREVIEW_ORIGIN` | Cloudflare API 確認指向此整合分支部署的 HTTPS Origin；目前驗證的穩定 alias 為 `https://codex-pro-notify-preview-202.seigan.pages.dev` |
| `PUSH_FIREBASE_PROJECT_ID` | 專用 Preview Firebase project ID |
| `PUSH_PRODUCTION_FIREBASE_PROJECT_ID` | 現有 Production 專案 ID `seigan48`，只作為拒絕共用的比較值 |
| `PUSH_ENV` | `preview` |
| `FIREBASE_PREVIEW_API_KEY` / `FIREBASE_PREVIEW_AUTH_DOMAIN` / `FIREBASE_PREVIEW_PROJECT_ID` / `FIREBASE_PREVIEW_APP_ID` | 獨立 Preview Firebase Web App 的公開設定；`FIREBASE_PREVIEW_PROJECT_ID` 必須等於 `PUSH_FIREBASE_PROJECT_ID` |
| `PUSH_DISPATCH_TOKEN` / `VAPID_PUBLIC_KEY` / `VAPID_SUBJECT` | 與後端 Preview 設定相同 |

不得在 Pages Production 設定這些值。Settings 變更不會建立 D1，也不會改寫 Firestore Rules。API 會保留瀏覽器的精確 Origin；只允許固定的 Pages branch 連到此後端。

## Firebase 與角色測試

本整合沿用既有隔離 Firebase 專案 `seigan48-preview` 與既有 Web App，不可重建專案、Web App 或清除資料。Google Provider 已啟用；部署前確認 Pages HTTPS Origin 已列入該專案的 Authorized domains。建立不含個資的 Free／Pro／Admin 合成測試帳號，不能使用正式帳號。Firestore 不需要開放權限，也不需要寫入測試資料。

使用 Owner 受信任環境中的 ADC／Firebase Admin SDK，在 **Preview project** 對這些合成測試 UID 執行 `tools/firebase-claims.mjs`：

```sh
node tools/firebase-claims.mjs get <preview-free-uid> --project <preview-project-id>
node tools/firebase-claims.mjs grant-pro <preview-pro-uid> --project <preview-project-id> --confirm <preview-pro-uid>
node tools/firebase-claims.mjs grant-admin <preview-admin-uid> --project <preview-project-id> --confirm <preview-admin-uid>
```

Free 對 `/api/push/*` 受保護路由回 403；Pro/Admin 以 ID Token claims 進入通知功能。Admin 設定只能由 Admin SDK 工具寫入，UI／API 沒有自行指定 claims 的路徑。新增或撤銷 claims 後使用者強制更新 ID Token；頁面切換帳號／登出時清除本機權限快取。Production 角色和資料不作為 Preview 測試帳號。

## 受控推播、排程及停用

先為 Preview 專案建立 Free／Pro／Admin 測試帳號，確認專用 Pages branch、Quick Tunnel、Preview Origin、VAPID、SQLite Volume 全部相符。由 Pro 測試帳號在自己的裝置訂閱，通知中心的「傳送測試通知」只派送到呼叫者自己的裝置；失效的 push subscription 會被停用清理。不得把正式瀏覽器訂閱帶入此 Preview。

排程來源沿用現有官方公開快照及經核實的 schedule snapshot，時區使用 Japan／Taipei wall clock。開始、截止前 3 小時、截止、付款窗口及經官方來源核實的領券公告使用穩定事件 key 去重；資料修正、原子派送租約、重試退避與失效裝置清理沿用 PR #71 store／dispatch 邏輯。Server timer 預設關閉，週期預設 5 分鐘，沒有 Firebase 輪詢；授權狀態以既有短期 entitlement TTL／掃描機制處理。

只有 Preview 隔離通過後才允許啟用 timer。每個派送 cycle 只走 `mode=live`，自動派送永遠不接受 `mode=synthetic` 或時間回溯。合成測試請透過手動 Preview dispatch 或單一裝置測試推播，確認對象是該 Preview 的測試訂閱。暫停 Preview 全體派送時設 `PUSH_DISPATCH_PAUSED=yes` 並重建專用 API container；Production 有獨立的即時 control file kill switch，詳見 [Production Runbook](push-production-runbook.md)。

## 驗收與限制

- `GET /api/push/config` 回 `enabled:true` 才代表 Page 已連到準備完成的 Preview API；`/health/ready` 只能驗證後端設定和 DB，不代表瀏覽器已收到推播。
- 瀏覽器 Push API 成功不代表裝置已顯示；必須由 Pro Preview 裝置實際確認。所有 notification click 都回星願「我的日程」。桌面／Chromium 可自動測，iPhone Safari 與 standalone PWA 的 cold start、background、已開啟其他分頁必須由實機手動驗收。
- Quick Tunnel 是臨時的；若需要長期 Preview URL，Owner 應配置具存取控制的 named Cloudflare Tunnel 並只路由到此獨立 Container。
- 發 PR 不會啟用自動派送。Production merge、Production deployment 及正式排程仍需 Owner 另外決定，本整合流程不執行。

## 官方販售排程 Preview 測試（只讀／單裝置）

#81 的 Admin「官方販售 API 排程預覽」會讀取現有販售情報的 `snapshots/akb48-69th.json`（由官方 API 發布器驗證後產生），解析 `data.entmasters` 的抽選／付款開始和截止時間；搭配 `snapshots/push-schedule.json` 的人工核實公告。不是另一套爬蟲。所有原始快照只讀取專用 Preview Docker Image 內的私有 `snapshots/` 檔案，`/snapshots/*` 仍不對外公開。這修復了 Node 原先誤用 HTTP fetch 取私有 Pages ASSETS 所得到的 404。

管理員可檢視快照的真實 `fetchedAt`、是否超過派送的新鮮度上限、以及實際演算的事件與日本／台灣時間。按「試送至我的裝置」會向 `/api/push/test` 提交指定來源事件，後端再次核對 Firebase Admin claims 和呼叫者的裝置所有權，將原通知內容加上【測試】後，只試送該裝置，不排入全球派送，並計入原有測試限速。這可在 `PUSH_DISPATCH_PAUSED=yes`、`PUSH_CRON_ENABLED=no` 下驗收。

**注意：** Preview Docker Image 的官方快照仍是建置時版本；Preview 不會直連官店，也不會自動刷新。**已過期的 Preview 快照只能預覽與單裝置測試，不可開正式排程。** Production 經獨立、token 保護的 Pages Function 讀取已發布的同一份 snapshot；Production 排程器啟用時每 5 分鐘同步，排程器未啟動時依背景刷新間隔更新。Node 不呼叫官方 API。Production snapshot 過期或時間戳異常時排程派送會停用。正式啟用前仍需 Owner 實測時區、撤銷、去重、快照失效停送、SQLite 備份還原及真實裝置驗收，不能因為手動試送成功就解除正式 Cron／dispatch 安全鎖。操作步驟見 [Production 通知 Runbook](push-production-runbook.md)。
