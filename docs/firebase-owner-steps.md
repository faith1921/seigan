# Owner：Firebase Preview 專案設定（一次列出，標示費用）

原則：**不要把任何密碼、Service Account 私鑰貼到聊天室或 repository。** 下列步驟只會產生「公開」的 Web 用戶端設定（apiKey 是公開識別碼）。

| # | 步驟 | 費用 |
|---|---|---|
| 1 | Firebase Console → 建立新專案（例：`seigan48-preview`，**不要**使用正式專案）。Google Analytics 選「不啟用」。 | 免費（Spark） |
| 2 | Build → Authentication → Get started → Sign-in method → 啟用 **Google**，填支援 email。 | 免費 |
| 3 | Authentication → Settings → **Authorized domains** → 新增本 PR 的 Cloudflare Preview 網域（本分支：`firebase-preview.seigan.pages.dev`；每個 commit 的 `<hash>.seigan.pages.dev` 也要列入才能在該網址登入）。每個會用到的 Preview 網域都要列入。 | 免費 |
| 4 | Build → Firestore Database → Create database → **Production mode**（預設拒絕）→ 選地區（建議 `asia-east1` 台灣）。 | 免費額度內免費；**地區選擇不可變更** |
| 5 | Firestore → Rules → 貼上 repo 的 `firestore.rules` 內容 → Publish。（或本機 `npx firebase deploy --only firestore:rules --project <id>`，需 `firebase login`，在你自己的電腦執行。） | 免費 |
| 6 | Firestore → Indexes → Single field → 對集合 `records` 的欄位 `j`、`e`、`ns` 建立「停用索引」豁免（內容見 `firestore.indexes.json`；或 `firebase deploy --only firestore:indexes`）。 | 免費；可降低儲存量 |
| 7 | Project settings → Your apps → 新增 Web app → 複製 `apiKey / authDomain / projectId / appId`，**在 PR 分支**修改 `firebase-config.json`：`"enabled": true` 並填入四個值，commit 到 `firebase-preview` 分支（不要動 main）。 | 免費 |
| 8 | 不需要 Blaze、不需要 Cloud Functions、不需要 Service Account。 | — |

**會產生費用的情況（目前都不需要）**：升級 Blaze（超過 1 GiB 儲存、每日 5 萬讀／2 萬寫／2 萬刪免費額度，或需要 Cloud Functions）。1,000 人 × 2,000 張的儲存量約 2.2 GiB（不含索引），屆時才需要 Blaze，須先經你批准。

設定完成後，Preview 驗收清單見 PR 描述中的「Preview 真實驗證」章節。
