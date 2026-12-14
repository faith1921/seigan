# seigan48 Firebase 資料架構（Preview 階段）

標記：**MEASURED** = `tools/measure-granularity.mjs` 以真實匯入管線量測；**MODELED** = `tools/cost-model.mjs` 算術推算；**DOC** = 官方文件陳述；**UNKNOWN** = 找不到官方依據；**NOT VERIFIED** = 尚未在真實環境執行。

## 1. 對抗式審查結論（對 6761d89 的自我審查）

6761d89 選了「head + 日桶」。重新審查後**撤回**，改為「每筆業務紀錄一份文件 + 官方快取 + 增量監聽」。理由：

1. 我先前的成本表把標準模型寫成「每次開啟 `getDocs` 全量讀取」，那是稻草人；官方持久快取＋`onSnapshot` 不是那樣。已改寫模型，並把官方沒說明的行為標為 UNKNOWN 區間（A-lo / A-hi）。
2. 修正後，每日讀取量三種設計都遠低於免費額度（見 §3）；日桶只在「首次上傳／整批修改的寫入次數」勝出（C 比 B 少約 37 倍），這是一次性成本，不值得換來下列常駐複雜度：
   - 自製 head 版本表與 `lastSeen` 比對（正是「自製增量協定」）。
   - head 與桶必須同一個 batch 原子寫入；head 是所有編輯的熱點文件。
   - 同日同桶並行修改的競爭面比單筆紀錄大。
   - **Security Rules 沒有迴圈**：桶內多筆紀錄無法逐筆驗證，每筆紀錄文件則可完整驗證欄位與所有權。
   - 桶內動態欄位名（`r.<id>.*`）會產生大量自動單欄索引項，且動態欄位名無法以萬用字元做索引豁免（UNKNOWN）；每筆一份文件只需對 `j` 字串欄位做一次豁免。
   - 之後資料結構改版遷移成本更高。
3. 沒有找到官方文件明載「單一文件每秒 1 次寫入」上限；best-practices 頁面說明依工作負載而定、需負載測試。因此不以此做論點，但 head 熱點文件的風險仍列為 UNKNOWN。

## 2. 最終架構

- **Auth**：Firebase Authentication 官方模組化 SDK（Google 登入、`onAuthStateChanged`、持久化登入、Token 自動更新、`signOut`）。移除自製 OAuth／Session／HMAC／D1。
- **雲端**：Cloud Firestore，`users/{uid}/records/{ns:encodedKey}`，一筆業務紀錄一份文件。文件欄位：`ns, e(編碼後鍵), j(canonical JSON 字串), rev(整數), del(布林，墓碑), ua(伺服器時間，規則強制為 request.time), v(結構版本)`。
- **官方功能**：`initializeFirestore(... persistentLocalCache({tabManager: persistentMultipleTabManager()}))`（離線快取、離線寫入佇列、多分頁）、`onSnapshot`＋`docChanges()`（增量變更）、`writeBatch`、`runTransaction`（轉券等高風險、需連線）、`getCountFromServer`（對帳）。
- **權威資料來源**：IndexedDB 仍是 UI 的唯一讀取來源與業務邏輯來源（既有 transact()/統計/匯入全部不改）。Firestore 是跨裝置的權威「共享真相」；兩者之間只有一個薄轉換層（`src/cloud/codec.mjs`：explode／implode／驗證）。方向固定：本機提交 → Firestore 寫入（由 SDK 佇列重試）；Firestore 快照（非本機待寫）→ implode 回 IndexedDB。**不另設 outbox、CAS、版本向量、輪詢。**
- **為何不直接取消 IndexedDB**：整個統計、匯入、轉券、日程、回收桶、備份皆以同步 `transact()` 與 9 個 store 為前提；改用 Firestore 快取作唯一來源等於重寫資料層與全部測試（違反「不重寫整站」）。快取不足之處：無法做跨 store 交易式讀取與既有的 `databaseRevision` 樂觀鎖。
- **增量**：監聽 `where('ua','>',cursor)`（cursor＝本機已套用的最大 `ua`，存在 IndexedDB settings 的本機專用鍵）。首次裝置 cursor 為空 → 完整下載；之後只收到變動。每次工作階段以 `getCountFromServer`（每 1000 個索引項 1 次讀取）對帳筆數，不符則完整重抓。
- **刪除**＝墓碑（`del:true`），規則禁止實體刪除，因此舊裝置無法復活：規則要求 `rev` 嚴格遞增（或內容完全相同的冪等重送），舊裝置的過期寫入被伺服器拒絕。
- **衝突**：（Owner 決定，見 §10）一律以雲端為準，不保留衝突清單；原設計是被覆蓋的本機版本寫入本機專用清單並提示，現已停用。
- **高風險操作**（轉券、撤銷、WithLIVE 確認）：`runTransaction`，需連線；離線時 UI 禁用並說明，不假稱成功。機制：交易讀取相關票券文件並比對本機已知 `rev`，交易中同時「觸碰」（rev+1）來源與目的票券，使並行轉券必定有一方因爭用而重試／中止。

## 3. 成本比較（MODELED；2,000 張、10 次開啟/天）

價格：Firestore Standard 預設費率（讀 US$0.03/10 萬、寫 US$0.09/10 萬；免費 5 萬讀／2 萬寫／日）。
- **A-lo**（每筆一份文件＋官方快取，恢復監聽不重讀）：100 人 1,800 讀/日；1,000 人 18,000 讀/日。
- **A-hi**（UNKNOWN 最壞：每個工作階段都重讀全部）：100 人 1.8M 讀/日 ≈ US$16/月。
- **B（採用）**：100 人 3,800 讀/日；1,000 人 38,000 讀/日（76% 免費額度）、14,000 寫/日（70%）。
- **C**（日桶）：100 人 1,300 讀；1,000 人 13,000 讀。

首次登入（每人）：B 4,520 讀＋4,520 寫（2,000 張）、13,340（5,000 張＝免費寫入額度的 67%）；C 123／303。修改 100 張：B 270 寫；C 11 寫。儲存：1,000 人×2,000 張 payload ≈ 2.2 GiB（索引另計，UNKNOWN），超過 1 GiB 免費額度部分約 US$0.15/GiB-月。

結論：10～100 人完全在 Spark 免費額度；1,000 人×2,000 張讀寫仍在免費額度內，但儲存會超過 1 GiB，需要 Blaze（**需 Owner 批准**），預估超額費用每月美金個位數。

**UNKNOWN（官方文件無明確說明，不可憑印象補）**：全新頁面載入重新掛上監聽是否沿用 resume token 而不重複計費；本機快取命中是否計費；待送出寫入在瀏覽器重啟後是否保留（文件只說離線寫入會排隊同步）。因此架構不依賴這些行為：IndexedDB 保存完整資料、cursor 與對帳以 `count()` 驗證；送出前的安全網為啟動時「本機與已確認雜湊不一致的紀錄重新送出」。

## 4. 自製與官方的分界

| 官方 SDK 處理 | seigan48 自訂（不可避免） |
|---|---|
| OAuth／登入狀態／Token 更新／登出 | 匯入解析與穩定內容雜湊 ID、去重 |
| 離線快取、離線寫入佇列、重新連線 | WithLIVE 核對與確認、券數計算 |
| 變更通知（onSnapshot／docChanges） | 轉券／撤銷／回收桶業務規則 |
| 交易、批次寫入 | explode／implode 薄轉換層（IndexedDB ↔ 文件） |
| 規則評估、帳號隔離 | Security Rules 本身、rev 衝突策略、首次登入備份與遷移 UI |

## 5. 被移除／不帶入的自製程式

此分支從 main 建立，**從未包含** PR #51（自製 OAuth callback、HMAC session cookie、D1 migrations、`/api/auth/*`）與 PR #35（outbox、CAS、merge、polling、transport、D1 sync handlers）。它們不會合併。僅挑出 PR #35 的 `codec.mjs`（153 行，純函式）作為轉換層。

## 6. 登出所有裝置

Web SDK 的 `signOut()` 只登出本裝置。免費、無 Cloud Functions 的做法：`users/{uid}/meta/security.revokedBefore`（整數秒）；規則要求 `request.auth.token.auth_time >= revokedBefore`。執行「登出所有裝置」須先重新驗證（取得新 `auth_time`），再寫入 `revokedBefore`（規則限制不得大於自己的 `auth_time`、不得倒退）。限制（誠實揭露）：已開啟的監聽串流到 Token 更新前可能仍持續（ID Token 有效 1 小時）；已快取在被撤銷裝置上的資料不會被遠端清除；規則每次評估多 1 次 `get()` 讀取。`auth_time` 在 Token 更新後是否維持不變：**NOT VERIFIED，需真實 Firebase Preview 測試**。這不是 Admin SDK 的 `revokeRefreshTokens`；若 Owner 之後要求真正撤銷 refresh token，需要 Blaze + Cloud Functions。

## 7. 現成方案調查（2026-10-15，依 GitHub／官方文件頁面）

| 候選 | 授權／狀態 | 結論 |
|---|---|---|
| firebase/quickstart-js | Apache-2.0；有 Google 登入 popup／redirect 範例，頁面未見離線持久化與 Rules 範例 | 採用其官方 Auth 寫法（`GoogleAuthProvider`＋`signInWithPopup`/`signInWithRedirect`）；持久化與 Rules 依官方文件 |
| firebase/firebaseui-web v7 | Apache-2.0，未封存；v7 為重寫版，README 的 Google 按鈕只有 React／Angular／shadcn，Vanilla 需「自備 UI」（`@firebase-oss/ui-core`） | 不採用：沒有原生 JS 現成按鈕，額外依賴與重新美化成本高於 ~15 行官方 SDK 呼叫 |
| RxDB + Firestore 複寫外掛 | RxDB Apache-2.0；外掛使用 `serverTimestamp` 欄位當游標、`_deleted` 軟刪除，要求停用 Firestore 自身離線快取；IndexedDB 儲存是否屬付費外掛頁面未載明（UNKNOWN） | 不整套採用：會取代整個 IndexedDB 資料層（重寫統計／匯入／轉券）。但其設計＝每筆一份文件＋時間戳游標＋墓碑，與本文 §2 一致，佐證撤回 head＋日桶 |

## 8. 實測結果（Firestore Emulator，CI `Firebase rules (emulator)`；不是真實 Firebase）

- Rules 對抗測試 14 項 + 鏡像／雙裝置／離線／衝突／轉券／帳號切換／撤銷／壓力測試 11 項＝25/25 PASS。
- 文件讀寫量（監聽實際送達的文件數；MEASURED，計費單位同為文件）：
  - 2,000 張：首次上傳寫入 2,002 文件；第二台下載套用 ≈0.8–1.2 s；已同步裝置「重新開啟頁面（全新 Firestore 用戶端）」讀取 **0 份文件**；其他裝置改 1 張後送達 **1 份文件**；對帳 `count()` 吻合。
  - 5,000 張：寫入 5,002 文件；下載套用 ≈1.5–2.8 s；重新開啟 0 份文件；單張修改傳播 ≈1.2–1.5 s。
  - 上傳耗時（模擬器、CI 主機）：2,000 張 ≈13 s、5,000 張 ≈37 s（每批 400 文件）。
- 仍為 MODELED／UNKNOWN：真實計費讀取數（含規則 `get()`/`exists()`）、真實網路延遲、快取命中是否計費、auth_time 於 Token 更新後是否不變。需 Owner 提供 Preview 專案後，以 Firebase Console 用量頁驗證。

## 9. Adversarial review round 2 — findings fixed (Emulator PASS, 28/28)

| # | Finding | Fix |
|---|---------|-----|
| 1 | Offline edits to one record twice could reuse the same `rev` | One in-flight write per document; the ack triggers the next flush; `rev = acked+1` only |
| 2 | Transfer tombstones were refused (no lock) | Rules: a `transfers` doc with `del:true` carries no `src`, needs no lock (rules test) |
| 3 | One refused record reverted its neighbours | Retry per unit; only a unit refused on its own is reconciled; a refusal for any non-transfer never deletes local data |
| 4 | Many transfer sources in one batch exceed the rules' access limit | One lock group per batch, ≤5 transfers per lock, byte-bounded batches (test with 12 sources) |
| 6 | `Promise.race` wait inside the serial queue | Removed; commits are never awaited in the queue |
| 7 | Non-leader tabs could adopt/persist state or pass transfer preflight | Adoption and mirror run only in the Web-Locks leader; followers refuse `assertTransferSafe`; BroadcastChannel `kick`/`applied` |
| 8 | Restore/reset wiped the `cloud:v1` bookkeeping | Both keep the row; the change then propagates as ordinary edits/tombstones |
| 9 | Backup was implicit; "not now" left an SDK cache | Explicit confirm before download; "not now" signs out, clears the SDK cache, reloads |
| 10 | Dead listener / unretried apply | Listener restarts on error and on token refresh; apply retried with back-off; own echoes ignored |
| 11 | Count audit not wired | Runs once per session after the first server snapshot; mismatch re-reads once |
| 12 | `connect-src https://*.googleapis.com` too broad | firestore / identitytoolkit / securetoken / www only. `frame-src` should be pinned to `<projectId>.firebaseapp.com` once the project exists |
| 13 | Lone surrogates, locale ordering, sign-out timeout | Unencodable keys counted as `unsyncable`; code-unit ordering; 120 s timeout; cache-clear failure is reported |
| new | A local commit made while a remote apply was running never triggered a flush | The commit hook no longer ignores commits during apply (found by the new emulator test) |

Known limits (unchanged, documented): rules cannot validate the contents of `j`; no per-user quota; the transfer lock protects a single source id, not cross-source invariants; the Trusted Types regex for Google's second-stage scripts is a guess until a real-Firebase Preview run (NOT VERIFIED).

## 10. Owner decisions after the first real-Firebase Preview round (supersede earlier text above)

These were explicit instructions from the Owner after testing on the Preview (`seigan48-preview`). Each one **removes a safety net** that §2/§9 describe; a reviewer should weigh them knowingly.

| # | Decision | Effect in code | Risk the reviewer should judge |
|---|----------|----------------|--------------------------------|
| 1 | First sync on a device asks nothing | `controller.mjs`: cloud empty → `upload`; device empty → `replace-local`; both have data → `merge` (cloud wins). No adoption dialog, **no automatic JSON backup download** | A device whose local edits differ from the cloud loses them silently (no conflict list, no backup) |
| 2 | "Cloud empty" means no **live** documents | `mirror.inspect()` counts non-tombstone docs; `adopt('upload')` tolerates tombstones (`keepLocal`: old tombstones record the rev but never delete local data) | A cleared cloud accepts the next device's local data as the new truth |
| 3 | No conflict list | `applyRemote` still computes `stash(...)` but `conflicts` is always saved as `[]`; menu item and dialog removed | Rule refusals / lost edits are no longer inspectable |
| 4 | No mass-delete guard | Removed `heldDeletes`, `allowMassDelete`, the `held` phase and its dialog | Any wipe of the local DB (bug, browser data clear, restore) propagates as tombstones to the cloud and **every device**. Soft recovery only via the user's own JSON backups; Firestore PITR is not enabled |
| 5 | Reset while signed in: one dialog, stay signed in, clears local **and cloud** | `beforeDestructive` returns `'synced-clear'`; `data-management.mjs` clears locally then `afterClear()` flushes tombstones. Signed out: same in-page dialog (no native `confirm`) | Intended destructive behaviour; the earlier "detach on reset" design (§9 row 8 and the detach tests) is gone |
| 6 | Restore: one press of 確認完整還原, no dialog, stays signed in | `import.mjs` no longer calls `beforeDestructive`; the restored data syncs as ordinary edits | An old backup replaces the cloud copy on every device |
| 7 | Account UI: only the email and a status word; 🌟 avatar, no Google name/photo; no explanatory notes | `account-menu.mjs`, `controller.mjs` dialogs trimmed to one line | Google still returns name/photo to Firebase Auth; the page just never shows or stores them |
| 8 | Page hidden until data is ready; no flash of the login button for an already-signed-in device | `styles.css` (`html:not([data-app-ready]) .app-layout`), `account-pending` class while the session is restored (≤6 s) | If init fails the layout stays hidden except the error message |
| 9 | Paced uploads | `MAX_BATCH` 400→100, `PLAIN_BATCHES_PER_FLUSH`=2; no screen rebuild after an upload-only adoption | Total upload time is longer; the user-perceived freeze cause is **not verified** (own code stalls ≤55 ms in a 700-record stub benchmark, so the SDK's cache writes are the suspect) |

### What was verified, by category
- **Emulator PASS** (CI `Firebase rules (emulator)`): rules + mirror, 32 tests, including tombstone-only cloud upload and a clear syncing as tombstones.
- **Local Chromium PASS** (synthetic data): account UI, smoke, ui, matrix, reconcile. Node 363 tests.
- **Real Firebase, observed by the Owner on Preview**: Google popup login, upload from the first device, download to an empty phone, hashed long ids (venues), single-dialog clear, one-press restore, ⭐ avatar.
- **NOT VERIFIED**: second-device cross sync after the latest changes, "sign out everywhere" (`auth_time` constancy), real read/write billing, persistent-cache/pending-writes after restart, Safari (popup / COOP), the no-login-flash behaviour, upload smoothness with the paced batches.
- **Known incident**: earlier build overwrote the Owner's real cloud data with tombstones when a wiped device synced (before the detach/guard work, now removed again by Owner decision). Test with synthetic tickets only.

### Independent review of db142e7 (NO-GO) — fixes
| Finding | Fix | Evidence |
|---|---|---|
| Daily sync kept the local edit when both sides changed (contradicted "cloud wins") | `applyRemote`: a dirty local record that differs from the remote one is replaced by the remote version | Emulator: two-device offline edit now asserts both devices end on the cloud version |
| P0 cross-account: account B inherited account A's local tickets and could upload them | Device remembers the last account (`cloud:last-uid`, local-only, written on sign-out and every start). `chooseAdoption()`: another account → `replace-local`, never upload/merge | Unit test (choices) + emulator test (B gets nothing from A, A's cloud untouched). Consequence: A's un-synced edits are not carried to B |
| P1 `becomeLeader` returned the Web Locks promise, which only resolves when the lock is released, so the auth queue could deadlock | Promise is no longer awaited | Code review only; no automated test (needs a real browser with two auth events) |
| P1 sign-out dropped un-sent edits | `detachDevice()` flushes and waits ≤8 s; if edits are still pending (offline) it asks once before signing out | No automated test of the offline branch (NOT VERIFIED) |
| P2 "sign out everywhere" asked a second confirmation | It calls `detachDevice()` directly after revoking | Code review only |
| P3 stale screenshots still tracked | Deleted | — |

### Second independent review (of 2111548) — fixes
| Finding | Fix | Evidence |
|---|---|---|
| P0 reset / restore wiped `cloud:last-uid`, so account B could inherit account A's tickets after "A signs out → restore A's backup → B signs in" | Reset and restore keep both `cloud:v1` and `cloud:last-uid`; the marker is a control setting (never exported, never imported; old backups lacking it are fine) | `tests/last-uid-preservation.test.cjs` (3 tests; verified to fail without the fix): reset keeps it, export excludes it, restore of a backup without it keeps it, B is still `replace-local` afterwards |
| P1 sign-out from a follower tab skipped the pending-edit wait | Follower asks the leader over BroadcastChannel (`drain` → `drained`, ≤12 s) and asks once if edits are still unsent; no leader answering = nothing mirrored | **No automated test** (needs two real tabs): NOT VERIFIED |
| P2 "sign out everywhere" could show a second prompt and be cancelled | `detachDevice({force:true})` after the confirmed re-authentication: drains, never asks again. Edits that still cannot be uploaded (offline) are lost, but re-authentication already required the network | Code review only |

### Third independent review (of fd96e1f) — fixes
| Finding | Fix | Evidence |
|---|---|---|
| P1 unanswered leader / no BroadcastChannel counted as "0 pending" | `askLeaderToDrain()` returns `{ok:false}` on timeout (30 s), no channel, or a malformed reply; `confirmSynced()` then asks once ("無法確認變更已上傳") | Code review only (needs two real tabs): NOT VERIFIED |
| P1 `pending` ignored work not yet handed to the SDK | New `mirror.drain()`: loops flush → succeeds only when `pending===0` and nothing is queued, after a fresh diff; offline/timeout/not-running/error → `{ok:false}` | `tests/mirror-drain.test.cjs` (stub Firestore, runs locally): 450 records paced over several batches; never-acknowledging cloud; not started; late edit. Note: the 450-record test also passes if the `queuedOps` term is removed, because each loop iteration refreshes `pending` first, so that term is only a guard for lock-group overflow, which no test covers |
| P1 sign-out-everywhere revoked before the leader finished uploading | Order is now: first confirmation → `confirmSynced()` → re-authenticate and revoke → detach. No second prompt after the revocation | Code review only |

Not done: the requested two-tab Chromium test (leader answering, leader silent, offline, >200 pending, follower-initiated sign-out-everywhere). The stub tests cover `drain()` itself; the cross-tab message protocol and the controller flows are untested.

### Fourth independent review (of 76178ad) — fixes
| Finding | Fix | Evidence |
|---|---|---|
| P1-01 drain ok while offline / blocked / listener dead / no server snapshot | `drain()` succeeds only when `pending===0`, nothing queued, `!offline`, a real (non-cache) server snapshot was seen since the listener (re)started, no listener error, phase not `blocked`/`error`. A recovered listener (next server snapshot) clears the failure | `tests/mirror-drain.test.cjs` (stub Firestore, local): offline with zero pending, permission-denied listener (then recovery), no snapshot / cache-only snapshot. Mutation-checked: removing each new condition makes a test fail |
| P1-02 unsyncable local records ignored | `unsyncable > 0` → `{ok:false, reason:'unsyncable', unsyncable:n}` | Test with a lone-surrogate id |
| P2-01 loose reply validation across tabs | `isDrainOk()`: only an object with `ok === true` | Unit test over `"false"`, `1`, `true`, `{ok:'true'}`, etc. |
| P2-02 sign-out-everywhere continued after a failed drain | Product decision: it **stops** with a message (no "sign out anyway"); a plain sign-out still asks once and may proceed after the user accepts the loss | Code review only |
| queuedOps untested | 8 transfers from one source (cap 5 per flush): drain returns ok only after all 8 reached the cloud | Same test file |

Still not done: two-tab Chromium tests (follower sign-out, leader silent/closing, >200 pending across tabs, offline/reconnect, follower-initiated sign-out-everywhere, revocation order), real Firebase two-device / offline restart, iPhone Safari, real billing, and attribution of the occasional `Chromium import × reconcile matrix` CI failure (seen twice, passed on re-run; not reproduced or explained).

## 11. Dual independent review (Claude + Codex) of a24e021 — three P1 and one P2 fixed

Categories: **Emulator PASS** = `tests/rules/*` against the Firestore emulator with the real `firestore.rules` (no stub that accepts every batch). Nothing here was run on real Firebase.

| Finding | Root cause | Fix | Test (fails on a24e021 unless noted) |
|---|---|---|---|
| **P1-A** same-source lock in flight → transfers silently deleted, `drain()` ok | `flushNow` built a second lock batch on the same lock revision while the first was still in flight; the server (correctly) refused it and `reconcileRefused` treated "not on the server" as "roll the transfer back" | One lock batch per lock at a time (`docInflight` also covers lock ids); the deferred transfers count in `queuedOps`, so `drain()` is not ok until they are sent. A refusal rolls a transfer back **only** if the server's lock is already at/after the revision we tried **and** its `last` is not one of our own transfers (an own older batch restored by the SDK after a reload is not a rival). Any other refusal (payload rules, …) keeps the data, marks that exact content `refused` (never resubmitted unchanged), shows phase `error` and makes `drain()` return `{ok:false, reason:'rejected'}` | `transfer-integrity` tests 1–3 fail on a24e021 (root-cause assertion: "lock revision 1 submitted once"); test 4 (restart with an older SDK batch) passes on both and guards the new own-batch recognition |
| **P1-B** owner marker not committed with the data → B's tickets could be merged into A | `adopt()` committed data + `cloud:v1` and only later the controller wrote `cloud:last-uid`; `chooseAdoption` trusted only that marker | `adopt()` writes the marker in the **same IndexedDB transaction** as data and sync state. The owner is `cloud:v1.uid` if present (it is committed with the data), else `cloud:last-uid`. `adopt()` itself refuses `upload`/`merge` for another account's data (`OWNER_MISMATCH`), a running mirror refuses to flush or apply when the database's owner is not its account, and sign-out records the account and detaches in one transaction (`clearState(db, uid)`). Nothing is wiped to hide an inconsistency | `account-isolation` tests (7 fail on the old code) |
| **P1-C** a transfer validated against old holdings was submitted on the newer lock revision | Preflight and commit were not bound: `flushNow` always used `acked lock rev + 1`, so a rival's lock bump learned in between made the stale transfer legal for the rules; `projectTransfers` then skipped it silently | A transfer that never reached the server is **removed atomically (same IndexedDB transaction) when a rival's lock for its source arrives** (or when the server proves the race by refusing it) and the user is told. Edits of acknowledged transfers (reversals) are never dropped: they rebase. `assertTransfersSafe` no longer learns a lock without its transfer entries (they arrive together in one listener snapshot). No extra network request is needed for this check | `transfer-integrity` tests 5 and 7 and the preflight tests fail on a24e021; 6 (no resurrection), 8 (legitimate partial/chained/reversal) and the `UX:` edit test pass on both and guard against regressions; `transfer-fuzz` (seeded random races) passes on both and only adds convergence confidence |
| **P2** WithLIVE reconcile bypassed the transfer preflight | `confirmReconcile` wrote transfers without `assertTransferSafe` | `confirmReconcile(db, preview, decisions, {preflight})`: only when the reconcile **creates transfers**, one batched check for the distinct sources runs **before** the single write transaction (nothing half-applied). Reconciles without transfers are untouched (local, offline) | `tests/withlive-preflight.test.cjs` |

Other changes: `tests/rules/*.test.mjs` run with `--test-concurrency=1` and each file has its own emulator projectId (the two old files shared one and wiped each other's data); `firestore-debug.log` is ignored.

### User-visible behaviour changes (everything else is unchanged)
1. Signed in, a WithLIVE reconcile **that creates transfers** now follows the manual-transfer rules: it needs a connection, a finished sync and the leader tab, and it is refused with the same one-line message otherwise (previously it silently worked offline). Reconciles without transfers: no change.
2. When another device already transferred the same tickets first, the later transfer is removed and a one-line message appears in the page message area ("有 N 筆轉券沒有生效…"). Before, it could be silently accepted by the cloud but not shown, or silently deleted.
3. The account menu shows "有 N 筆資料被雲端拒絕，已保留在這台裝置" instead of "已同步" when the cloud refuses records for a reason other than a lost race.
4. The transfer preflight message for a source that moved elsewhere is "資料同步中，請稍後再試" (no more partial update of the local lock).
No new dialogs, no extra confirmation, no extra reads on ordinary edits (asserted by `UX:` tests: 0 server reads per edit, one write per record, no screen rebuild on the writer).

### Residual risks (unchanged or newly documented)
- A transfer that was never sent is dropped when **any** rival lock bump for its source arrives (including a rival's reversal), even if both would have fitted. A rebase with a balance re-check would need the projection inside the sync layer; not done.
- First-sync `merge` still uploads local-only transfers on the cloud's lock revision (owner decision: cloud wins, no questions); a double-spend there shows as one projected transfer.
- Devices that signed out under builds older than `2111548` have no marker; the first sign-in of another account on such a device cannot be attributed. Preview devices only.
- NOT VERIFIED: real Firebase two-device runs, restart with pending SDK writes (simulated with the emulator only), Safari, real billing, two-tab Chromium protocol tests.

## 12. Targeted fix round after the independent re-verification of 213431a (two items, nothing else changed)

| Finding | Root cause | Fix | Regression tests (Emulator, real rules) |
|---|---|---|---|
| **B.2** overlapping account adoptions could upload the previous account's data (cross-account leak) | `adopt()` judged the owner before reading the local data and `applyRemote(adopting:true)` skipped the owner check; `runAsLeader()` is not awaited by the auth queue and `stopMirror()` released the Web Lock while an older run was still adopting | (1) The owner is judged **on the same read the commit is bound to** (the transaction fails with REVISION_CONFLICT if anything else committed, and the loop reads again): adopting another account's data is only allowed as a full replacement (`OWNER_MISMATCH` otherwise). (2) `runAdoption()` decides again after an `OWNER_MISMATCH` (up to 3 times), so the device takes the new owner's cloud copy instead of failing. (3) A cancelled run (auth generation changed or `stopMirror()` ran) commits nothing: the check is repeated inside the transaction. (4) `stopMirror()` keeps the Web Lock until the previous run has ended (bounded to 5 s; the in-transaction check protects the commit even then). (5) A `start()` that was waiting when `stop()` ran no longer revives the mirror | `account-isolation` B.2 ×4 |
| **A.5** after a restart the device's own older pending lock batch counted as a rival and a legitimate newer transfer was cancelled | `applyRemote` recognised "our own lock echo" only through the in-memory `docInflight` map | A lock is ours when its `last` (`transferKey:contentHash`) is a transfer in this database with identical content **that was never acknowledged or received through the server** (`state.acked`); a rival's entries delivered first are in `acked`, so they do not pass for ours. The same rule is used when the server refuses a batch: a lock taken by an earlier write of ours means "send the rest again on the next revision" (no refusal state, no cancellation). Rival races are unchanged (P1-C stays closed) | `transfer-integrity` A.5 ×2 (own pending batch survives and goes out on revision 2 without re-submitting revision 1; a real rival still wins and the unsent transfer is cancelled) |

User-visible behaviour changes: none for normal use. In the rare restart case (A.5) the user is no longer told that a transfer "did not take effect" when it did. Switching account while the previous sign-in is still adopting now ends with the new account's own cloud data instead of an error or a leak. No dialogs, no manual refresh, no extra reads on ordinary edits.

Still open (recorded, not changed here): the conservative cancellation when a source had enough tickets for both transfers (or a rival *reversal* moved the lock) is kept; a balance re-check that re-sends instead of cancelling is a later optimisation. NOT VERIFIED: the controller's Web Lock sequencing (needs two real tabs and real Firebase Auth), real Firebase, Safari.

## 13. Late callbacks of a stopped mirror (Codex finding on 1bad9bd)

**Finding.** `submit()`'s `wb.commit().then(...)` runs `ackOps()` even after `stop()`; `ackOps()` called `saveState()`, which wrote the old account's `cloud:v1` unconditionally. Sequence: Alice has an unconfirmed batch in the SDK queue → Alice's mirror stops → Bob adopts the browser (replace-local) → Alice's batch is confirmed → Alice's state overwrites Bob's → Alice signs in again and uploads `B-secret` to her cloud. Reproduced (before): owner after the late ack `alice`, Alice's cloud after re-login `['B-secret']`; after the fix: owner `bob`, Alice's cloud `['A1']`.

**Rule now.** Every deferred job belongs to the `start()` it was created in (`lifecycle` token) and checks it where it writes:

| Path | Guard |
|---|---|
| `ackOps`, `rejectBatch`, `reconcileRefused` (commit callbacks queued in `serial`) | token checked when the job runs and again after every `await`; a stopped mirror only clears in-memory in-flight bookkeeping |
| `saveState()` (ack, listener cursor, audit) | `writeStateIfOwner()`: ONE IndexedDB transaction reads the stored sync state and writes only if it still names this account **and** the caller is still alive (a detached device is never re-attached; another account's state is never overwritten); a live mirror that finds a foreign owner stops (`account-changed`) |
| `applyRemote` (listener, retries, reconcile) | `live()` checked at every attempt **and inside the commit transaction**, besides the existing owner check bound to the commit by the revision CAS |
| listener snapshot / error callbacks, retry timers, `listen()` restarts | token captured in `listen()`; late callbacks return |
| `auditOnce()` | token checked after the server count and inside its queued write; no state write, no new listener after `stop()` |
| `flushNow()` | token checked after its local read: nothing is submitted after `stop()` |
| `emit()` | a stopped mirror reports nothing (it cannot overwrite the new account's status) |

The SDK's own queue is untouched: a stopped mirror's batch still reaches the server (it is the old account's data and cloud); the new page-load mirror learns about it through its listener. No write is cancelled, no pending data is cleared, nobody has to sign in again.

Tests: `tests/rules/stale-mirror.test.mjs` (original timing, late ack after sign-out, audit after stop, reject path after stop, `writeStateIfOwner` unit incl. the in-transaction liveness, same-account guard). Layers are redundant on purpose; mutation-checked in combination (helper guard off + call-site guard off ⇒ tests 1, 2, 3 fail). NOT VERIFIED: real Firebase, real two-tab Web Lock sequencing, Safari.
