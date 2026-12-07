# Plugin health pages

Linear: ONL-327. Approved 2026-12-06.

## Problem

Nothing in the web app says whether a plugin is getting better or worse. The
home page's Plugins panel (`apps/web/src/components/HomePluginsPanel.tsx`)
covers 7 days, which is too short for a trend. It also can't show which
sessions a failure came from, or which version each machine runs.

The data is mostly there already:

- **Failures per plugin per session.** `session_summaries.counts_by_type`
  (`packages/db/src/schema.ts:489`) holds per-type counts. The schema's role
  map (`@onlooker-community/schema/event-roles`) sorts each type into output,
  skipped, failed, lifecycle or observed. `pluginTallies`
  (`apps/web/src/lib/pluginActivity.ts`) already turns one session's counts into
  per-plugin tallies.
- **Versions, as a snapshot.** `machine_tokens.inventory` holds each machine's
  current plugin inventory: id, scopes, version, enabled. Sessions don't record
  which version ran, so failures can't be tied to a version. That's the
  follow-up below.
- **Docs.** onlooker.dev serves `/plugins/<name>`
  (`apps/website/src/pages/plugins/[slug].astro`), and a slug is the plugin's
  name.

## Decisions

- **Snapshot versions now; recording the version per session comes later.** The
  pages ship on inventory data. Adding version history later doesn't change
  their layout.
- **Failure rate is the share of sessions that failed.** Of the sessions where
  a plugin ran (it had any non-observed event), it's the share with at least one
  `failed` event from that plugin. A session that failed 40 times counts once.
  This is the only measure that compares fairly across plugins that fire once
  per session and plugins that fire on every prompt.
- **Aggregate on the server.** At several hundred sessions a week, paging
  through `/api/sessions` in the browser for 12 weeks would mean dozens of
  requests per page view. The server reads the window in one indexed query.
  There's no pre-aggregated table: that would need a migration and a backfill,
  and would be a second copy of the data that can drift. It can come later
  without changing the response shape.
- **The server returns counts and the browser does the wording.** Rates,
  trends and the finding sentence are computed in the web app, so the wording
  can change without an API deploy.
- **12 weeks, weekly buckets, in the reader's timezone.** Weeks start Monday,
  local midnight, in the zone the browser sends. That's the same rule
  `homeWindow` and `dayKey` use for days, so this page and the home page agree
  on where a day ends.
- **A week with no sessions is a gap, not 0%.** "Never ran" is a different
  claim from "never failed."
- **Classification is shared, not copied.** `pluginOf` and `pluginTallies`
  move to a new `packages/plugin-health`, so the API and the home panel can't
  disagree about what a failure is. `packages/types` was considered and
  rejected: it holds types and has no test runner.
- **No plugin descriptions.** They live in marketplace data that only the
  website reads at build time. The Docs link covers it.
- **Your own machines only,** like Sessions. No org-wide view.

## Shared package: `packages/plugin-health`

- `pluginOf(type)` and `pluginTallies(countsByType)` move here unchanged, with
  their tests. `apps/web/src/lib/pluginActivity.ts` re-exports them and keeps
  its display logic.
- `EMITTERS`, `ONLOOKER_MARKETPLACE` and `installedOnlookerPlugins` move here
  from `apps/web/src/lib/installedPlugins.ts`, which re-exports them. The
  server needs the same "installed" and "silent" rules the home panel uses.
  `installedOnlookerPlugins` takes a structural `InventoryLike`, so web's
  `Inventory` and the API's parsed document both fit it.
- No response types. As with `SessionSummary`, the API declares them in its db
  module and `apps/web/src/api/pluginsApi.ts` mirrors them.
- It depends on `@onlooker-community/schema` at `3.8.0`, the exact pin
  `apps/web` uses. It imports from the `event-roles` subpath only, never the
  root, because the root loads `node:fs`.
- It has a `vitest run` test script, like `packages/api-contract`.

## API

Both routes are `auth: "session"` and sit under `/api/`, next to `/api/sessions`
in `apps/api/src/router.ts`. A machine token fails in `resolvePrincipal`.

### `GET /api/plugins?tz=<IANA>`

```ts
{
  window: { start: string; weeks: 12 };
  plugins: { name: string; weeks: PluginWeek[]; installed_machines: number }[];
  unclassified: string[];
  silent: string[];
}
```

- `window.start` and each `week_start` are calendar dates (`"2026-09-14"`), the
  Monday a week starts on in `tz`.
- `weeks` has exactly 12 entries, oldest first. Weeks with no sessions are
  included with `sessions: 0`.
- `plugins` comes back sorted by name. The web app sorts by trend, because
  the trend is computed there.
- `installed_machines` counts live machines (not revoked, not removed,
  inventory reported) where the plugin is enabled in some scope. As in
  `installedOnlookerPlugins`, `enabled: null` counts as enabled.
- `unclassified` and `silent` mean what they mean on the home panel
  (`lib/pluginRollup.ts`, `lib/installedPlugins.ts`), over 12 weeks instead of
  7 days.

### `GET /api/plugins/:name?tz=<IANA>`

```ts
{
  name: string;
  window: { start: string; weeks: 12 };
  weeks: PluginWeek[];
  failed_sessions: {
    machine_id: string; session_id: string; started_at: string;
    failed: number; machine_name: string;
    /** From counts_by_project, so a root key can be named with its machine. */
    projects: { key: string; basis: "remote" | "root" }[];
  }[];
  machines: {
    machine_id: string; machine_name: string; inventory_at: string;
    scopes: InventoryScope[];
  }[];
  /** Live machines with any inventory reported, installed or not. */
  reporting_machines: number;
}
```

- `failed_sessions` holds the newest 25 sessions in the window with at least
  one failure from this plugin, newest first.
- `machines` lists the user's live machines whose inventory includes
  `<name>@onlooker-community`, with every scope as reported, disabled ones
  included.
- The response is a **404** when nothing in the window heard from the name
  (no type, prefix or `plugins` entry) *and* no live machine's inventory lists
  it. Another user's plugin is the same 404.

### Validation

- `tz` is required. It's valid if `new Intl.DateTimeFormat("en-US", {
  timeZone })` doesn't throw. Anything else returns 400 `invalid_timezone`.
  There's no UTC fallback, because UTC weeks would quietly disagree with the
  home page.
- `:name` must match the plugin segment of what ingest accepts as an event type (`^[a-z][a-z0-9_-]{0,63}$`), so every name the list shows has a page, underscores included.
  Anything else is a 404, not a 400, so this route never says why a name
  doesn't exist.

### Query: `apps/api/src/db/plugin-health.ts`

- One read: `machine_id, session_id, started_at, counts_by_type` for the user
  where `started_at >= window start`, through
  `session_summaries_user_started_idx`.
- Week math lives in `apps/api/src/utils/weeks.ts`: `isTimeZone`, `weekOf`,
  `windowWeeks` and `readFrom`. The query reads from 14 hours before UTC
  midnight on the first week, which is early enough for any zone, and drops
  rows `weekOf` places before the window.
- Each row is classified with `pluginTallies`. Rows with empty
  `counts_by_type` (CLI older than 2.12.0) are skipped. That undercounts rather
  than inventing data, the same rule `lib/homeFailures.ts` documents.
- Each session goes into a week by `started_at` in `tz`.
- Both routes also read the user's `machine_tokens` (name, revoked, removed,
  inventory). Projects come from the row's own `counts_by_project`, so there's
  no `session_projects` read.
- `packages/api-contract` gets contract cases for both routes: 401 without a
  token, 200 with the envelope's shape, 400 `invalid_timezone`, and 404 for an
  unknown name. Both the API and the web mock run them.

## Web app

### Routes and navigation

- `/plugins` and `/plugins/:name` go in `App.tsx`, inside the authenticated
  shell.
- A new `SECTIONS` entry goes between Sessions and Projects, labeled
  "Plugins", with icon `Plug`. `Plug` is already in `UNPLATED_ICONS`, so the
  25% contrast floor in `packages/brand/assets.test.ts` already covers it.
- Titles come from `SECTIONS` through `titleFor`'s prefix match, so both
  routes read "Plugins · Onlooker" and `titles.ts` needs no change.

### `/plugins`

1. **Finding sentence.** For example: *"librarian's failure rate rose from 2%
   to 11% over the last 4 weeks. Everything else is flat."*
2. **One row per plugin:** the name (linking to `/plugins/:name`), a 12-week
   sparkline, the current rate, a better/worse/flat label, sessions run, and
   installed machines.
3. **Sort order:** worse first, then flat, then better. Within each, highest
   current rate first, then by name.
4. **Silent and unclassified plugins** are listed under the rows, worded as on
   the home panel.

### `/plugins/:name`

1. **Header:** the name, and a **Docs** link to
   `${WEBSITE_ORIGIN}/plugins/<name>`. The link appears only when the plugin
   emits events of its own according to the schema role map (the `EMITTERS`
   set in `lib/installedPlugins.ts`, which gets exported).
2. **Finding sentence.** For example: *"Failed in 6 of 41 sessions over the
   last 4 weeks, up from 1 of 38."*
3. **Failure rate over time:** one bar per week, with the session count under
   each bar and a gap for empty weeks.
4. **Sessions that failed:** each row links to
   `/sessions/:machineId/:sessionId` through `lib/sessionPath.ts` and shows the
   failure count, machine, projects and time.
5. **Machines and versions:** one row per machine and scope, showing version,
   enabled state and `inventory_at`. When the machines run more than one
   version, a sentence above the table says so: *"3 machines on 0.7.1, 1 on
   0.6.4."*

### Units

- **`api/pluginsApi.ts`:** `listPlugins(tz)` and `getPlugin(name, tz)`.
  The mock holds no sessions (see its `/api/sessions`), so it answers
  `/api/plugins` with an empty list and every name with a 404, the same as the
  API for a fresh account. Page tests mock `pluginsApi` directly, and the local
  seed covers every state against the real API.
- **`lib/pluginTrend.ts`** is pure and tested. It computes:
  - The rate per week: `failed_sessions / sessions`, or null when
    `sessions === 0`.
  - The period comparison: the last 4 weeks against the 4 weeks before them,
    each summed before dividing.
  - The label: **flat** when the change is under 5 percentage points, or when
    either period has fewer than 5 sessions. Below the session threshold the
    sentence says *"too few sessions to call"* instead of declaring a trend.
    The change is rounded before it's compared, so an exact 5-point change
    (10% to 15%, which floating point makes 4.999…) is a trend, not flat.
  - The finding sentences for both pages.
- **`components/FailureRateChart.tsx`:** inline SVG, colored from
  `components/palette.ts`. It also has a visually hidden `<table>` with the
  same numbers for screen readers.
- **`components/Sparkline.tsx`:** the same marks, small and `aria-hidden`,
  since the row's text already states the rate.
- **`pages/PluginsPage.tsx`** and **`pages/PluginDetailPage.tsx`**.
- **`api/config.ts`** gets `WEBSITE_ORIGIN = "https://onlooker.dev"`.

### Home panel

Each plugin name in `HomePluginsPanel` links to `/plugins/:name`. The footer
link changes from "Plugin activity per session" → `/sessions` to "All plugins"
→ `/plugins`.

### States

| State | Both pages show |
| --- | --- |
| Loading | The existing `Loading` |
| Request failed | The error panel the session page uses. No rate is shown. |
| No events in 12 weeks | The list page says *"No plugin events in the last 12 weeks."*. The detail page's failed-sessions list says *"No session failed in the last 12 weeks."* |
| No machine has reported inventory (`reporting_machines === 0`) | The versions section says so instead of showing an empty table |
| Inventories reported, none has this plugin | The versions section says *"Not installed on any machine that reports its plugins."* |
| Unknown plugin (404) | An `EmptyState` titled *"No plugin by that name has reported anything."*, matching `SessionDetailPage`, with a "Back to Plugins" action |

## Testing

Each unit starts from a failing test.

- **`packages/plugin-health`:** the moved tests, plus new tests that `observed`
  types are excluded and that a `__proto__` plugin name doesn't read through
  `Object.prototype`.
- **`db/plugin-health.ts`:**
  - Week bucketing across the November DST change in `America/New_York`: a
    Sunday 23:30 local session lands in the week it started in.
  - Rows without `counts_by_type` are skipped. So is a row whose stored JSON
    doesn't parse or whose `started_at` isn't a date: one bad row costs that
    session, never the page. A project entry with no valid `basis` is left
    off its failed session.
  - An inventory entry that isn't `{ id: string, scopes: object[] }` is
    dropped, and the rest of that machine's inventory still counts.
    `PUT /machine/inventory` checks only that `plugins` is an array.
  - A session with 40 failures counts once.
  - Failed sessions are capped at 25, newest first.
  - Revoked and removed machines are excluded from `machines` and
    `installed_machines`.
  - Another user's rows never appear.
- **Query plan:** a `plugin-health-query-plan.test.ts` asserts the window read
  uses `session_summaries_user_started_idx`, like
  `session-projects-query-plan.test.ts`.
- **Routes:**
  - A machine token is rejected.
  - A missing or invalid `tz` returns 400.
  - An unknown name returns 404, and so does another user's plugin.
  - A plugin installed but without events returns 200 with zero weeks.
- **Guards proven by ablation:** the user-scoping and 404 tests are each
  checked to fail with their guard removed before they count.
- **`lib/pluginTrend.ts`:** worse, better, flat by margin, flat by too few
  sessions, all-null weeks, and the sentence for each.
- **Pages:**
  - Rows render and sort.
  - The Docs link appears only for emitters.
  - Failed-session links resolve to the session page.
  - Every row of the states table renders.
- `shell-headings.test.tsx` covers the new section through `SECTIONS`.

## Seed data

`apps/api/scripts/seed-dev/fixtures.ts` gets 12 weeks of sessions that produce:

- one plugin getting worse
- one getting better
- one flat
- one with too few sessions to call
- one installed but silent
- machines running two versions of the same plugin

The seed is dated from the day it runs, so the 4-week periods move with the
weekday. A fixture test buckets the seed into Monday-start weeks for every
weekday in UTC, `America/New_York` and `Asia/Tokyo`, and checks that the four
readings hold on all 21.

## Follow-up

**A plugin's failures can't be tied to the version that ran.** The CLI would
send each plugin's version in the session summary, and the chart would mark
version changes. That needs a CLI release, and history only starts from that
release. It's recorded, with the other items below, in the Linear document
[Plugin health: follow-ups from ONL-327](https://linear.app/onlooker/document/plugin-health-follow-ups-from-onl-327-7a91902789f7),
and gets an issue when the work is about to start.

## Out of scope

- Plugin descriptions on the app pages
- Org-wide aggregation
- A pre-aggregated `plugin_daily` table
- A day theme
