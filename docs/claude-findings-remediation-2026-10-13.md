# Ticketly Claude 審查問題完整修復（2026-10-13）

範圍：`faith1921/ticketly-akb48`，Cloudflare Pages `ticketly48`。在獨立分支修復，通過回歸測試和 Claude **新版本獨立複審**後才合併正式 `main`。

## Claude 原始問題與處理

| 等級 | 原始問題 | 實作與驗收 |
|---|---|---|
| P2 | Excel 合併悄悄覆蓋既有紀錄 | `mergeKeepExisting` 同鍵保留本機現有資料；統計新增/略過/衝突筆數，有衝突先確認；完整還原才允許取代 |
| P2 | XML 非法控制字元、解析與匯入數值上限不一致 | 解析前清理 XML 1.0 非法字元、匯出時再次清理；`validNumbers` 共用數值約束；回歸測試包含 101 張 × ¥100,000 |
| P3 | 郵件 regex 回溯導致分頁卡死 | 行數與單行長度限制；將跨行 `\s*` 換成橫向空白，三個張數欄位獨立比對；超過 1,000 筆商品立即拒絕 |
| P3 | 郵件儲存失敗後記憶體已被換掉 | `save(next)` 成功後才更新 `records`；失敗保留原資料和郵件輸入 |
| P3 | 分享日程 Excel 內含隱藏的私人備份 | 新增分享用 Excel（只有日程 sheet 1），完整備份另外匯出且提示申込番号；舊版完整備份仍可匯入 |
| P3 | Excel 匯出效能及過寬成員欄 | 預先用 Map 彙總每部別/每成員張數；單日成員 <= 1024、估算儲存格 <= 250,000；超限阻擋 |
| P3 | 本機資料超 50,000 筆被靜默截斷 | `load` 拒絕超限並顯示警告、不覆寫原始資料；合併及郵件入庫也套上限 |
| P3 加固 | Trusted Types、HSTS、textarea 工作階段殘留 | CSP `require-trusted-types-for 'script'` 搭配 `ticketly-ui`、`ticketly-xml` 限定 policy；`_headers` 加 HSTS；textarea 設 `autocomplete="off"` 等提示 |

## 可重現驗收

- `node --check app.js` 與 `node --test tests/security.test.cjs`：16/16 PASS。
- `node tests/browser-smoke.cjs`：隔離 Chromium + 模擬正式 CSP 和 Trusted Types，驗證 35 張、¥42,000、私人備份完整還原、分享檔不含申込番号、合併衝突不覆蓋本機、XSS 轉義、清空紀錄、無外部請求。
- 多次 ZIP 損毀、XML DOCTYPE/ENTITY、解壓上限測試保留。
- 靜態程式與安全標頭仍需於 Cloudflare Pages 正式部署後再次確認。

## 安全與相容性說明

- Trusted Types 在支援的瀏覽器才提供額外保護；非支援瀏覽器仍仰賴既有的 HTML 文字跳脫及嚴格 CSP。
- `autocomplete=off` 是最佳努力，不能保證瀏覽器/作業系統永不保留 textarea 的工作階段快照。
- HSTS 在 `https://ticketly48.pages.dev` 的回應適用；如未來使用自訂網域仍需確認 DNS、TLS 與安全標頭。
- 本專案仍不是完整滲透測試或百分之百安全承諾。需要定期備份，並避免公開分享含訂單編號的完整備份 Excel。

## 第二次 Claude 唯讀複審的新增資料風險修正

- **N1 / N1b：損毀或超限的 localStorage 不再被新郵件覆寫。** `storageLocked` 在載入失敗時阻擋新增／匯入；畫面提供緊急原始資料下載（含私人紀錄，必須妥善保管）；清除全部資料可在鎖定狀態下雙重確認執行。舊版去重前會先備份原始未篩選字串，備份失敗即停止轉換。
- **N2：跨分頁更新。** 儲存前比較目前 raw localStorage 和上次成功讀取的 `storeSnapshot`；不同就拒絕覆寫。收到 `storage` 事件則鎖定分頁並提示重新整理。這不是跨分頁分散式交易（極罕見的同時寫入仍不具備資料庫等級的原子性），但阻擋一般 stale-tab 覆寫。
- **N3：歷史金額與共享字串。** 匯入金額不等於「單價 × 當選張數」的舊紀錄，可經警告確認後**原值還原**，不自動變造金額；數字支援千分位；Excel sharedStrings、無座標的連續儲存格也可解析。
- **N4：備份可還原性。** 有 `sheet2` 時直接讀取備份表，不再解析可能超過 100 欄的日程表。匯出前檢查每個工作表及 ZIP 總大小，阻擋會超出自身匯入容量限制的檔案；明確提示失敗。
- **N5：惡意標題卡住。** 標題字元長度先限 300，須有第 N 部；移除剩餘的歧義空白 regex；單封商品最多 1000 筆。
- **N6：同封郵件重複明細、備份重複鍵。** 直接拒絕重複鍵資料，不再靜默蓋掉；匯入文字加上 NFKC 與不可見雙向控制字元過濾。

## 擴充後驗收

- `node --test tests/security.test.cjs`：**22/22 PASS**，覆蓋 corrupt store rescue、跨分頁修改、50k 上限、合法歷史價差、重複郵件明細與長標題。
- Chromium + 嚴格 CSP / Trusted Types：正常解析 35 張／¥42,000，含 110 成員的日程 Excel 完整還原、舊金額不一致的備份原值還原、101 張 × ¥100,000 大額還原、sharedStrings XML 解析、分享表隱私、XSS 轉義。
- Python 標準庫 `zipfile`、`ElementTree` 檢查分享版和完整備份 XLSX 的 ZIP、[Content_Types]、workbook / relationships 參照全部一致。

### 仍需註明的邊界

- 這是無集中式資料庫的純前端工具；localStorage 不提供真正原子跨分頁交易。若碰到衝突，會停止寫入並要求重新整理，優先保護已有紀錄。
- 非 Chromium 瀏覽器、實際使用 Microsoft Excel 或 Apple Numbers，以及大型真實郵件格式，尚未完整逐版本覆核。資安沒有 100% 保證。

## Release gate 額外修復

- 清除損毀或超限的原始資料時，兩次確認皆明確寫出資料尚未救援與永久刪除的風險，不能再誤報「0 筆」。
- 郵件新增紀錄之前使用與 Excel 還原一致的 `validateBackupRow`，過長申込番号／ID 或其他無法往返的紀錄不會存入。
- 完整 XLSX 匯出之前也以同一函式逐筆驗證。碰到無法保證還原的資料，拒絕輸出並提供原始 JSON 救援下載，避免假成功。
- 支援由救援按鈕下載的 TXT／JSON 重新合併或完整還原，並保留非破壞性衝突檢查。
- 補強 Excel `rPh` 日文拼音文字排除、字串正規化與非法資料型別辨識。
- **Node 安全測試擴充至 25 組**，包含異常長申込番号、失敗備份的救援入口、清除不可讀取資料時的雙重警告；Chromium 仍驗證 CSP／Trusted Types、35 張及 110 成員、分享檔隱私與 Excel 往返。

如任何未來更動碰到本機紀錄或備份，請維持「先驗證可還原，再允許匯出或覆寫」原則。

## 最終驗證與審查限制

- 2026-10-13 目前候選版執行 `node --check app.js` 及 `node --test tests/security.test.cjs`，**25/25 通過**。
- Chromium 使用近似正式 Cloudflare CSP + Trusted Types，已驗證 35 張／¥42,000、XLSX 原始備份往返、TXT 緊急救援還原、110 成員 Excel 往返、舊金額資料、分享版不含訂單編號、XSS 和無第三方請求。
- Claude Opus 先前三輪審查所找到的阻擋性 P2 均已修正並新增回歸測試。**最終針對修正後 exact SHA 的追加 Claude 複審因 VPS 連線重建，結果未取得，不能宣稱已獲得最終 Claude PASS。**
- 合併後需再次查 `https://ticketly48.pages.dev/` 的 HTML 標題、`app.js` 與正式回應安全標頭，確認 Pages 自動部署成功。
