# Ticketly 開發指引

## 專案範圍

- Ticketly 是原生 JavaScript modules 網站，Cloudflare Pages 從 repository 根目錄提供靜態資源，`functions/api/sales/` 提供販售情報的唯讀同源 API；它只讀取隨網站部署的公開快照 `snapshots/akb48-69th.json`（經 Pages `ASSETS` 綁定，不對外路由），官店 API 僅由排程的 GitHub Actions 發布器依公告時段連線，且該發布器只能把快照檔提交到 `main`。
- 券、歷史、匯入、統計及備份資料保存在瀏覽器 IndexedDB；沒有自製使用者資料後端。唯一經 Owner 核准的外部服務是 Firebase（Authentication Google 登入 + Cloud Firestore，僅 Preview 驗收階段）：官方 Web SDK 以 `tools/build-vendor.mjs`（esbuild，版本固定於 `package-lock.json`）打包成同源 `vendor/firebase.js` 並提交；除此之外不使用 npm 建置或第三方套件。
- 使用 Node.js 22。雲端環境的固定 runtime 位於 `/workspace/.ticketly-tools/node-v22.23.3/bin`；開始工作時將它加到 `PATH`。
- 瀏覽器測試使用 Chromium：`CHROME_BIN=/usr/bin/chromium`。不要為了測試引入 React、Vite、Webpack、Playwright、Wrangler 或其他大型工具，除非任務明確需要。

## 開發與測試

在 repository 根目錄執行：

```sh
export PATH="/workspace/.ticketly-tools/node-v22.23.3/bin:$PATH"
export CHROME_BIN="${CHROME_BIN:-/usr/bin/chromium}"
node --check app.js
node --test tests/*.test.cjs
node tests/browser-core.cjs
node tests/browser-smoke.cjs
```

- 每次修改前端程式都應執行上述測試，並在 PR 描述中列出實際執行結果。
- 若指定的測試檔不存在，明確回報缺檔並請任務負責人確認測試目標；不要建立空殼、略過錯誤或用另一項測試冒充。
- 修改後確認 `git status`，只提交本任務相關內容。

## PR 與審查

- 變更透過 GitHub Pull Request 審查；說明使用者可見變更、測試結果及任何資料格式或相容性影響。
- 除非使用者明確授權，不合併 PR、不直接推送至 `main`，也不改寫共享分支歷史。
- 不安裝 Claude Code，也不設定或執行 Claude Review。

## 資料安全

- 郵件解析與抽選紀錄在瀏覽器本機處理；不得新增未經核准的資料上傳、追蹤、分析或外部 SDK（Firebase 為已核准例外：只有使用者登入並明確選擇同步後，券資料才會上傳到該使用者自己的 Firestore 路徑；Firestore 規則見 `firestore.rules`）。訪客不得觸發官店請求；販售情報只經同源 Pages Function 讀取隨網站部署的公開快照（不使用 GitHub Token、不公開 repository），代理與發布器不得轉送 cookies、登入資訊或本機券資料。
- 不將真實抽選郵件、申込番号、個人資料、完整備份 Excel 或交易資料放進 repository、測試 fixture、截圖、日誌或 PR。
- 分享用日程與完整備份的資料範圍不同；不得移除既有的私人資料保護與匯出驗證。
- 不連線、登入或讀取使用者 VPS，也不讀取交易系統資料。測試只能使用 repository 中的合成資料。

## 部署限制

- Cloudflare Pages 已連接 GitHub 並建立 Preview；透過 PR Preview 驗證變更。原生 modules 需要 HTTP(S)，`file://` 不支援。不要在雲端測試中存取外部交易系統或使用者 VPS。
- 不直接部署 Production、不設定或索取 Production 憑證，也不變更 Cloudflare Production 設定。
- 維持 `_headers` 的安全標頭與 CSP；新增外部資源或連線前，先取得明確需求並更新相應安全政策。目前已核准的 Google 來源僅限 `tests/remediation.test.cjs` 的白名單（Firebase Auth popup 與 Firestore 所需）。
- Firebase 變更需另跑：`node tools/build-vendor.mjs --check`、`node tests/browser-account.cjs`，以及 CI 的 `Firebase rules (emulator)`（Firestore 規則與雙裝置同步測試）。
