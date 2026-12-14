# Ticketly · AKB48 抽選日程整理

非官方粉絲工具。將 AKB48 Official Shop 抽選結果郵件貼進網頁，即可依活動日期、部別或成員整理當選券，並匯出每日各部 Excel 日程表。

## 功能

- 五個頁籤：我的日程、歷史履歷、統計中心、販售情報、資料管理。
- 匯入 Official Shop 抽選郵件／応募詳細及 WithLIVE 實體／線上券；先檢查、去重與預覽，再由使用者確認寫入。
- 歷史履歷支援搜尋、修改參加狀態與備註、個別刪除及復原；統計按活動日期計算，弱匹配只在使用者確認後合併。
- 日程 Excel 只包含日期、持券數與未參加狀態均已確認的今日／未來券；完整 JSON 備份保留券、歷史、參加狀態與回收桶資料。
- 販售情報只讀取 allowlist 中的官方公開資料，不顯示捏造的剩餘張數，也不傳送本機券紀錄。
- 完整還原只接受本工具產生的 JSON 備份；檔案損毀或超出安全限制時會停止寫入。

## 本機執行

本工具使用原生 JavaScript modules 與 IndexedDB，請透過 Cloudflare Pages 或 localhost 的 HTTP(S) 網址開啟；`file://` 不支援模組載入。沒有 npm 套件、編譯步驟或使用者資料後端。

## Cloudflare Pages

在 Cloudflare Dashboard 選 Pages → Connect to Git，授權此 GitHub repository。部署設定：

- Framework preset：None
- Production branch：`main`
- Build command：留白
- Build output directory：`.`（網站根目錄）

提交更新後 Cloudflare Pages 可自動重新部署。

### 每日共用成員名單

獨立 GitHub Actions `member-roster-publish.yml` 每天 UTC 03:17（台灣 11:17／日本 12:17）只抓取一次公開 AKB48 成員名單，與已停用的販售掃描完全分離。已在同一日本日期更新時不重抓；抓取失敗或資料異常時不覆蓋上一次有效快照。

所有訪客的轉券搜尋都讀取本網站的 `/api/members/roster` 共用發布資料，完全不會從訪客流量向官方 API 發出請求；原有本機成員與舊活動成員仍可選。


## 資料與隱私

- 解析、匯入、統計、備份及券資料都在瀏覽器本機處理；不讀取 Gmail、不要求登入、不設使用者資料後端。
- 資料保存在 IndexedDB。瀏覽器資料依網站來源隔離，換網域、瀏覽器或裝置時不會自動同步。
- 販售情報頁只在開啟時向同源 Pages Function 查詢公開販售資料；代理只允許固定官方端點，不轉送 cookies、登入資訊或本機券資料。
- 請定期下載完整 JSON 備份。備份可能包含私人活動紀錄；請勿轉傳，也不要把備份、真實郵件或個人資料提交至 GitHub。
- 這是粉絲自行製作的非官方工具，不代表 AKB48 或 AKB48 Official Shop。

## 安全設計（2026-10-13）

- **本機優先**：網站沒有帳號系統、使用者資料庫、外部 SDK 或分析追蹤。售票頁面只使用同源唯讀代理；其他功能不發出網路請求。
- **安全標頭**：Cloudflare Pages 使用 `_headers` 套用嚴格 CSP、Trusted Types（Chrome 系瀏覽器）、HSTS、`nosniff`、`no-referrer` 等限制。
- **獨立前端資源**：使用原生 JS modules；CSP 仍限制 script/style 來源、Trusted Types 與物件載入，僅將 `connect-src` 放寬至同源以支援售票代理。
- **Excel 匯入與匯出**：限制 10 MB 檔案、單項工作表 8 MiB、解壓總計 12 MiB；匯出也遵守可匯入的上限，不會產生假成功的備份。支援既有備份、sharedStrings 與緊急原始資料（TXT／JSON）還原；完整備份在匯出前逐筆驗證，避免產生無法還原的檔案。
- **內容輸出**：頁面插入使用者文字時採跳脫；匯出 Excel 使用純文字儲存格，不產生動態公式。

### 已知限制

- **這不是 100% 資安保證**：純前端網站仍可能受到瀏覽器擴充功能、裝置惡意軟體、供應鏈、Cloudflare／GitHub 帳號遭入侵等威脅。
- 清除瀏覽器資料會失去紀錄。請定期匯出**完整備份**，並小心保存；若 Excel 因資料量過大無法產生，原始資料仍不會被覆寫，請降低紀錄量或保留原始資料救援檔。
- CSP 標頭僅在 Cloudflare Pages 的實際 HTTPS 回應生效；直接以 `file://` 開啟 HTML 無法享有相同回應標頭。
- 部署時請確認使用 **Pages**，不是 `workers.dev` Worker。

## Repo 維護

在功能分支開發並透過 PR Preview 驗收；未經核准不得合併至 `main` 或部署 Production。請勿移除 `_headers`，或在沒有更新 CSP 的情況下增加外部腳本、第三方連線。

不把任何真實使用者抽選紀錄、郵件或 Excel 備份放進 repository。

## 安全回歸測試

在安裝 Node.js 22 與 Chromium 的環境執行完整驗收：

```sh
node --check app.js
node --test tests/*.test.cjs
node tests/browser-core.cjs
node tests/browser-smoke.cjs
```

早期驗收紀錄與已知限制請看 [驗收報告](docs/ticketly-v2-acceptance-2026-10-13.md)。既有安全加固與修正紀錄：[安全驗收紀錄](docs/security-review-2026-10-13.md)、[完整修復驗收](docs/claude-findings-remediation-2026-10-13.md)。
