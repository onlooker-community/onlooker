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
schema releases first. Release: minor version bump. `src/types.ts`'s
`OnlookerEvent` and the README's envelope block gain the field too.

Publishing the release also deploys schema.onlooker.dev, which ecosystem's
`schema-published.test.mjs` validates against.

### 2. ecosystem (`onlooker-community/ecosystem`)

`scripts/lib/onlooker-event.mjs`, `buildCanonicalEvent`:

- Reads `name` and `version` from `$CLAUDE_PLUGIN_ROOT/.claude-plugin/plugin.json`
  once per process, and caches the result by root, including a failed read.
- Sets `plugin_version` only when the manifest's `name` equals the event's
  `plugin` and the version is a string matching the schema's shape. Otherwise
  it leaves the field out. A missing root, missing file, bad JSON or odd value
  never stops the event.
  - The name check matters because the emitter file is shared. A plugin such
    as curator runs the newest cached ecosystem's copy, so the file's own
    location says nothing; `CLAUDE_PLUGIN_ROOT` is the hook's plugin. Ecosystem's
    own hooks emit as `onlooker` from a root named `ecosystem`, and get no
    version rather than ecosystem's.
- Every plugin sends its events through this file, so one change covers all of
  them. A plugin starts sending a version once the newest cached ecosystem has
  the change; the plugin itself needs no release.

Ecosystem's dev and CI validation needs the schema release from step 1, so its
`@onlooker-community/schema` devDependency moves to that release.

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
- `eventlog.ts`'s `streamEnvelopes` projects a fixed list of fields off each
  line, so `plugin_version` is added there too. Without it the fold never sees
  the field, and the fold's own tests can't notice, because they build
  envelopes as literals.
- The name and version patterns and both caps are mirrored in
  `packages/plugin-health` for the API (the CLI can't depend on it), and
  `scripts/source-guards.test.sh` keeps the two copies identical, the way it
  does for `EVENT_TYPE_PATTERN`.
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

  Absent is stored as null, and `{}` as `{}`. On a re-report, null keeps what's
  stored and a map replaces it, the `subordinate` rule from ONL-303.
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
  - Order: versions newest first. Each dot-separated part is a leading run of
    digits and an optional suffix. The digits compare numerically, so 0.10.0
    sorts before 0.9.2, 1.0.10-beta before 1.0.9, and 0.10.2+build.7 before
    0.10.1 (the "+build" rides on the 2). A part with digits is newer than one
    without. With equal digits, a part with no suffix is newer than one with
    (1.0.0 before 1.0.0-beta); two suffixes compare as strings. A version that
    runs out of parts first is older. `null` is always last. The comparison is
    `compareVersions` in `packages/plugin-health`; the web app keeps the API's
    order rather than sorting again.
- **Each failed session** gains `versions: string[] | null`.
- Malformed `plugin_versions` is skipped, not fatal, following ONL-327's rule:
  the session counts as unknown, and the rest of the row still counts. So the
  parse gets its own guarded helper, as `projectsOf` does, rather than joining
  the row's try/catch in `place()`, which drops the whole row.
- `GET /api/plugins` is unchanged.
- No api-contract or web mock change. The contract runs against a fresh
  account, which gets the detail route's 404, and has no upload cases. The
  mock answers every plugin name with that same 404. The new fields are pinned
  by the API's route and db tests and the web's mirrored types.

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

The sentence and the rate labels live in a pure module
(`apps/web/src/lib/pluginVersionRates.ts`), tested apart from the page, like
`pluginTrend.ts`. It takes the list in the API's order.

## Seed data

`pnpm seed:dev` gives librarian two versions over its twelve weeks of trend
sessions: 0.9.0 before the last four weeks and 1.0.0 in them, which is the
version seed-desktop's inventory lists. librarian is the plugin whose trend
reads "worse", so the version panel explains it: 1.0.0 fails in about 64% of
its sessions against about 18% on 0.9.0. (Tribunal, the first idea, has too
few sessions for either version to be called.) The librarian sessions in the
home page's week carry no versions and show as unknown.

The readings from ONL-327 must not move: librarian "worse", curator "better",
historian "flat" and tribunal "too few", across the existing weekday-by-zone
test. Versions change no counts, so they can't.

## Testing

- **schema:**
  - an event with a valid `plugin_version` validates
  - an event without one validates
  - an empty, too long or badly shaped value is rejected
- **ecosystem:**
  - the version is read from `plugin.json`
  - the field is left out when the root is unset, the file is missing, the JSON
    is bad, the manifest names another plugin, or the value is not a string or
    has the wrong shape
  - the file is read once per process
- **CLI:**
  - one version, an upgrade mid-session (two versions, sorted), a bad version
    (dropped while the event still counts), no versions (`{}`)
  - the 64-plugin and 8-version caps
  - `plugin_version` survives the read off a real JSONL line
- **API:**
  - `compareVersions`: 0.10.0 after 0.9.2, a suffixed part ordered by its
    leading digits (1.0.10-beta after 1.0.9), a release before its prerelease, a
    shorter version older
  - upload: absent, `{}`, valid, and each invalid shape
  - stored null vs `{}`, and a null re-report keeping the stored map
  - aggregation: known, null, unparseable, missing entry for this plugin, two
    versions in one session, failed counts and the sort order (0.10.0 before
    0.9.2, null last)
  - the failed-session `versions` field
  - a route test through the upload route
- **web:**
  - the pure module: up, down, about the same, too few, and an unknown entry
    ahead of nothing
  - the page: panel order, "too few to call", the empty state, versions on
    failed sessions
- **source guards:** the CLI's and plugin-health's patterns and caps agree

## Rollout

1. schema release
2. ecosystem release (its validation needs step 1)
3. this repo's PR: migration, upload, aggregation, pages, seed and CLI. Deploy
   the API, then release the CLI.

A plugin starts sending versions once both its ecosystem upgrade and the CLI
upgrade are installed on a machine. Until then its sessions show as "unknown".

After ecosystem's release is installed and Claude Code restarted, check the
real log: curator's events carry `plugin_version` matching curator's
`plugin.json`, and `tool.*` events (plugin `onlooker`) carry none. That is the
only check that `CLAUDE_PLUGIN_ROOT` reaches the emitter the way the design
assumes.

## Out of scope

- Version markers on the weekly chart.
- Versions on the `/plugins` overview.
- Backfilling versions for older sessions. There is nothing to backfill from.
