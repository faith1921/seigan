# Ticketly Pink Dream Edition UI Design

## Goal

Redesign Ticketly V2 as a polished Japanese idol fan dashboard on desktop and a pink iOS-like app on mobile, while preserving local-first data handling and all V2 behavior.

## Visual system and navigation

- Use a cream white canvas with restrained sakura, peach, and lavender accents; keep body copy dark enough to read comfortably.
- Apply shared tokens for surfaces, borders, shadows, radii, spacing, controls, and status badges. Use CSS decoration only, with reduced-motion support.
- Desktop uses a centered, width-limited dashboard and a horizontal top tab bar. Mobile uses a safe-area-aware fixed bottom tab bar with local inline SVG icons and labels. Tablet layouts transition between the two.
- Keep schedule, history, statistics, sales, and data-management content compact and consistent. Preserve editing, confirmation, export, import, migration, deletion, and restore behavior.

## Sales information

- Preserve the existing catalog, same-origin API adapter, status classification, last-updated time, retry behavior, and no-ticket-count guarantee.
- Show status totals for available, few remaining, sold out, and unknown parts. Never infer a remaining ticket quantity.
- Filter by API date, venue, member name, part, and status. Provide quick status filters and removable active-filter chips. Sort groups stably by date, venue, member, availability priority, or numeric part order.
- Group rows by API date and venue, keep each API `privilege` product category distinct, and group members within that category. Use native accessible `details` accordions, collapsed initially. Render member lists in bounded batches; render part rows only when a member opens and release those rows when it closes.
- Desktop presents the filters beside the results and uses a compact part table. Mobile collapses filters, uses touch-sized controls and status rows, and never places a wide table in the viewport.

## Boundaries and accessibility

- Do not change IndexedDB schema, parser behavior, migration logic, ticket-count statistics, API contracts, privacy behavior, CSP, or Trusted Types.
- Do not add a UI framework, external icon service, or new network request.
- Use semantic buttons, labels, native accordions, clear focus rings, visible status text, and responsive layouts without horizontal overflow.

## Design preview validation

- Add pure unit coverage for sales grouping, summaries, filters, and stable sorting, plus focused browser interaction checks for nested accordions, filter/sort controls, retry, large data sets, and existing data operations.
- Use Playwright MCP at 320, 375, 390, 430, 768, 1024, 1280, 1440, and 1920 CSS pixels for the visual preview.
- Capture real rendered screenshots for desktop, mobile, collapsed sales, expanded member parts, and statistics.
- Push a Cloudflare Pages preview and pause for the Owner’s visual approval. Do not run Claude’s formal review or the full Release Audit until the Owner explicitly says **「版型定稿，開始最終審查」**.
