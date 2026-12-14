# Ticketly V2 Design

## Goal and verified starting point

Ticketly V2 is a local-first Traditional Chinese (Taiwan) application for managing AKB48 and other 48 Group ticket applications, owned tickets, attendance history, statistics, imports, and read-only official sales availability. The working baseline is GitHub `main` at `318e2ee5a53dd53a22ff5aff1a28bbc1e2a304b8`; the production page currently serves the V1 email parser. The 25 existing Node security tests pass.

V1 stores Official Shop application rows in `localStorage`. Its rows include application and win quantities, but do not establish payment or attendance. The migration must therefore preserve the source rows and mark payment, ownership, and attendance as unknown where the source cannot establish them. The current CSP denies all connections. The existing 69th Official Shop reference script uses fixed public endpoints and classifies availability from `soldout_flg` and `remaining_few`; all three listed endpoints returned HTTP 200 during initial verification.

## Chosen approach

Keep the static Pages deployment and existing dependency-free V1 parser/XLSX safety code as a compatibility layer. Add a separate native ES module V2 application with domain, parser, persistence, service, adapter, and UI boundaries. Use browser IndexedDB for canonical records; do not delete or rewrite the V1 localStorage key. Keep all ticket data and statistics in the browser. Use a same-origin Pages Function only for the explicitly allowed, read-only Official Shop endpoints, since the existing CSP and browser cross-origin rules preclude a direct external request.

Alternatives considered:

1. Extending `app.js` in place would keep the initial diff small but would add multiple domains and storage transitions to the current single-file UI and complicate V1 safety review.
2. A separate modular V2 shell around the existing static site preserves the V1 parser and rescue path while allowing independently tested services. This is the selected approach.
3. A new framework or remote application backend would introduce dependencies and move private ticket data away from the user's browser without a requirement for either.

## Data and source rules

Use stores for events, members, ticket lots, applications, participation, import batches, source links, deleted records, and settings. Domain records use stable source identifiers when present and generated IDs otherwise. Do not use date + member + part as a unique key. Preserve source detail, including ticket composition categories, without adding composition subtotals to a page-level total.

Represent application, winning, owned, attended, and remaining quantities independently. Unknown values remain unknown. Dates alone never imply attendance. WithLIVE `利用済み` / `参加済` can confirm attended ticket quantity. Official Shop wins do not imply payment. Cross-source matches based on weak attributes remain user-confirmable candidates; confirmed links are retained for deduplicated statistics. A soft-deleted source fingerprint is a tombstone that prevents a reimport from restoring a deleted lot.

Every import follows detect → parse → normalize → validate → match → preview → explicit confirm → one IndexedDB transaction. Parsing failures, missing years, quantity discrepancies, duplicates, and candidate links are visible before writing. Synthetic fixtures contain no real ticket serials. Serial values are not stored, logged, backed up, or transmitted.

## Persistence and migration

Create schema version 1 with native IndexedDB. Each write service checks the database revision inside its read/write transaction and increments it in the same transaction. BroadcastChannel announces committed revisions so other tabs reload; stale writes fail without replacing newer records.

V1 migration validates the original localStorage payload and treats its original bytes as the rollback snapshot; it does not copy the full payload into another quota-limited key. It writes converted data and the migration marker atomically, then reads back and reconciles row and quantity counts. The original V1 keys remain available after success. A retry is idempotent and never merges over an already completed migration. Corrupt, oversized, or unsupported input leaves the original data untouched and surfaces a rescue path.

## UI and exports

Provide five tabs: 我的日程、歷史履歷、統計、販售情報、資料管理. Use the existing lightweight visual direction and native accessible controls. All user-facing copy is Traditional Chinese (Taiwan); Japanese event and member names remain unchanged. Use locally rendered SVG for date-based charts. Ticket editing, soft deletion, and restore go through services.

The daily XLSX uses the existing daily/part layout and includes only confirmed-date, owned, not-yet-attended ticket quantities. It excludes attended/used, zero-win, cancelled, undated, and serial data. A separate versioned JSON backup contains the full local history and soft-delete state and can be restored through preview. Existing XLSX, TXT, and JSON rescue imports remain available.

Expose `AuthProvider` and `SyncProvider` interfaces with only functional `LocalOnlyProvider` and `LocalSyncProvider` implementations. Do not show a fake Google sign-in action.

## Official sales adapter

The browser calls a same-origin read-only adapter. The Pages Function maps a supported event slug and fixed resource name to `https://api-official-cd.akb48.co.jp/api/events/<slug>/<resource>`; it accepts no arbitrary host, URL, or query string. The current adapter contract covers members, member sections, places with sections, and open entry masters. It validates shape, uses a timeout and public caching, applies a small per-isolate request limit, and returns explicit freshness/error state. It never writes personal records. Unknown/missing fields map to `unknown`; no exact remaining count is fabricated.

Cloudflare Pages uses file-based Function routing. Preserve existing security headers and change `connect-src` only from `'none'` to `'self'` for the same-origin read-only route. See [Pages Functions routing](https://developers.cloudflare.com/pages/functions/routing/) and [IndexedDB usage](https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API/Using_IndexedDB).

## Validation and release boundary

Retain all V1 tests. Add synthetic tests for each Official Shop and WithLIVE format, quantity and status boundaries, import preview/cancel, deduplication, soft delete/restore, migration rollback and idempotency, JSON round-trip, XLSX filtering, statistics, IndexedDB transactions, CSP, and the sales proxy allowlist. Use the connected Chromium browser against the local candidate for schedule, history, statistics, edit/delete/restore, import, backup, and sales UI checks at desktop and mobile sizes. Review the exact candidate SHA with Claude Code in read-only mode if the CLI is available.

Do not deploy to the production Pages project. A PR preview can be an acceptance candidate, but browser storage is origin-scoped; the existing production `localStorage` can only be migrated by a later release on that same origin. Keep production GO at NO-GO until migration/restore, dedupe, and same-origin production compatibility have been verified.

