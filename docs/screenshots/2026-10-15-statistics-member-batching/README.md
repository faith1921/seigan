# seigan48 統計中心：成員明細效能驗收截圖

2026-10-15，對應 [PR #50](https://github.com/faith1921/seigan-akb48/pull/50)，僅作視覺驗收。

- **來源**：Chromium 真實瀏覽器截圖；使用當時 main 的 `styles.css`、`src/ui/statistics.mjs` 和 `src/ui/acquisition-stats.mjs`，在獨立本機預覽頁載入。
- **資料**：全部為合成假資料，共 163 筆獨立券紀錄。示範成員有 100 個活動日期，合計 250 張券。
- **行為**：初次展開只產生 24 個日期，其餘 76 天由「顯示更多日期」分批載入。手機模擬視窗寬度 390px，無水平溢出。
- **注意**：不是正式站登入後的截圖；沒有使用任何真實使用者持券資料。

| 桌面版 | 手機版 |
|---|---|
| ![桌面統計中心](./seigan-statistics-desktop.png) | ![手機展開成員](./seigan-statistics-mobile.png) |

| 手機單筆編輯 | 手機顯示更多日期 |
|---|---|
| ![日期部別編輯](./seigan-statistics-mobile-detail.png) | ![顯示更多日期](./seigan-statistics-mobile-more.png) |
