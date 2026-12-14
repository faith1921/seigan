# 資安稽核修復（2026-10-14）

此檔案不會被公開部署（Pages Function 對 `/docs/*` 回 404）。

| 項目 | 狀態 | 處置 |
| --- | --- | --- |
| F-1 遷移覆蓋 | FIXED | V1 遷移不覆蓋既有活動與成員 |
| F-2 數量解析 | FIXED | `src/utils/integers.mjs` 嚴格整數 |
| F-3 大型備份 | FIXED | 列數預檢、巢狀 32 層、拒絕 `__proto__` |
| F-6 CI | FIXED | Actions 固定 SHA，`main` push 執行 |
| F-7 非公開檔案 | FIXED（本機 Pages 模擬）；Preview/Production NOT VERIFIED | `_routes.json` 只排除精確靜態檔，其餘全交給預設拒絕的 `functions/_middleware.js` |
| Codex P2-1 Tombstone 碰撞 | FIXED | 新 ID `deletion:v2:<encodeURIComponent>`（過長改 SHA-256）；舊 ID 保留並沿用；ID 衝突時中止刪除 |
| Codex P2-2 矛盾備份 | FIXED | 還原前檢查 `deletedAt` 與有效 tombstone 一一對應；拒絕重複有效 tombstone、不合法 `restoredAt`/`status`；tombstone-only 舊資料仍接受；`verified` 也套用同一規則 |
| F-9 清空競態 | FIXED | 交易使用使用者看到的版本號 |
| F-10 成員覆蓋 | VERIFIED SAFE | 遷移已不覆蓋；一般匯入只寫入由正規化名稱決定的同 ID 成員 |
| F-4 偽造 Origin | NOT VERIFIED / ACCEPTED RISK | 無法連線官方站查證規範；不貿然修改 |
| F-5 限流 | ACCEPTED RISK | 建議於 Cloudflare WAF 設 rate limiting rule（Dashboard 設定） |
| F-8 HSTS | VERIFIED SAFE | `pages.dev` 已在預載清單 |
| F-11 XLSX 公式 | VERIFIED SAFE | 全部為 inlineStr，LibreOffice 實測不計算；維持往返相容 |
