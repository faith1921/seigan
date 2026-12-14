# Ticketly 安全回歸驗收（2026-10-13）

## 範圍

- GitHub `faith1921/ticketly-akb48` 的純靜態前端 `index.html`、`app.js`、`styles.css`
- Cloudflare Pages `_headers` 的既有 CSP 與安全標頭
- 使用者貼上的抽選郵件、瀏覽器本機資料、Excel 備份匯入匯出
- 只用合成郵件、全新瀏覽器 Profile 與測試 ZIP；沒有碰正式使用者的資料

## 發現與修正

| 類別 | 問題 | 修正 |
| --- | --- | --- |
| 隱私 P2 | 清除全部紀錄時，舊版 `ticketly-lite-v1-before-v05-reconcile` 可能留在 localStorage | 清除主紀錄與舊版備份；即使只剩備份也可清除 |
| 資料完整性 P2 | 郵件當選張數、金額不一致或部分商品解析失敗仍會寫入本機紀錄 | 解析有警告時整封拒絕加入，保留輸入文字；數量與小計先驗證 |
| 匯入校驗 P2 | Excel ZIP 有解壓容量限制，卻沒有對解壓後內容核對 CRC | 對讀取的 XML 工作表執行 CRC32 驗證 |
| 記憶體與 DoS | 郵件 NFKC 正規化前未限制原始輸入大小 | 先限制原始輸入長度，再進行正規化 |

## 驗證結果

- `node --check app.js`：PASS
- `node --test tests/security.test.cjs`：**9/9 PASS**
- 合成 3 組申込番号、23 筆商品、35 張／¥42,000：PASS
- 郵件張數不一致拒絕儲存，紀錄不變：PASS
- HTML 注入顯示跳脫；真實 Chromium 中未執行：PASS
- 清除主資料與歷史備份：PASS
- XLSX 匯出格式與資料：PASS
- 損毀 ZIP CRC、XML DOCTYPE／ENTITY、超額解壓：阻擋成功
- 160 次固定種子的 ZIP 位元變異：解析器不中斷、受損資料依驗證結果拒絕
- 無效活動日期的 Excel：拒絕匯入，原紀錄不被覆蓋
- 隔離 Chromium，配 CSP 的真實網頁互動：PASS；未觀察到第三方網路請求

## 已知限制

這份結果**不是 100% 安全保證，也不是完整滲透測試**。未涵蓋所有行動瀏覽器版本、Safari/WebKit 全版本、大規模模糊測試、惡意瀏覽器擴充功能與供應鏈／GitHub 帳戶遭入侵。

Excel 備份內仍含抽選申込番号，使用者應自行妥善保管。清除瀏覽器資料會失去未備份的紀錄。

每次調整解析器、匯入格式、HTML 輸出或 CSP，請重新執行安全測試。
