# Plugin versions per session

Linear: ONL-331. Follows ONL-327, which built `/plugins` and `/plugins/:name`.

## The problem

The plugin pages show a failure rate over time, but they can't answer "did
0.9.2 break it?" Events don't record which version of a plugin sent them. The
only versions the pages know come from each machine's current inventory, which
says what is installed now, not what ran when a session failed.

## Decisions

- **The version travels on every event, as an envelope field.** Not in a
  payload, and not once per session. Two reasons:
  - It records exactly the version that sent each event, including after an
    upgrade mid-session.
  - The CLI's summary fold reads envelopes only (`apps/cli/src/sessions.ts`).
    That is the summary path's safety guarantee, and a payload field would
    need an exception to it.
- **The plugin page shows a failure rate per version.** It doesn't mark version
  changes on the weekly chart: with several machines on different versions in
  the same week, there is no single point where the version changed.
- **The `/plugins` overview doesn't change.** It answers "which plugin got
  worse"; versions belong on each plugin's page.

## How a version gets from a plugin to the page

### 1. schema (`onlooker-community/schema`)

`schemas/event.v1.json` gains an optional top-level property:

- `plugin_version`: a string, 1 to 64 characters, matching `^[0-9A-Za-z.+-]+$`.

It is not added to `required`. The schema has `additionalProperties: false`, so
until this ships, an event carrying the field fails validation. That is why the
schema releases first. Release: minor version bump.

### 2. ecosystem (`onlooker-community/ecosystem`)

`scripts/lib/onlooker-event.mjs`, `buildCanonicalEvent`:

- Reads `version` from `$CLAUDE_PLUGIN_ROOT/.claude-plugin/plugin.json` once per
  process, and caches the result, including a failed read.
- Sets `plugin_version` when the value is a string matching the schema's shape.
  Otherwise it leaves the field out. A missing root, missing file, bad JSON or
  odd value never stops the event.
- Every plugin sends its events through this file, so one change covers all of
  them. Each plugin starts sending a version once it's upgraded to the
  ecosystem release that has the change.

Ecosystem's dev and CI validation needs the schema release from step 1.

### 3. CLI (`apps/cli/src/sessions.ts`)

- `EventEnvelope` gains `plugin_version?: string`.
- `SessionSummary` gains `plugin_versions: Record<string, string[]>`. It maps a
  plugin to the sorted, de-duplicated versions seen for it in that session, for
  example `{"curator": ["0.8.7"]}`. A list usually holds one version, and two
  when the plugin was upgraded mid-session.
- An event counts toward it only when it has both `plugin` and a
  `plugin_version` matching the schema's shape. A bad version is dropped, and the
  rest of the event still counts, the same way odd event types are dropped from
  `counts_by_type` today.
- A plugin name matches the plugin rule from ONL-327 (`^[a-z][a-z0-9_-]{0,63}$`).
  The map holds at most 64 plugins and 8 versions per plugin. Anything past
  those caps is dropped.
- A session with no versioned events sends `{}`.
- Release: the CLI version bump in `apps/cli/package.json`.

### 4. API (`apps/api`)

- **Migration:** `session_summaries` gains a nullable `plugin_versions` TEXT
  column holding JSON. It's added in `packages/db`, with a new migration
  generated in `packages/db/migrations`. Existing rows stay null.
- **Upload** (`routes/sessions.ts`, `isValidSummary`): `plugin_versions` may be
  absent or a valid map. Absent is valid for the same reason it is for
  `subordinate`: every older CLI sends none. A present but invalid map fails the
  summary, as other bad fields do. Valid means:
  - an object whose keys match the plugin rule
  - each value an array of 1 to 8 strings matching the version shape
  - at most 64 keys

  Absent is stored as null, and `{}` as `{}`.
- Upload already ignores fields it doesn't know, so a new CLI talking to an old
  API loses the versions quietly and nothing breaks. Deploy the API first anyway,
  so the first sessions are not lost.

### 5. What the API returns (`GET /api/plugins/:name`)

Built in the same single pass over the 12-week window as today.

- **New `versions` list**, one entry per version seen in the window. Each entry
  has `version` (`null` = unknown), `sessions`, `failed`, `first_seen` and
  `last_seen`. The last two are the `started_at` of the earliest and latest
  session.
  - A session counts toward the list when the plugin ran in it, using the same
    definition of "ran" as the weekly counts.
  - Its versions come from `plugin_versions[name]`. A session whose column is
    null, fails to parse, or has no entry for this plugin counts under `null`.
  - A session with two versions counts under both. That's rare, and splitting it
    would be guessing.
  - "Failed" uses the same definition as the weekly counts.
  - Order: versions newest first by numeric comparison of each dot-separated
    part, so 0.10.0 sorts before 0.9.2. A part that isn't numeric compares as a
    string after the numeric ones. `null` is always last.
- **Each failed session** gains `versions: string[] | null`.
- Malformed `plugin_versions` is skipped, not fatal, following ONL-327's rule:
  the session counts as unknown, and the rest of the row still counts. Only the
  JSON parse sits inside the existing try/catch.
- `GET /api/plugins` is unchanged.
- The web mock and the api-contract cases are updated to match.

### 6. The plugin page (`apps/web/src/pages/PluginDetailPage.tsx`)

A "Failure rate by version" panel, placed right after the weekly chart.

- **One sentence first.** Compare the newest known version with the next one
  down. Both need at least 5 sessions (`MIN_SESSIONS`), and the change counts
  only if it moves 5 points or more, like the weekly trend. It is rounded the
  same way.
  - When the rate moved: "0.9.2 failed in 40% of its sessions, up from 10% on
    0.9.1." Use "down" for a drop.
  - When it moved less than 5 points: "0.9.2 fails about as often as 0.9.1."
  - Otherwise: "Not enough sessions on two versions to compare yet."
- **A table:** version, sessions, % failed, first seen and last seen.
  - Versions with fewer than 5 sessions show "too few to call" instead of a
    percentage.
  - `null` shows as "unknown".
- **Empty state:** when every entry is `null`, the panel says: "No versions
  recorded yet. Sessions record plugin versions once the plugins and the
  onlooker CLI are upgraded."
- **Each failed-session row** shows its version or versions, or nothing when
  unknown.
- The "Machines and versions" panel stays. It answers what each machine has
  installed now.

The comparison and ordering logic lives in a pure module
(`apps/web/src/lib/pluginVersionRates.ts`), tested apart from the page, like
`pluginTrend.ts`.

## Seed data

`pnpm seed:dev` gives one plugin, tribunal, two versions with clearly different
failure rates over the window. The readings from ONL-327 must not move: librarian
"worse", curator "better" and historian "flat", across the existing
weekday-by-zone test.

## Testing

- **schema:**
  - an event with a valid `plugin_version` validates
  - an event without one validates
  - an empty, too long or badly shaped value is rejected
- **ecosystem:**
  - the version is read from `plugin.json`
  - the field is left out when the root is unset, the file is missing, the JSON
    is bad, or the value is not a string or has the wrong shape
  - the file is read once per process
- **CLI:**
  - one version, an upgrade mid-session (two versions, sorted), a bad version
    (dropped while the event still counts), no versions (`{}`)
  - the 64-plugin and 8-version caps
- **API:**
  - upload: absent, `{}`, valid, and each invalid shape
  - stored null vs `{}`
  - aggregation: known, null, unparseable, missing entry for this plugin, two
    versions in one session, failed counts and the sort order (0.10.0 before
    0.9.2, null last)
  - the failed-session `versions` field
  - a route test, and contract cases on both the API and the mock
- **web:**
  - the pure module: up, down, about the same, too few, and the sort
  - the page: panel order, "too few to call", the empty state, versions on
    failed sessions

## Rollout

1. schema release
2. ecosystem release (its validation needs step 1)
3. this repo's PR: migration, upload, aggregation, pages, seed and CLI. Deploy
   the API, then release the CLI.

A plugin starts sending versions once both its ecosystem upgrade and the CLI
upgrade are installed on a machine. Until then its sessions show as "unknown".

## Out of scope

- Version markers on the weekly chart.
- Versions on the `/plugins` overview.
- Backfilling versions for older sessions. There is nothing to backfill from.
