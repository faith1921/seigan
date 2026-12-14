# Web Push 通知

通知類型包含抽選／付款開始、截止前提醒、截止，及有正式來源的領券公告。抽選截止提醒預設提早 3 小時；所有時刻以 Japan／Taipei 時區顯示。現有通知中心、通知歷史、通知偏好、管理排程與 Service Worker 由 PR #71 提供，本整合以最新 `origin/main` 為 UI 和 Hotfix 基準。

## 權限

Firebase Auth Custom Claims 是權威來源：

| 角色 | Claims | 功能 |
| --- | --- | --- |
| Free | 缺少或 `seiganPro !== true` | 通知入口、鈴鐺、偏好與歷史完全隱藏；伺服器 API 回 403 |
| Pro | `seiganPro: true`, `seiganAdmin: false` | 通知中心、歷史、偏好、自有裝置 Push 訂閱與測試通知 |
| Admin | `seiganPro: true`, `seiganAdmin: true` | Pro 全部功能及官方排程管理 |

前端會在登入、登出與 token refresh 時重查角色。後端逐次驗證 Firebase ID Token 的簽章、issuer、audience、有效期及 custom claims；未登入回 401、Free 回 403。不得以 CSS、UID allowlist 或 client 提交角色取代伺服器授權。Claims 僅由 `tools/firebase-claims.mjs` 等可信任 Firebase Admin 環境寫入。

## 通知及 PWA 導頁

- Pro/Admin 看見通知鈴鐺與通知中心；Free 看不見通知入口，也無法從 API 取得資料。
- 偏好會自動儲存到該裝置的 Preview 後端 DB；未訂閱時保存在該帳號的本機草稿，啟用 Push 時一併套用。
- Push 訂閱以 endpoint hash 去重；取消訂閱移除裝置資料；過期／失效 endpoint 會停用並停止重試。
- 通知歷史依登入者 UID 篩選，只列出通知派送狀態，不表示手機已讀或已顯示。
- `sw.js` 沿用既有 App cache／refresh 架構，不新增 fetch cache。任何系統通知點擊都帶一次性 intent，導回「我的日程」並關閉通知中心／側欄。iOS standalone 的 cold start 與既有視窗 restore 必須列入實機驗收，不能由 Chromium 測試代替。

## Preview 部署和安全

通知 API 使用專用的 Rootless Docker Preview API 與 SQLite Volume；Pages API Function 對固定整合 branch 進行 HTTPS 代理。其他 Preview branch 和 Production 都 fail closed。後端採用 PR #71 同一套 API、通知 schema、排程與 retry 邏輯，沒有新增第二套推播產品服務。

Preview 必須使用獨立 Firebase Auth 專案、獨立 VAPID key、Dispatch token 及 SQLite Volume。Pages Preview 共用環境不設跨分支代理 secret；API function 僅在精確 branch 上轉送並注入受信任 Origin。不得把 Production 訂閱、Firebase 使用者資料或正式推播名單帶入 Preview；不得修改 Firestore Rules。排程預設 `PUSH_CRON_ENABLED=no` 且 `PUSH_DISPATCH_PAUSED=yes`，只有在隔離驗證後手動啟用。詳細部署、環境變數、DB 備份與回復程序見 [`push-preview-vps.md`](push-preview-vps.md)。

Preview Health 的 `ready` 只證明服務設定和資料庫可用；API 回 `enabled:true` 只證明同源 Pages 代理已接通。實際 Push 仍須用 Pro 測試裝置確認。GO / NO-GO 應分別記錄本機測試、CircleCI、Pages Preview、受控 Web Push、iPhone 實機驗收；缺少任何一項時不宣稱整體通過。
