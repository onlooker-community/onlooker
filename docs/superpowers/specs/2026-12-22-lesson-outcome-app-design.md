# What happened after a lesson was shown, on the lesson pages

Status: approved 2026-12-22, with the changes in §9 folded in. ONL-384.
Phase 2 waits until `cue.window.closed` events exist (§10).

cue (ecosystem) shows a pool lesson to the agent when one of its triggers
matches, and since cue 0.3.0 (ecosystem #718, ONL-383) it also counts the
calls that follow. This adds an opt-in category that sends those counts per
session, stores them, and shows them on LessonDetail and the lessons list.

ONL-368 (`2026-12-15-plugin-timing-design.md`) is the template, through
ONL-382's newer instance of it (`2026-12-20-local-data-categories-design.md`
§4, §6 and §11). Every layer follows them unless a section here says
otherwise.

## 0. Corrections to the brief

The brief was written before ONL-383 was designed, and three of its terms
don't exist:

- **There is no `cue.lesson.outcome` event.** ONL-383 rejected the name,
  because "outcome" says the numbers are what the lesson caused. The events
  are `cue.lesson.shown` and `cue.window.closed` (schema 4.3.0, onlooker
  #409).
- **There is no "repeated" flag.** ONL-383 rejected it too: a true/false
  invites "the lesson failed 1 time in 3". What exists is counts of the calls
  after a showing.
- **"Repeated after the lesson was shown" can't be said honestly** of what is
  measured (§1.2). §5 uses wording that can.

ONL-383's spec, decision 7, binds every consumer: show rematch counts per
lesson and per window, show counts and not rates below 30 windows per lesson,
never imply the lesson worked, and don't use the names `cue.lesson.outcome`
or `repeated`.

## 1. What the sources hold

### 1.1 The two events

Both are in the local event log, with the session id on the envelope.

`cue.lesson.shown` (role `output`): `lesson_id`, `trigger_id`,
`trigger_revision`, `tool`. cue shows a lesson at most once per session (the
claim is a `mkdir` per session and lesson).

`cue.window.closed` (role `observed`), one per showing, emitted when the
window over the next K hooked calls closes:

| Field | Holds |
|---|---|
| `lesson_id`, `trigger_id`, `trigger_revision` | the showing it belongs to |
| `window_calls` | K, as configured (default 20) |
| `calls_observed` | hooked calls seen, at most K |
| `rematches` | calls that matched any of the lesson's triggers again |
| `rematch_failures` | rematches that failed |
| `failures` | every failed call in the window |
| `close_reason` | `call_limit`, `compacted`, `session_end` or `swept` |

A window swept by a later session (the crashed one's window, after 24 idle
hours) is emitted with the crashed session's id, so it still lands on the
session it belongs to.

### 1.2 What the counts can and can't say

From ONL-383 §2.3:

- **A rematch is re-exposure, not a repeated mistake.** A trigger marks where
  a mistake can happen (`test/bats/*.bats`), not the mistake. Fixing what the
  lesson warns about is itself a rematch. One session here made 97 rematching
  edits because it was a test-writing session.
- **A failed rematch is closer, and only for some lessons**: those whose
  mistake surfaces as a tool error. Nothing in a lesson says which kind it
  is, so the page can't tell where it applies.
- **Neither is the lesson's effect.** There's no comparison group (every
  first match shows the lesson), and the sample is selected (windows exist
  only in sessions already doing the trigger's kind of work).

### 1.3 Measured on this machine, 2026-12-22

Over all five log files (four monthly segments plus the live file):

- **4 `cue.lesson.shown` events**, in 4 sessions, all of one lesson, through 2
  triggers. That's about one showing every two days.
- **0 `cue.window.closed` events.** cue 0.3.0 was released today, and all four
  showings came from older cue. None of them will ever get a window.

So the app will hold showings without windows for a long time, and
per-lesson window counts will stay small: 30 windows for one lesson is about
two months away at this rate. The design has to read well at
"shown 4 times, no counts yet".

## 2. Consent: `onlooker showings on|off|status`

Off by default, and line for line like `onlooker subagents`:

- `on` prints what is sent: "Which pool lessons cue showed in each session,
  and, for the calls after each showing, how many matched the lesson's
  trigger again and how many failed. Lesson and trigger ids and counts only:
  no lesson text, no file names, no commands."
- `off` records the choice and calls `DELETE /machine/session-showings`,
  which clears every row this machine sent. A failed clear stays pending
  (`showingsPending: "clear"`).
- `config.ts` gains `showings?: boolean` and `showingsPending?: "clear"`,
  plus a `status` line (`Showings:`) and a help row in `cli.ts`.
- `REPORTED_BY` and `SESSION_FIELDS` (ONL-379) gain the field, so the sync
  report and the sync test must cover it.
- Its own minor CLI release.

**Why a switch, when lesson ids are already in the app:** the ids are, but
when this person's sessions touched each lesson's territory, and how often
calls failed there, aren't. That is new data about their work, so it is
opt-in like every other category.

## 3. Extraction (CLI)

A new `onShowing` callback on `readEventEnvelopes`, with the guard every other
category uses: with it off, or on any event that isn't one of the two, the
payload isn't looked at.

`showingOf(event_type, payload)` in a new `apps/cli/src/showings.ts` reads
only these fields, and source guards hold it to them:

- `cue.lesson.shown`: `lesson_id`, `trigger_id`, `trigger_revision`. `tool`
  isn't read.
- `cue.window.closed`: the three ids plus `window_calls`, `calls_observed`,
  `rematches`, `rematch_failures` and `failures`. `close_reason` isn't read
  (§9, decision 5): `calls` already carries a short window.

Each id must match the ULID pattern, and each count must be an integer in its
schema range with ONL-383's invariants holding:
`rematch_failures ≤ rematches ≤ calls_observed ≤ window_calls` and
`rematch_failures ≤ failures ≤ calls_observed`. An event that fails any check
is dropped and counted in the sync note, never sent.

**The fold, per session and lesson:**

- `shown` is the number of showings. In practice it's 1.
- The trigger is the first showing's `trigger_id` and `trigger_revision`.
- A window is paired with a showing in the same session with the same
  `lesson_id` and `trigger_id`. A window with no showing is dropped and
  counted: both events carry the same session id, so this can only happen
  when the showing is in a log segment the CLI no longer reads.
- `window_calls`: the first paired window's K. A later window in the same
  session and lesson with a different K is dropped and counted, so a row
  never mixes window sizes. It can't happen today (one showing per session),
  and the rule keeps it from pooling silently if it ever does.
- `windows`: windows paired, at most `shown`.
- `calls`, `rematches`, `rematch_failures`, `failures`: sums over its windows.
- `rematched_windows`: windows with `rematches > 0`.
- `failed_windows`: windows with `rematch_failures > 0`.

The two `_windows` counts are why the fold doesn't just sum. "Its trigger
matched again after 2 of 3 showings" needs windows with a match, and summed
rematches can't give that (97 rematches might be one window or many).

**`window_calls` is sent**, so windows of different sizes are never pooled
without anyone knowing. ONL-383 records K on every window for the same
reason. It's 20 unless someone configured `cue.window.calls`. The API groups
by it, and the page names it only when there's more than one (§5.1).

**A showing without a window is normal**, and the wire says so by sending
`windows < shown`:

- the window is still open (the session is live, or idle and not yet swept);
- the showing came from cue before 0.3.0, as all four here did;
- the window was lost (ONL-383 §6).

The CLI's 7-day resend picks up a window that closes after the first sync,
including a swept one, since a sweep runs within a day or two.

## 4. Wire, storage and API

### 4.1 Wire

On the session summary, beside `subagents`, with the same semantics: absent
keeps what is stored, null clears it, an object replaces it. With the switch
on, a session with no showing sends null.

```json
"showings": {
  "01KZ45MKAM734ZS7JK24D2DK0R": {
    "trigger_id": "01KZ4...", "trigger_revision": 2,
    "shown": 1, "windows": 1, "window_calls": 20,
    "calls": 20, "rematches": 3, "rematch_failures": 0, "failures": 1,
    "rematched_windows": 1, "failed_windows": 0
  }
}
```

### 4.2 Validation (`isValidShowingsShape`, in `@onlooker/plugin-health`)

- Keys are ULIDs, 1 to `MAX_SHOWING_LESSONS` (32) of them. An empty object is
  refused: no showings is null.
- Exactly the keys above; ids are ULIDs; `trigger_revision ≥ 1`.
- `1 ≤ shown ≤ 1000` and `0 ≤ windows ≤ shown`.
- `rematched_windows`, `failed_windows ≤ windows`, and
  `failed_windows ≤ rematched_windows`.
- `window_calls` is an integer from 1 to 200, and null exactly when
  `windows = 0`.
- `calls ≤ windows × window_calls`. `rematch_failures ≤ rematches ≤ calls`
  and `rematch_failures ≤ failures ≤ calls`.
- A lesson with `windows = 0` has every count at 0.

The CLI keeps its own copy of the limits, and `scripts/source-guards.test.sh`
holds them equal to plugin-health's, as for subagents.

### 4.3 Table and migration

`session_lesson_showings`, migration `0036`:

| Column | Notes |
|---|---|
| `user_id` | FK `users`, cascade |
| `machine_id`, `session_id` | composite FK `session_summaries`, cascade |
| `lesson_id`, `trigger_id` | text, **no FK** (below) |
| `trigger_revision`, `shown`, `windows`, `calls`, `rematches`, `rematch_failures`, `failures`, `rematched_windows`, `failed_windows` | integers, not null |
| `window_calls` | integer, null when `windows = 0` |

Primary key `(lesson_id, machine_id, session_id)`, a session index
`(machine_id, session_id)` as `session_subagents` has, and a read index
`(user_id, lesson_id)`.

**No foreign key to `lessons` or `lesson_triggers`.** A showing is this
person's observation of their own sessions, not part of the lesson. A
lesson's row goes when its author deletes their account (`lessons.user_id`
cascades), while the reader's mirror, and so cue, can still hold it. With an
FK, that showing would either fail the reader's sync or be deleted by
someone else's account deletion. The read only returns showings for lessons
it is already returning (§4.4).

### 4.4 Deletion, retention and visibility

- **Cascade** from `users` and `session_summaries`, so retention (180 days,
  `RETENTION_DAYS`) and account deletion need nothing new.
  `account-deletion.test.ts` gains a row and asserts it's gone.
- **`DELETE /machine/session-showings`** clears the machine's rows; it's
  `off`'s clear, and the route test covers it.
- **Revoking a machine** keeps its rows, as every category does.
- **Export:** none exists yet; the table goes on the "every session-scoped
  table" list in the ONL-382 spec §6.
- **Only the reader's own showings, ever.** Every read filters on
  `user_id = caller`. An org or public lesson's author never sees how often
  anyone else's sessions were shown it. That would tell them when someone
  else was doing that kind of work.
- **A lesson the reader can no longer read** keeps its rows (they're the
  reader's data, and they go with retention), but the API returns showings
  only for lesson ids it is already returning.

### 4.5 API

- **`GET /api/lessons`** gains `showings: Record<lesson_id, LessonShowings>`,
  for the lessons on the page that have any showing. It's a map beside
  `authors` and `former_authors`, for the same reason they are maps, rather
  than inside the lesson documents, which are the contract's own JSON. A page
  holds up to 200 ids (`BROWSE_MAX_LIMIT`), past D1's 100-parameter limit, so
  the ids go in as one JSON parameter through `json_each(?)`, not as an `IN`
  list.
- **`GET /api/lessons/:id`** gains `showings: LessonShowings | null`.
- `LessonShowings` is sums over the reader's sessions, every machine:
  `{ sessions, shown, triggers, windows: [{ window_calls, windows, calls,
  rematches, rematch_failures, failures, rematched_windows, failed_windows
  }] }`. `triggers` is the number of distinct trigger ids. `windows` has one
  entry per window size, grouped in SQL, and is empty when no showing has a
  window; `shown` minus the summed `windows` is the showings without one.
  Counts only; the sentences are built in the web app, as plugin timing's
  are.
- `packages/api-contract` gains the field on both responses.

## 5. The pages

### 5.1 LessonDetail: "After it was shown"

A section after "What was observed", shown only when `showings` isn't null.
Like the subagents line, there's no "turn it on" note: a null means "never
shown" as often as "switch off", and a note on every unshown lesson would be
noise.

Copy, built in `apps/web/src/lib/showings.ts`:

> **After it was shown**
>
> Shown 4 times, in 4 of your sessions.
>
> In the calls after 3 of those showings (60 calls watched), its trigger
> matched again after 2 of them, and a call failed again in its territory
> after 0. 1 call of any kind failed in those calls.
>
> 1 showing has no count yet. It's still open, came from cue before 0.3.0, or
> was lost.
>
> These count what the agent did next. A match is often the agent doing what
> the lesson says, so they can't show whether the lesson works.

Rules:

- **Counts only, never rates** (§9, decision 3). Every figure is a count or
  "N of M".
- **The closing note is always there**, whatever the numbers. It's the line
  that stops a 0 from reading as "the lesson worked" and a 2 as "it failed".
- **No windows at all:** only the first and closing lines, plus "None of
  these showings has a count yet."
- **One window sentence per window size.** With a single size, which is the
  normal case, the sentence doesn't name it: "the calls after 3 of those
  showings". With more than one, each sentence names its size: "In the 20
  calls after each of 3 showings… In the 50 calls after 1 showing…". Counts
  from different sizes are never added together (§9, decision 6).
- **"Failed again in its territory"** is used only here, beside the closing
  note, never on the list.
- Plural and singular forms are tested ("1 showing", "after 1 of them").

### 5.2 LessonsPage: one line in the row

The list is a `<nav>` of rows, not a table, so the "column" is a line in the
row's meta, beside the status badge and author, only for lessons with
showings:

> Shown 4×

Nothing more. "Matched again" without the detail page's closing note beside
it can read as a bad result, and a failed rematch even more so. The counts
of what came next stay on the detail page, where the note is always shown.

No sort or filter by these counts in this change (§9, decision 4).

## 6. Mock, seed and source guards

- `mockApi.ts` answers `showings: {}` on the list and `null` on the detail.
- `seed-dev` puts showings on the laptop's sessions so every state draws
  locally: a lesson shown with no windows, one with windows and matches, one
  with a failed rematch, one whose windows used two sizes, and a lesson on a
  second machine. `fixtures.test.ts` holds each to `isValidShowingsShape`.
- `scripts/source-guards.test.sh`, a new section:
  - the CLI's limits equal plugin-health's;
  - `showingOf` reads no payload field outside §3's lists;
  - the two event types the CLI reads are registered in
    `@onlooker-community/schema` and their payload schemas still carry every
    field read.

## 7. Tests (Phase 2)

- **CLI:** `showingOf` on each field and each invariant, including a window
  that breaks `rematch_failures ≤ rematches`. The fold: pairing, a window
  with no showing, two showings of one lesson through two triggers,
  `_windows` counts, a second window with a different K dropped, a showing
  whose window arrives on a later sync. The
  switch command, the clear and its pending retry, the status line and the
  sync report.
- **plugin-health:** `isValidShowingsShape` at every boundary.
- **API:** ingest stores, replaces and clears; the DELETE route; the list's
  map with a 200-id page; grouping by `window_calls`; that a reader never
  gets another user's showings for a shared org or public lesson; account
  deletion.
- **Web:** `lib/showings.ts` sentences at 0, 1, many, no windows, and two
  window sizes; the detail section and the row line render and hide, and the
  row never carries a rematch count.
- **db:** `expected-schema.ts` and `schema.test.ts` for the new table.

Each assertion broken once on purpose and seen to fail, as before.

## 8. Data and cost

Something new leaves the machine, so ecosystem's `docs/data-and-cost.md`
needs a line. Phase 2 drafts it here for you to make, as ONL-376 §12 did:
"With `onlooker showings on`, `onlooker sync` sends, per session, which pool
lessons cue showed and the counts from `cue.window.closed`: ids and integers
only."

## 9. Decisions (2026-12-22)

1. **Wording, approved.** "Its trigger matched again after N", never
   "repeated": the brief's phrase would call a rematch a repeat, which
   ONL-383 §2.3 rules out. "Failed again in its territory" is used for the
   failed-rematch count, on the detail page only, beside the closing note.
2. **Naming, approved.** The switch is `onlooker showings`, the field
   `showings` and the table `session_lesson_showings`, matching
   `cue.lesson.shown`. "Outcome" is avoided everywhere.
3. **No rates in v1.** No lesson reaches 30 windows for about two months, so
   a threshold would be untested code that can't run yet. "2 of 3 showings"
   is a count, and it's enough. Changed from the draft, which proposed a
   percentage at 30 windows.
4. **No sort or filter by showings on the list**, approved. A "most shown"
   sort is easy later. A sort by failed rematches would rank lessons by a
   figure that isn't their effect.
5. **`close_reason` isn't sent**, approved. `calls` is sent, so the page can
   say how many calls were watched.
6. **`window_calls` is sent.** Changed from the draft, which left K out and
   would have let the app sum counts across sessions and machines without
   knowing their window sizes, pooling them silently. The API groups by K.
   The page names K only when more than one size is present.
7. **No per-trigger breakdown**, approved. The rows already carry
   `trigger_id` and `trigger_revision`, so it can be added later without a
   migration.
8. **The list row is "Shown N×" only.** Changed from the draft's
   "matched again after 2 of 3", which had no caveat beside it (§5.2).

## 10. Issue, branch and timing

ONL-384, in the Lesson sharing project; branch
`meagan/onl-384-lesson-showings`.

The emitter exists: `cue.window.closed` shipped in cue 0.3.0 (ONL-383,
ecosystem #718). What doesn't exist yet is data. No window has been recorded,
because every showing so far came from older cue. Phase 2 waits until real
windows exist, so it's built and checked against actual events rather than
only against fixtures.
