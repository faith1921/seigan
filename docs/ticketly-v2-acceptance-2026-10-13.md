# Ticketly V2 Acceptance Report

驗收日期：2026-10-14（Asia/Taipei）

分支：`codex/ticketly-v2`

Production：未修改；本候選版本尚未合併或正式部署。

## 實作範圍

- 完成五個頁籤：我的日程、歷史履歷、統計中心、販售情報、資料管理。
- 加入 Official Shop 郵件／応募詳細及 WithLIVE 實體／線上匯入、逐筆警告、重複辨識、疑似跨來源連結與明確確認流程。
- 使用 IndexedDB 保存 V2 資料，提供保留 V1 原始資料的可重試遷移、損毀資料救援、完整 JSON 備份及舊 XLSX/TXT/JSON 相容匯入。
- 支援歷史編輯、參加狀態、軟刪除／復原、活動日期統計及本機 SVG 圖表。跨來源弱匹配在使用者確認前分開統計。
- 日程 Excel 只含今日與未來、日期／持券數／未參加狀態都已確認的券，不包含歷史、私人識別碼或隱藏備份工作表。
- 官方販售資料透過固定同源 Pages Function 讀取；狀態未知時不猜測剩餘張數。Google 登入與 Drive 同步只有未啟用的 provider 介面。

## 驗證結果

| 項目 | 結果 |
| --- | --- |
| WithLIVE 實體真實格式 Golden | 99 筆卡片逐筆比對，合計 311 張 |
| WithLIVE 線上真實格式 Golden | 49 筆卡片逐筆比對，合計 183 張 |
| Official Shop 応募詳細 Golden | 17 張申請、12 張當選、8 筆明細、¥14,400 |
| Node 測試 | `node --test tests/*.test.cjs`：95/95 通過 |
| IndexedDB Chromium 驗收 | `node tests/browser-v2.cjs`：29 項通過，涵蓋交易回滾、遷移、備份驗證失敗回復、統計、售票 adapter、跨來源候選、日期隔離、後續匯入保留確認日期及回收桶復原 |
| UI / 安全標頭 Chromium smoke | `node tests/browser-smoke.cjs`：通過，0 個瀏覽器錯誤；含 CSP、五頁籤、零中選申請、回收桶後申請仍可見且重貼判重、日期確認與回收桶顯示、跨分頁衝突、V1 檢視不寫入及首筆寫入前原始備份、Excel/JSON 與無外部請求 |
| 語法檢查 | `app.js`、全部 `.mjs` 及 Pages Function 語法檢查通過；`git diff --check` 通過 |
| 差異格式 | `git diff --check` 通過 |
| 隱私／憑證掃描 | Gitleaks 掃描約 1.27 MB，0 項發現；測試中的序號為明確合成 placeholder |
| 官方 API 即時連線 | 經代理的四個固定 69th endpoint 均 HTTP 200：members 50、places 16、membersecs 3,545、open entmasters 1 筆；回應已套用欄位白名單 |

遷移驗證涵蓋原始 localStorage bytes 保留、備份選擇、交易中斷回滾、重試冪等、損毀／超大資料救援。統計測試涵蓋 `5枚` 與券種分項不重複相加、弱匹配確認前不合併、確認後只計一次及 2020 年活動日期。XLSX / JSON 測試涵蓋未參加篩選、完整回收桶狀態、私人識別碼排除及無效還原不覆寫現有資料。

後續審查修正也有回歸案例：WithLIVE 使用狀態變動後重貼仍命中刪除 tombstone；V1 啟動與檢查不改寫原始位元組，發生第一次明確寫入前先備份去重前原始內容；相同 V1 郵件身分但張數／價格不同的列取得不同遷移 ID；郵件遷移後重貼不重複；活動日期可明確確認並同步至有效券，後續匯入保留使用者確認的日期，新券套用該日期，回收桶中的券不會被間接修改且仍顯示目前活動日期，復原時會採用已確認日期；未變更的同活動券不重寫修改時間；回收券不會隱藏申請歷史，匯入預覽和歷史頁共用有效券來源判斷；遷移、匯入及完整還原會拒絕過期預覽；JSON 備份驗證失敗會嘗試原子化回復還原前資料；零中選申請在歷史頁唯讀顯示；資料管理的新增數不會把已存在申請誤報成新紀錄。FNV-1a 指紋集中在單一 helper，固定測試向量確保既有識別碼不變；匯入預覽不再建立 application 自我參照欄位。Pages Function 使用 Cloudflare Workers 支援的 manual redirect 並明確拒絕 3xx；代理錯誤只回傳固定診斷分類，不輸出上游本文或詳細狀態碼。

Claude Code 對前一候選 `117bd59054b81eaf5233b0fb5fc224e6c641f850` 回報 2 項紅色及 1 項黃色 finding；後續修正回收券隱藏申請歷史與重貼判重錯誤，並將重複的來源代表性判斷集中為共用 helper。另有一項 finding 指出 Official Shop 詳細資料的識別碼從早期候選的內容 ordinal 改為含申込番号的單向指紋；這是為了保留不同申請的同內容明細，早期候選未曾部署，Production 仍為舊版且未修改。此文件記錄本機驗收；PR head 的最新 exact-SHA Claude Code verdict 與 Preview 實測結果記錄於 PR 描述。

## PR Preview 與發佈界線

Cloudflare PR Preview URL 與桌機／手機瀏覽器驗收結果會記錄在該候選的 PR 描述。Preview 的瀏覽器儲存與 Production 網域隔離，因此尚未證明 Production 同源 V1 遷移；正式版本維持 **NO-GO**。不得把本候選合併至 `main` 或部署到 `ticketly48.pages.dev`，直到同源資料遷移與恢復流程完成後續核准。

## 已知限制

- 目前販售來源目錄先配置 `akb48-69th`；新增單曲時需將其固定 endpoint/query 定義加入 catalog 並補測，不需改寫整個 adapter。
- Google OAuth 與 Drive AppData 同步刻意未啟用；目前資料只留在本機瀏覽器。
- 來源識別碼使用可重現的 64-bit FNV 指紋，不是加密保護；完整 JSON 備份仍屬私人資料，請勿公開或轉傳。
- Pages Function 的記憶體速率限制是每個 isolate 的盡力保護，不是全域流量上限；若需抵禦分散式大量請求，應在 Cloudflare 邊緣另外設定全域規則。
- PR Preview 的實際部署連結、手機／桌機檢查與最新 exact-SHA Claude Code verdict 以 PR 描述中的最終驗收紀錄為準；這份文件記錄候選的本機驗證狀態。
