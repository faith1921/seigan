# Scheduled public sales snapshots

Starwish no longer contacts the official shop from visitor traffic. The Cloudflare Pages
`/api/sales/:slug/:resource` Function reads one **public, sanitized snapshot** that is deployed with
the site as `snapshots/akb48-69th.json`, through the Pages `ASSETS` binding. The file is not publicly
routable (the middleware is default-deny), the repository stays private, and no GitHub token is stored
in Cloudflare. 1 or 1,000 visitors therefore do not amplify traffic to the official API.

## Source and schedule

Official notice: https://www.akb48.co.jp/news/detailpage/486379501
The fifth round closes **2026-10-15 at 13:00 JST**; results are **expected around
16:00 JST but may be delayed**. Future rounds are unannounced. These are business
milestones, *not* a guarantee that every API row changes at those times.

The fifth-round result snapshot was already successfully collected on
**2026-10-15 12:28 Taiwan** (04:28 UTC). It contains the post-fifth-round
**413 sold-out sections and 61 low-stock sections**. The owner therefore
**cancelled all nine remaining checks** planned for October 15.

There are now **no scheduled upstream API calls**. The GitHub Actions publisher
has no `schedule` triggers, and the scheduler has no enabled fetch slots.
For defense in depth, the publisher also refuses all official API fetches
on 2026-10-15 Taiwan time, including manually triggered runs. The previously
published public snapshot remains in place; cancelled slots must not
incorrectly mark it stale. A later, separately authorized update may restore
the appropriate manual or limited official publication schedule.

The publisher commits **only** `snapshots/akb48-69th.json` to `main` (the workflow aborts if any other
path is staged); the Cloudflare Git integration then redeploys. If a push races with a newer commit, the publisher fetches current main and
replays the captured snapshot onto it (without rebasing the JSON file). It
refuses to overwrite a newer captured snapshot. If push ultimately fails, the
previously deployed snapshot stays live. The initial snapshot is committed with the change that introduced this
mechanism. A maintainer may run `workflow_dispatch` once for an exceptional official change; site users cannot.

Each successful publisher invocation makes exactly four sequential, bounded,
read-only requests to the allowlisted official API and publishes all four
resources in one Git commit. Any error aborts publication; the previous
snapshot remains intact. No cookies, credentials, or private ticket records
are sent. The snapshot contains public data only. The earlier `sales-snapshots` branch is obsolete and may be deleted.

## Operational safety

- `src/sales/published-proxy.mjs` reads the deployed snapshot asset, never the
  official origin or GitHub. It validates all four resources and only exposes the
  pre-existing read-only allowlisted API.
- Each isolate memoizes the validated snapshot for 120 seconds and keeps serving the last good copy
  (up to 6 hours) if the asset is briefly unreadable.
- Visitor Refresh and background browser revalidations only read the same
  published snapshot. If unavailable, return 503 and keep existing browser
  cached data where possible.
- Data shows its real captured time; updates are *not* real-time. No scheduled scan
  is active. For future sale rounds, verify an official announcement before authorizing new slots.
- To roll back, revert the Pages Function entry point; restoring visitor-driven
  upstream requests is **not advised** without an explicit impact review.
- Confirm after deployment that no Production request causes direct official
  API calls, the publisher ran and updated `snapshots/akb48-69th.json` on `main`,
  plus the two Cloudflare Pages sites return consistent data.

The `entmasters?state=open` response can legitimately be an empty array when
the lottery closes. That represents **no currently open entry rounds**, not
individual lottery wins/losses; the user's lottery outcome must still be
confirmed through the official result channel or email.
