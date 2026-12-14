# Precise Push Deadline Implementation Plan

> **For agentic workers:** Follow this plan task by task; use the existing branch and keep Production dispatch gates unchanged.

**Goal:** Dispatch already-known official push events at their SQLite `fire_at` deadline while retaining the five-minute recovery poll.

**Architecture:** Keep the current guarded dispatch handler. Add a one-shot timer driven by the next pending official SQLite event, recover it on process startup, and make the recurring poll refresh the published snapshot, dispatch, and recalculate the timer.

**Tech Stack:** Node.js 22, SQLite adapter, CircleCI.

**Global constraints:** Preserve kill switch, dispatch authorization, Pro/Admin checks, preferences, deduplication, and Preview isolation. Never fetch the official API from the push container.

## Tasks

1. Add a SQLite query for the next future, pending, global non-synthetic event and cover ordering, filtering, and empty state.
2. Replace the interval-only scheduler with guarded one-shot deadline scheduling plus the existing five-minute polling cycle; test timer creation, rebuild, and restart recovery.
3. Update production runbook and environment defaults to document five-minute snapshot refresh and timer recovery while retaining all dispatch gates.
4. Run targeted regression, CircleCI's four workflow jobs, then prepare a backed-up, rollbackable Production container update only after the required branch/CI and runtime checks.
