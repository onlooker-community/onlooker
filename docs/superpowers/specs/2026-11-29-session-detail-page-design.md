# Session detail page

Linear: ONL-317. Approved 2026-11-29.

## Problem

Rows on the Sessions page don't link anywhere
(`apps/web/src/components/SessionRow.tsx:154-310` renders a plain `div`). To
see what happened in one session you read it off its row, and you can't step
to the session before or after it. The API has no way to read one session: the
only reader is the paginated `GET /api/sessions`
(`apps/api/src/routes/sessions.ts:238`).

Every number the page needs is already stored per session in
`session_summaries` (`packages/db/src/schema.ts:489-551`): `started_at`,
`ended_at`, `prompts`, `compactions`, `counts_by_prefix`, `counts_by_type`,
`counts_by_project`, `plugins` and `subordinate`. No CLI or schema change is
needed.

The layout follows the "Onlooker × Paper — Session detail, night" mockup
(board D in "Local AI Dev Observability — Style Options.html").

## Decisions

- **One endpoint returns the session and its neighbors.**
  `GET /api/sessions/:machine_id/:session_id` returns
  `{ session, earlier, later }`. The page needs one fetch. The list endpoint
  only pages backward, so reading neighbors from it would need a new reverse
  cursor anyway.
- **A session is addressed by machine and session id together,** matching
  the table's primary key `(machine_id, session_id)`. The route is
  `/sessions/:machineId/:sessionId`.
- **Earlier and Later step through every session the list shows,** spawned
  ones included, in the list's own order: `(started_at, machine_id,
  session_id)`. The two pages can't disagree about what comes next.
- **Not yours and not found are the same 404,** so the endpoint never shows
  whether another user's session exists.
- **Night only.** The web app has one palette (`components/palette.ts`). A day
  theme would be app-wide work, not part of this page.
- **The mockup's plugin names are placeholders.** The page shows whichever
  plugins ran in the session.

### Out of scope

- **"The same plugin also failed earlier today on another machine."** This
  needs a query across one day's sessions, which today happens only in the
  browser (`lib/homeFailures.ts:29`). It's a follow-up.
- **A link to the session that started a spawned one.** The CLI sends only
  the `subordinate` boolean. The parent's id never leaves the machine
  (`apps/cli/src/eventlog.ts:449-456`).

## API

### Query

`getSessionSummary(db, userId, machineId, sessionId)` in
`apps/api/src/db/session-summaries.ts` returns
`{ session: SessionSummaryRow, earlier: SessionRef | null, later: SessionRef | null }`,
or `null` when no row matches `user_id`, `machine_id` and `session_id`.

- **The row** is read with the same columns and the same mapping as
  `listSessionSummaries`. The mapping moves into one shared function that both
  call, so the two readers can't drift. That covers the `?? "{}"` defaults and
  the `subordinate` tri-state.
- **The neighbors** are two keyset queries with `LIMIT 1`, scoped to `user_id`:
  - `earlier`: `(started_at, machine_id, session_id) < (?, ?, ?)`, ordered
    `DESC` on all three.
  - `later`: `(started_at, machine_id, session_id) > (?, ?, ?)`, ordered `ASC`
    on all three.
  Both run on `session_summaries_user_started_idx`, as the list does.
- `SessionRef` is `{ machine_id, session_id, started_at, ended_at }`: enough to
  link to a neighbor and label it "Thursday 19 Nov, 11:20 am · 1h 12m".

### Route

`handleGetSession` in `apps/api/src/routes/sessions.ts`, registered in
`apps/api/src/router.ts` beside `GET /api/sessions` with `auth: "session"` and
`cors: "app"`.

- `200` with `{ session, earlier, later }`.
- `404` when the query returns `null`.
- `401` without a session, from the router's auth gate.

Two cases go in `packages/api-contract/src/index.ts`, which runs against both
the API and the mock: "session, no token" (401) beside "sessions, no token",
and "session, unknown" (404 `not_found`) beside "sessions feed, empty".

Both path segments are passed to the query as bound parameters and are never
interpolated. No length or format check is needed beyond what the router's
path matching already enforces, because a value that matches nothing is a 404.

## Web

### Client

`getSession(machineId, sessionId)` in `apps/web/src/api/sessionsApi.ts`. It
adds `SESSION_ENDPOINTS.session(machineId, sessionId)` and `encodeURIComponent`s
each segment. It returns a typed `SessionDetail`
`{ session: SessionSummary, earlier: SessionRef | null, later: SessionRef | null }`.
A 404 rejects with the client's `AuthApiError`, `status === 404`, which the
page checks for to tell "not found" from "failed".

### Route and page

`/sessions/:machineId/:sessionId` in `apps/web/src/App.tsx`, inside the same
authed shell as `/sessions`. The page is `apps/web/src/pages/SessionDetailPage.tsx`.

It is built the way `ProjectDetailPage` is: a `useRead` for the session and one
for `listMachines()` (to name the machine, as `SessionsPage.tsx:117` does),
then the sections below, top to bottom.

1. **Back link** to `/sessions`.
2. **Header line:** weekday, date, start time and machine name, in the mono
   label style. Shows the `Spawned` tag when `subordinate` is `true`.
3. **Findings sentence** (`Lead` and `LeadValue`). For example: "This session
   ran **38 minutes** and took **6 prompts**. Plugins produced output **11
   times**, and **curator failed twice**."
   - A running session (`ended_at` null) says "has been running **N
     minutes**".
   - The output clause is left out when nothing produced output. The failure
     clause is left out when nothing failed.
   - With more than one failing plugin, it names the count of plugins:
     "**2 plugins failed**".
4. **Stat strip** (`StatBand`): duration, prompts, compactions, plugin
   failures. Failures use `danger` when above zero.
5. **Worth a look,** only when something failed. One item per failing plugin,
   "**curator failed twice** in this session", followed by how many times it
   produced output in the same session. There is no cross-session note (see
   Out of scope).
6. **Plugins** (`Panel`): one row per plugin from `pluginTallies`, most active
   first. Each row shows produced output with a count, ran without output, or
   skipped, plus "Failed N×" in red when it failed. A session synced before
   ONL-128 has an empty `counts_by_type`. The panel then says "This session was
   synced before plugin activity was recorded" instead of an empty list.
7. **Events by kind** (`Panel`): one bar per `counts_by_prefix` entry, largest
   first, each width relative to the largest.
8. **Repositories** (`Panel`): one row per `counts_by_project` entry, largest
   first. Each row shows the name (`RepositoryName`, linked to the project's
   page through `lib/projectPath.ts`), its share of the session's events as a
   percentage, and its event count. The panel is hidden when the map is empty.
9. **Earlier / Later:** links to the neighbors, each labeled with its start and
   duration. A missing side renders nothing, and the other side keeps its
   alignment.

Numbers come from the existing helpers (`durationMsOf`, `formatDurationMs`,
`plural` and `pluginTallies`), so the page and the list row can't disagree.

### States

- **Loading:** `Loading`, as on other pages.
- **Not found:** `EmptyState` with "This session isn't in your feed." and a
  link back to Sessions.
- **Failed:** the error message from `describeError`. A failure is never shown
  as an empty page.
- **Machine list failed:** the header shows "one machine" in place of the name.
  The rest of the page renders.

### Sessions list

Each `SessionRow`'s time label becomes a `Link` to its session's page, and
the row keeps its current layout. The link is the time, not the whole row, so
a screen reader's link list reads "2:04 pm" rather than every line of the row.
`SessionsPage` passes the path in as a new `href` prop.

### Mock API and dev data

`apps/web/src/api/mockApi.ts` keeps no sessions, by design: nothing can write
one there, because sync never runs against the browser mock (`:1111-1117`).
So the new endpoint answers as the real API does for an empty store:

- `401` without a session
- `404 not_found` for any session id

Local dev reaches every state through the dev seed instead
(`apps/api/scripts/seed-dev/fixtures.ts`, #323). It already has a running
session, sessions with failures, and a session synced before ONL-128. It gains
`subordinate`, set to `true` on one session so a spawned session's page is
reachable.

## Testing

**API** (`apps/api/src/routes/*.test.ts`, in the existing worker test setup):

- returns the session with both neighbors
- `earlier` is `null` for the first session and `later` is `null` for the last
- breaks ties between sessions with the same `started_at` by `machine_id`,
  then `session_id`, matching the list
- another user's session is a 404, and their sessions are never neighbors
- an unknown id is a 404
- a row written before migrations 0014/0016 maps the same way the list does,
  through the shared mapping
- the two new `packages/api-contract` cases, against the API and the mock

**Web** (component tests beside the existing page tests):

- the findings sentence for finished, running, no-output and multi-failure
  sessions
- the Plugins panel's pre-ONL-128 message
- Repositories is hidden when the map is empty
- Earlier / Later with one side missing
- not found and failed states
- a Sessions row's time links to `/sessions/:machineId/:sessionId`

**Seed:** exactly one seeded session has `subordinate: true`.

## Done when

A Sessions row opens that session's page. The page shows every section above
from real data, and Earlier / Later step through your sessions in time order.
