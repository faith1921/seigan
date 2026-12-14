# Ticketly Pink Dream Edition UI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build and publish an interactive Pink Dream Edition preview on an isolated UI branch, then pause for the Owner’s visual approval.

**Architecture:** Keep the current native-module app and API adapter. Add a pure sales view-model for date/place/product/member grouping, stable sorting, filtering, and status totals; render accessible nested accordions in the sales view with lazy child content; apply shared CSS tokens and responsive shell styles to all existing views. Design review is an explicit Owner gate.

**Tech Stack:** Native JavaScript ES modules, CSS, Node’s built-in test runner, existing Chromium smoke harness, Playwright MCP.

**Spec:** `docs/superpowers/specs/2026-10-14-ticketly-pink-dream-ui-design.md`

## Global Constraints

- Keep the existing API catalog, same-origin requests, availability classification, and no-invented-quantity rule.
- Do not change IndexedDB, parsers, migration algorithms, statistics definitions, API contracts, CSP, or Trusted Types.
- Do not add a UI framework, dependency, external icon CDN, or network request.
- Keep member and part rendering lazy and bounded under the 15,000-row API limit.
- Preserve V2 editing, import, export, migration, delete, and restore flows.

## Review Focus

- Unknown or malformed official flags remain unknown in every summary and filter.
- Duplicate member names and different `privilege` categories never collapse into the same group.
- Numeric part sorting keeps part 10 after part 9, and sorting never moves a row across dates or venues.
- Filters clear incompatible expanded state and produce a useful no-results state.
- Large result sets do not create part-detail DOM until the matching member opens.

---

### Task 1: Pure sales view model

**Files:** Create `src/ui/sales-model.mjs`; modify `tests/sales.test.cjs`.

**Interfaces:** `buildSalesGroups(rows, filters, sortMode)` returns date/place groups with separate product groups and members; `summarizeSalesRows(rows)` returns only status counts; `getSalesFilterOptions(rows)` returns unique dates, venues, and parts.

- [x] Add tests for date/place/product/member separation, status totals, multi-field filters, stable sorting, numeric part order, and absent quantities.
- [x] Run `node --test tests/sales.test.cjs` and verify the new cases fail because the view-model is missing.
- [x] Implement the pure helpers without mutating input rows.
- [x] Run the focused tests and confirm all cases pass.

### Task 2: Lazy nested sales view

**Files:** Modify `src/ui/sales.mjs`, `src/sales/adapter.mjs`, `tests/browser-smoke.cjs`.

**Interfaces:** `createSalesView(root, { loadSnapshot })` keeps its current public shape; its returned `ensureLoaded`, `refresh`, and `getSnapshot` methods stay compatible.

- [x] Add failing browser assertions for summary totals, date and member accordions, product labels, sorting, filters, retry, and lazily rendered part rows.
- [x] Run the smoke test to verify those behavior checks fail against the flat list.
- [x] Implement collapsed date groups, collapsed member rows, product-category separation, batch loading, active filter chips, sort select, and empty/error states.
- [x] Run the focused Chromium smoke test and confirm the new assertions pass.

### Task 3: Global design system and navigation

**Files:** Modify `index.html`, `styles.css`.

- [x] Add local SVG tab icons, a desktop horizontal tab bar, and a fixed mobile tab bar with safe-area spacing.
- [x] Define the Pink Dream tokens, card/control states, reduced-motion behavior, and responsive desktop/tablet/mobile breakpoints.
- [x] Preserve the current tab roles, labels, keyboard behavior, and hidden panels.

### Task 4: Unify the four non-sales pages

**Files:** Modify `src/ui/schedule.mjs`, `src/ui/history.mjs`, `src/ui/statistics.mjs`, `src/ui/data-management.mjs`, and `styles.css`.

- [x] Group schedule content by date and make event/ticket details compact and collapsible.
- [x] Make history records collapsible while keeping search, edit, delete confirmation, recycle, and restore actions accessible.
- [x] Restyle statistics summaries, charts, filters, and tables without changing the statistics service.
- [x] Collapse data-management sections while retaining the existing warnings and confirmation flows; distinguish destructive controls from ordinary actions.

### Task 5: Design iteration preview handoff

**Files:** Modify tests as needed; save browser screenshots under `artifacts/pink-dream/`.

- [ ] Run only the focused unit and browser smoke checks needed to establish UI functionality and safe existing data operations.
- [ ] Verify the required responsive widths in Playwright MCP; exercise API success, nested expansion, all/collapse, sorting, filters, empty results, failure/retry, and large data.
- [ ] Save real rendered desktop 1440px, mobile 390px, collapsed sales, expanded sales detail, and statistics screenshots.
- [ ] Push the UI branch and create a PR targeting `codex/ticketly-v2`; capture the Cloudflare Preview URL without merging or deploying Production.
- [ ] Deliver the Preview URL, screenshots, commit, and UI PR to the Owner, then stop for visual approval.

### Task 6: Final review (Owner gate)

- Start only after the Owner explicitly says **「版型定稿，開始最終審查」**.
- [ ] Run the full required test suite and complete desktop/mobile browser acceptance.
- [ ] Ask VPS Claude Code for an independent, read-only review of the exact candidate SHA; repair P0/P1 and necessary P2 findings.
- [ ] Re-run validation, confirm the final exact SHA, and update the UI PR. Never merge `main` or deploy Production.
