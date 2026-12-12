# Session titles and session search (ONL-340)

A session on the Sessions page is a time plus counts, so a run of rows can't
say which one was the pool refactor, and nothing can be looked up. This adds an
optional one-line title per session and a search over titles.

A title comes from what the person typed. `apps/cli/src/sessions.ts` has never
read an event's payload, and calls that "the feature's entire safety story", so
this crosses that line on purpose. The rest of this note is how it stays
narrow.

## What the code says (Step 0)

### Where prompt text lives

- **`session.prompt`**, written by the `onlooker` plugin on every
  UserPromptSubmit, carries `payload.input_summary`: the prompt with newlines
  collapsed to spaces, cut at 200 characters plus `…`
  (`ecosystem/scripts/lib/turn-tracker.sh`, `turn_tracker_summarize_prompt`).
  It is unscrubbed. Measured over the last 50,000 lines of one machine's log:
  1,591 prompts, every `input_summary` a string, 645 of them at the cap.
- **`session.start`** carries `working_directory`, `git_branch`, `git_commit`,
  `source`, `attended` and `parent_session_id`. No prompt text.
- **Claude Code's own transcript** has an `ai-title` record (`{type, aiTitle,
  sessionId}`), a title Claude Code itself produced. It is new: 4 of the 150
  newest transcripts on this machine have one. Reading it means the CLI opening
  `$CLAUDE_CONFIG_DIR/projects/<slug>/<session>.jsonl`, a second private file it
  has never read, whose path depends on the config directory and the working
  directory.

**Choice:** the first `session.prompt`'s `input_summary`, cleaned by
`deriveTitle`; else no title. The `ai-title` tier is left for later: it would
cover 3% of sessions today, at the cost of a second private read. No LLM call
and no new network dependency.

### Is `POST /machine/sessions` an idempotent upsert?

Yes, per `(machine_id, session_id)` (`putSessionSummaries`). `subordinate` and
`plugin_versions` already use "absent keeps what's stored" through `COALESCE`.
`sync` resends every session whose last event is within the past 7 days, on
every run.

- **History from before titles were turned on:** the next sync after `on`
  titles every session in the 7-day window, because it re-reads the whole log.
  Older sessions stay untitled. The `on` text says so.
- **In-progress sessions:** the title comes from the first prompt, which
  doesn't change once it's in the log. Each later sync sends the same title.

### Database, text search and filter patterns

D1 (SQLite), schema in `packages/db` (Drizzle). No full-text search is in use
anywhere: no FTS5 table, no `LIKE`. Filters in `listSessionSummaries` append
`AND …` clauses with bound parameters to one `WHERE user_id = ?`, keyed by the
`(started_at, machine_id, session_id)` cursor; the project filter goes through
`session_projects`. There are query-plan tests
(`session-projects-query-plan.test.ts`).

**Choice:** `title LIKE ? ESCAPE '\'`, with `%`, `_` and `\` escaped, ANDed into
the same `WHERE`. SQLite's `LIKE` is case-insensitive for ASCII only, so `über`
won't find `Über`. A query-plan test pins the read to
`session_summaries_user_started_idx`, so search costs one account's rows, as
the list does. No new index.

## The privacy boundary

1. **Opt-in, off by default.** `onlooker session-titles on|off|status`, stored
   as `sessionTitles` in `cli.json`, like `projectLabels`. Absent and false
   both mean nothing is read or sent. `on` prints exactly what is sent.
2. **Derived on the machine.** `readEventEnvelopes` gains an `onPrompt`
   callback, beside `onSessionStart` and `onSubordinate`. Only `sync` passes it,
   and only when titles are on. It hands over `input_summary` and nothing else.
   `EventEnvelope` doesn't change, so `summarizeSessions` still can't see a
   payload. It receives a `session_id -> title` map of finished titles, the way
   it receives `subordinate`.
3. **Bounded and scrubbed.** `deriveTitle` in `apps/cli/src/title.ts` is pure.
   It strips markdown and code, takes the first sentence, and removes URLs,
   emails, token and secret shapes, secret-looking `key=value` pairs, `.env`
   lines and absolute paths (keeping the last segment). It cuts to at most 80
   characters at a word boundary with an ellipsis. Nothing meaningful left
   means no title.
4. **Reversible.** On the wire, `title` absent means "leave what's stored",
   `null` means "clear it", and a string sets it. `off` records the choice,
   then calls `DELETE /machine/session-titles`, which clears every title this
   machine sent. If that fails, `sessionTitlesPending: "clear"` makes every
   later sync retry the delete first, as `project-labels off` does.
   **Deviation from the brief:** the brief has `off` send an explicit `null`
   on the next sync. A null rides on a session summary, and sync only resends
   the last 7 days, so a title older than that would outlive `off` for up to
   180 days. The delete reaches all of them. With titles on, the CLI still
   sends `null` for a session whose first prompt scrubs to nothing, so a
   stored title can't outlive a stricter scrubber.
5. **Private to the owner.** Titles are read through the same `user_id`-scoped
   queries as everything else on the session. The API re-validates every
   title: it strips control and format characters, collapses whitespace, and
   refuses one over 80 characters. A refusal's message never quotes the
   title. `q` joins the query parameters the shared redactor empties, so a
   search never reaches Sentry. Workers Logs still record the raw request
   URL, `?q=` included, and that can't be scrubbed from code. See "Not done".

## Web

- **Row:** the title, when there is one, is the row's first line: bold,
  `--ink-hi`, 1.15rem, wrapping, never cut short with CSS. No title, no line.
- **Search:** a `<form role="search">` beside the Repository select, with
  submit only. The query lives in page state, not the URL, so it doesn't reach
  history or navigation breadcrumbs. It composes with the Repository filter and
  Load more through the existing request counter.
- **Results:** the lead names the loaded rows' own dates ("3 sessions from
  Sep 3 – Sep 24 have pool in their title") rather than the mockup's "in the
  last 7 days", which the page has never claimed. It says "the most recent N"
  while more pages are unread.
  - The `role="status"` line is the page's existing result region, made
    visible only while searching, so there is still one live region.
  - `<mark>` highlights the search the rows answer, not the one being typed.
    It folds ASCII case only, as SQLite's `LIKE` does (`lib/titleMatch.ts`),
    so it never marks a match the server didn't make.
  - The every-match footer shows once the last page is loaded, including a
    first page with nothing after it, which never presses Load more.
  - No matches gets an `EmptyState`.
  - The titles-off hint shows only while no loaded session has had a title.
    It never turns back on, because a search that matched nothing says
    nothing about whether titles are on.
- **Elsewhere:** the title leads the session's own page, above the date line,
  styled as on the row. Home's "Worth a look" card for a titled session follows
  the Home mockup: "failed twice during “<title>” on <day>", linking to that
  session. An untitled card keeps its old sentence and its link to Sessions.

## Not done

- **The `ai-title` tier**, for the reason above.
- **Case-insensitive search past ASCII.**
- **Workers Logs:** they record `GET /api/sessions?q=…` in full. Moving `q`
  into a header or a POST body would close that, at the cost of the brief's
  `GET ?q=` shape. That's a decision for the owner, not one to make quietly.
