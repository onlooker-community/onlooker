# What plugins spend on their own model calls, on the Spend page

Status: approved 2026-12-18 with all four recommendations in §9. Phase 2 in
progress under ONL-376, related to ONL-375 and ONL-343.

Nine ecosystem plugins make nested `claude -p` calls. Since ecosystem #703
(ONL-375), each call goes through one wrapper, `onlooker-llm.sh`, which emits
one `onlooker.llm.completed`, `.failed` or `.skipped` event. Schema 3.17.0
(#399) registered those types. Nothing in this repository reads them yet.

This adds a sixth opt-in category, **overhead**. Per session, and only when
the person turns it on, it records call counts and token counts per plugin,
purpose and model. The Spend page then shows those calls as their own
estimate, separate from the session's.

ONL-368 (plugin run timing, `2026-12-15-plugin-timing-design.md`) is the
template for every layer. ONL-374 (`2026-12-17-quality-category-design.md`)
is the most recent category built from it, and the places where it improved
on 368 are followed here.

## 1. Would this double count? No, and why

### Which sessions the CLI reports

`onlooker sync` reports only sessions it folds out of
`~/.onlooker/logs/onlooker-events.jsonl` (`summarizeSessions`,
`apps/cli/src/sessions.ts`). A session id exists there only if some hook
wrote an event under it. A session also needs at least `DEFAULT_THRESHOLD`
(20) events and a last event inside the sync window.

Token usage is read only for those sessions. `usageForSessions`
(`apps/cli/src/transcripts.ts`) takes the reported ids as `wanted`.
`findTranscripts` then takes two kinds of file:

- `projects/*/<id>.jsonl`, but only when `<id>` is wanted;
- `projects/*/<id>/subagents/*.jsonl`, the Task-tool subagents of a wanted
  session.

A transcript whose id was never in the event log is never opened.

### Where a nested call's tokens are

The wrapper runs `claude -p` with
`--settings '{"disableAllHooks":true,…}' --setting-sources ''`
(`plugins/*/scripts/lib/onlooker-llm.sh`). So the nested session runs no
hooks, emits no event, and never gets a summary. Claude Code still writes its
transcript, under the slug of the call's working directory, with its own
session id. It is never a parent's `subagents/` file.

The `onlooker.llm.*` event for that call is emitted by the **calling**
plugin's own emitter, from inside the parent session's hook. So it carries
the parent's `session_id`.

### Measured on this machine, 2026-12-18

- Since the event log starts (2026-12-14 23:31Z), 1,750 transcripts were
  written under `CLAUDE_CONFIG_DIR`. 1,703 of them are `claude -p` sessions
  (`"entrypoint":"sdk-cli"`). **None of those 1,703 session ids appears in
  the event log**, so sync has never read one.
- The log holds 7 `onlooker.llm.*` events so far: 5 from compass and 2 from
  cartographer. **All 7 carry the parent session's id**, the session that
  ran the hooks.
- Compass's 5 calls left 5 transcripts in a `…compass-eval-…-cwd` project
  directory. Their ids are not in the log.

### What this means

Each token is counted once:

- `session_usage` holds the parent transcript and its Task-tool subagents.
- `session_overhead` holds the wrapper's calls.

The two can't overlap, because a wrapper call runs with hooks off by
construction. Ecosystem's `nested-claude-runs-no-hooks.bats` fails any
`claude -p` that is built outside the wrapper or without `disableAllHooks`.

Three things are explicitly **not** overhead and stay where they are:

- `/tribunal`'s actor, judges and meta-judge are in-session subagents. They
  are already in the parent transcript and emit no `onlooker.llm.*`.
- A `claude -p` that a person or a script starts with hooks on (ONL-221's
  subordinate sessions) reports as its own session, with its own usage. The
  wrapper never does this, so it emits no `onlooker.llm.*`.
- Echo's measurement scripts use the wrapper with no `--emit`, so they
  record nothing.

### The known gaps (stated on the page, not fixed)

- **Sessions under 20 events, or outside the sync window,** aren't reported,
  so their overhead isn't either. The same holds for their usage today.
- **A timed-out call has no token counts.** The wrapper sends null, because
  `timeout` kills the CLI before it prints usage. These calls are counted as
  unmeasured (§3), and the page says the total runs low by them.
- **Multi-turn calls** (librarian's `lesson_judge`, up to 4 turns) report
  usage summed across turns. Ecosystem left open whether the 5-minute/1-hour
  split sums correctly (its open question 5). Whatever the wrapper sends is
  what is counted.

## 2. Consent: `onlooker overhead on|off|status`

This mirrors `onlooker plugin-timing` and `onlooker quality` line for line:

- **No argument means `status`.** Any other word is a `CliError`.
- **`config.ts`** gains `overhead?: boolean` and `overheadPending?: "clear"`.
  Absent means off.
- **`on`** saves `overhead: true` and prints what is sent: "how many model
  calls each plugin made and their token counts, by plugin, purpose and
  model; no prompts, no replies, no error text".
- **`off`** saves `overhead: false` first, then calls
  `DELETE /machine/session-overhead`.
  - If that call fails, `overheadPending: "clear"` is set. The next sync
    retries the clear first, and sends no overhead until it lands.
  - On an unlinked machine, nothing is sent.
- **`cli.ts`** registers the command with the help line "whether sync may
  send what plugins' own model calls used".
- **`onlooker status`** gains a `Plugin overhead:` line covering on, off,
  and both pending-clear states, like `describePluginTiming`.
- **Version:** `apps/cli/package.json` goes from 2.28.0 to 2.29.0, because
  releases are cut from that bump.

When the switch is off, `onOverhead` isn't passed, so no `onlooker.llm.*`
payload is read.

The category is independent of `onlooker usage`. Either can be on alone. §6
says what the page shows for each combination.

## 3. Extraction (CLI)

New file: `apps/cli/src/overhead.ts`.

- **`LLM_EVENTS`:** the three `onlooker.llm.*` types.
- **`OVERHEAD_PLUGINS`:** a copy of plugin-health's list (§4).
- **`OVERHEAD_PURPOSES`:** a copy of the schema's 15-value `purpose` enum.
- **`overheadOf(eventType, plugin, payload)`** reads only `purpose`,
  `outcome`, `model`, `input`, `cache_write_5m`, `cache_write_1h`,
  `cache_read`, `output` and `turns`. It never reads `duration_ms` (§9).
- **`foldOverhead(records)`** turns one session's records into §4's map. It
  returns null when the session made no call.

`eventlog.ts` gains `onOverhead` beside `onQuality`, guarded the same way:
the callback must be present, and the type must be in `LLM_EVENTS`. The
plugin comes from the envelope, as the schema intends.

**Every event counts as exactly one call.** Nothing is dropped: a bad field
falls back to a fixed value. The payload isn't validated on users' machines
(`ONLOOKER_VALIDATE` is off), so the CLI re-checks every field:

| Field | Rule | Fallback |
|---|---|---|
| plugin (envelope) | in `OVERHEAD_PLUGINS` | `(other)` |
| `purpose` | in `OVERHEAD_PURPOSES` | `(other)` |
| outcome | Taken from the type: `completed` is ok, `skipped` is skipped. Under `failed`, it is timed out if `outcome === "timed_out"`, else failed. The payload never moves a call across types. | none needed |
| `model` | Matches usage.ts's `MODEL_PATTERN`. `mixed` and `unknown` pass and are stored as such. | `unknown` |
| the five token counts | Each is a non-negative safe integer. | If any of the five isn't, the call is **unmeasured**: it counts as a call, and none of its tokens is added. A half-known call would be priced as if cheap. |
| `turns` | Integer ≥ 1. Used only for the `long` flag below. | 1 |

**The usage key** is the same format `session_usage` uses, so `pricing.ts`
prices it unchanged:

- The key is `model`, or `model@long` when the call's prompt per turn is
  over `LONG_PROMPT_TOKENS` (100,000).
  - Prompt per turn means (input + both cache writes + cache read) / turns.
  - For a one-turn call, which is every purpose but `lesson_judge`, that is
    the exact rule usage.ts applies per request. For a multi-turn call it's
    an average, and only Haiku 5.5's price depends on it.
- No `fast` or `us` flag is set. With `--setting-sources ''`, a nested call
  inherits neither, and the event carries neither.
- `mixed` and `unknown` have no price row. They show as unpriced and are
  never guessed.

## 4. Wire format

On each session summary, `overhead` takes one of three states, as `timing`
does:

- absent keeps what is stored;
- `null` clears it;
- an object replaces it.

With the switch on, a session with no call sends `null`.

```json
"overhead": {
  "compass": {
    "intent_eval": {
      "claude-haiku-4-5-20251001": {
        "ok": 5, "failed": 0, "timed_out": 1, "skipped": 0, "unmeasured": 1,
        "input": 15, "cache_write_5m": 0, "cache_write_1h": 18475,
        "cache_read": 79000, "output": 410
      }
    }
  },
  "cartographer": {
    "contradiction_scan": {
      "claude-haiku-4-5-20251001": {
        "ok": 0, "failed": 1, "timed_out": 0, "skipped": 0, "unmeasured": 0,
        "input": 3, "cache_write_5m": 0, "cache_write_1h": 9792,
        "cache_read": 14727, "output": 164
      }
    }
  }
}
```

The levels are plugin, then purpose, then usage key, then counts. A row is
one (plugin, purpose, key). A failed call's tokens count: the cartographer
failure measured in §1 spent 24.7k tokens, and a failed call costs the same
as a successful one.

**The vocabularies** live in `packages/plugin-health/src/overhead.ts`:

- **`OVERHEAD_PLUGINS`:** archivist, assayer, cartographer, compass,
  counsel, librarian, scribe, tribunal, warden. These are the nine that call
  the wrapper with an emitter. Echo is out because it has no emitter
  (ONL-103), following ONL-374's precedent. Any other plugin is `(other)`.
- **`OVERHEAD_PURPOSES`:** the 15 schema values, plus `(other)`.

**Caps**, so rows stay "capped like session_usage":

| Cap | Value | What happens past it |
|---|---|---|
| `MAX_OVERHEAD_ROWS` | 32 per session | The smallest rows by total tokens merge into `(other)` / `(other)` / `unknown@other`. Every call and token is kept, and none of the merged is priced. This is usage.ts's merge into `unknown@other`. |
| Calls per row, per outcome | 1,000,000 | |
| Tokens per category | `MAX_TOKENS` (10^12), shared with usage | |

The plugin and purpose lists are closed (10 × 16), so only the model can
grow. The realistic count is under 15 rows. Today's busiest emitter is
compass: 1 purpose and 1 model.

### API validation (`isValidOverhead`, in plugin-health)

The API calls `isValidOverhead` and adds only the `null` case, as ONL-374
built it. Its rules:

- Every plugin key is in `OVERHEAD_PLUGINS` or is `(other)`. Every purpose
  key is in `OVERHEAD_PURPOSES` or is `(other)`. These are exact allowlists,
  not patterns.
- Every usage key passes `session-usage.ts`'s canonical-key check.
- At most 32 rows in all.
- Each row has exactly these ten fields, each an integer in range.
- `unmeasured` ≤ ok + failed + timed_out.
- A row with no call, or with tokens but no measured call, is refused.
- Empty objects at any level are refused.

A failure rejects the request with `400 invalid_sessions`, as `timing` and
`quality` do. The error never echoes the value.

## 5. Storage

```sql
CREATE TABLE `session_overhead` (
  `user_id` text NOT NULL,
  `machine_id` text NOT NULL,
  `session_id` text NOT NULL,
  `plugin` text NOT NULL,
  `purpose` text NOT NULL,
  `model` text NOT NULL,
  `variant` text DEFAULT '' NOT NULL,
  `calls_ok` integer NOT NULL,
  `calls_failed` integer NOT NULL,
  `calls_timed_out` integer NOT NULL,
  `calls_skipped` integer NOT NULL,
  `unmeasured` integer NOT NULL,
  `input` integer DEFAULT 0 NOT NULL,
  `cache_write_5m` integer DEFAULT 0 NOT NULL,
  `cache_write_1h` integer DEFAULT 0 NOT NULL,
  `cache_read` integer DEFAULT 0 NOT NULL,
  `output` integer DEFAULT 0 NOT NULL,
  PRIMARY KEY(`machine_id`, `model`, `plugin`, `purpose`, `session_id`, `variant`),
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade,
  FOREIGN KEY (`machine_id`, `session_id`)
    REFERENCES `session_summaries`(`machine_id`, `session_id`) ON DELETE cascade
);
CREATE INDEX `session_overhead_session_idx`
  ON `session_overhead` (`machine_id`, `session_id`);
```

- **`model` and `variant` are split** exactly as in `session_usage`, so one
  pricing path serves both. The primary key is in name order, for the
  reason `session_projects` gives.
- **Typed columns, not ONL-374's generic metric table.** Spend sums tokens
  by category and groups by plugin and purpose. That is the
  `session_usage` query shape, and a metric-per-row table would turn every
  sum into a pivot.
- **The migration** is `0033_*.sql`, generated by drizzle-kit from
  `schema.ts`, with its entry in `expected-schema.ts`. The table count in
  `schema.test.ts` goes from 24 to 25, with the history comment extended.
- **Writing:** `apps/api/src/db/session-overhead.ts` adds
  `overheadStatements`, which deletes the session's rows and inserts one
  statement per row. A row has 17 parameters, and D1's limit is 100 (as
  `usageStatements` notes). It is called from `putSessionSummaries`.
- **Clearing:** `DELETE /machine/session-overhead` (machine auth) deletes the
  calling machine's rows and returns how many sessions it cleared, like
  `clearSessionUsage`.

### Cascade, deletion and export

- **Account deletion:**
  - The rows cascade from `users` through `user_id`, and from
    `session_summaries`.
  - The anonymize path's `DELETE FROM session_summaries` (`queries.ts`)
    cascades here too.
  - `account-deletion.test.ts` gains a `session_overhead` row and asserts
    it is gone, as it does for `session_quality`.
- **Retention:** summaries are deleted after 180 days, and this table goes
  with them.
- **Opting out:** `onlooker overhead off` (§2).
- **Machine revoke and remove** keep the rows, like every session-scoped
  table. Revoke keeps sessions on purpose.
- **Export:** there is still no data-export endpoint (`routes/data.ts` is a
  profile stub). There is nothing to join. When an export is built, this
  table goes on its "every session-scoped table is included" list beside the
  other five.

## 6. The Spend page

### API: `GET /api/spend` gains `overhead`

`readSpend`'s one query gains an `overheadColumn("s")`, a correlated
`json_group_array` over `session_overhead_session_idx`, like `usageColumn`.
So the same period, machine and repository filters apply, and it stays one
query. Pricing is `costOf` from `pricing.ts`, applied per row.

```ts
overhead: {
  sessions_with_overhead: number;
  usd: number;                    // priced calls only
  tokens: UsageCounts;
  calls: { ok; failed; timed_out; skipped; unmeasured };
  /** Sessions with both usage and overhead on record, for the share. */
  paired: { sessions: number; session_usd: number; overhead_usd: number };
  by_plugin: { plugin; calls; tokens; usd: number | null; unpriced_tokens }[];
  by_purpose: { plugin; purpose; calls; tokens; usd: number | null; unpriced_tokens }[];
  unpriced_models: string[];
}
```

**Share of total spend:**

- The formula is `paired.overhead_usd / (paired.session_usd +
  paired.overhead_usd)`.
- It uses only sessions that have both kinds of count. If overhead were
  turned on mid-period, a share over every session would read low. If usage
  were off, it would read 100%.
- The page names how many sessions the share is over.

### Web

The session estimate is unchanged:

- the headline "You spent about $X";
- day by day, by repository, by model, and top sessions.

Overhead is never added into any of them. It gets its own panel, **"Plugins’
own model calls"**, placed after By repository:

- **Lead:**
  - With paired sessions: "Plugins’ own model calls cost about **$A** more,
    **B%** of the **$X + $A** those N sessions cost in all."
  - Without paired sessions: "Plugins’ own model calls cost about **$A**."
- **Caption:** "A separate estimate from the sessions’ above. These are the
  `claude -p` calls plugins make for themselves, which no session’s
  transcript includes. Same list prices, same caveat."
- **By plugin:** a share bar per plugin (the page's `ShareBar`), with calls,
  tokens and estimated $. Each plugin opens to its purposes, labeled in
  words, e.g. `intent_eval` → "checking a write against intent". The labels
  live in `lib/overhead.ts`, beside a test that every schema purpose has
  one.
- **Notes, each only when nonzero:**
  - "N calls failed or timed out. Failed calls still used tokens and are
    counted."
  - "M calls have no token counts (most timed out), so this total runs low."
  - The unpriced-model sentence, reused.

| usage | overhead | Page |
|---|---|---|
| off | off | Today's empty state, plus one line: "To see what plugins spend on their own model calls, also run `onlooker overhead on`." |
| on | off | Today's page, and `WhatIsCounted` adds that same line. The page can't tell off from none, so it names the command either way, as Spend already does. |
| off | on | The empty state stays, and the overhead panel renders beneath it, with no share sentence. |
| on | on | Everything above. |

`lib/spend.ts`'s types gain `overhead`. The lead and note wording live in
`lib/overhead.ts`, with tests.

## 7. Mock, contract and seed

- **`mockApi.ts`:** `/api/spend` adds the empty `overhead` object (zeros,
  empty arrays), which is what the API answers an account with none.
- **`packages/api-contract`:** the "spend, valid token" case adds
  `overhead: expectObject` and `overhead.sessions_with_overhead: 0`. It runs
  against both the API and the mock, so the two can't drift. The DELETE is a
  machine route, and api-contract has no machine cases (ONL-374 §12), so it
  is tested in `routes/session-overhead.test.ts`, auth included.
- **`seed-dev`:** compass, cartographer, librarian and tribunal rows on the
  seed laptop's sessions. Tribunal's Opus `stop_judge` shows the Opus-heavy
  case. One row has `unmeasured` set, and one has a `mixed` model, so every
  note draws under `pnpm dev`. `fixtures.test.ts` holds each to
  `isValidOverhead`.

## 8. Source guards

A new section in `scripts/source-guards.test.sh`, modeled on ONL-368's:

- The CLI's `OVERHEAD_PLUGINS` and `OVERHEAD_PURPOSES` are the same sets as
  plugin-health's.
- `OVERHEAD_PURPOSES` equals the `purpose` enum in all three `onlooker.llm.*`
  definitions in `packages/schema/schemas/payload/plugins-ops.json`, so a new
  purpose can't arrive unbucketed.
- `LLM_EVENTS` is exactly the three `onlooker.llm.*` types.
- `overhead.ts` reads no payload field outside §3's list. In particular,
  `duration_ms` isn't read.
- `MAX_OVERHEAD_ROWS` matches between the CLI and the API.

## 9. Decisions to confirm

1. **Plugin list:** the nine emitters, echo out, anything else `(other)`.
   Recommended.
2. **Share over paired sessions only** (§6). The alternative is every
   session in the period, which misreads whenever one switch was on before
   the other. Recommended.
3. **No `duration_ms`.** The wrapper sends it, but this category is spend,
   and a call's wall time is ONL-368's subject. It would also add the first
   duration to a table priced in dollars. It can join timing later as a run
   kind. Recommended to leave out.
4. **Overhead stays out of the day, repository, model and top-session
   breakdowns** (§6). Recommended: it keeps the session estimate exactly
   what it is today. Each of those could gain an overhead series later.

Out of scope, possibly worth issues later:

- a session's overhead on the session detail page;
- per-repository overhead;
- ecosystem `docs/data-and-cost.md`'s "Other network traffic" row for
  `onlooker overhead`, which Phase 2 drafts but doesn't make, as ONL-374 did.

## 10. Tests (Phase 2)

- **CLI:**
  - `overhead.test.ts`:
    - each fallback in §3;
    - a failed call with tokens counted;
    - a timed-out call unmeasured;
    - an unknown plugin and purpose bucketed;
    - the `long` flag at one turn and at four;
    - the 32-row merge;
    - a `duration_ms` and a stray prompt-like field absent from the
      output.
  - `overhead-command.test.ts`, mirroring `plugin-timing-command.test.ts`.
  - `overhead-sync.test.ts`:
    - no `onlooker.llm.*` payload is read and nothing is sent until the
      switch is on;
    - a pending clear blocks sending.
  - A test pinning §1's invariant: a session whose only transcript is a
    nested one (an id absent from the log) gets no `usage`, while its
    `onlooker.llm.*` event reaches the parent's `overhead`.
- **API:**
  - `session-overhead.test.ts`: the validator, one case per rule; write,
    replace and clear.
  - The DELETE route, with auth.
  - `readSpend` with overhead: the paired share, filters, unpriced `mixed`.
  - A query-plan test that the new column uses
    `session_overhead_session_idx`.
- **db:** the table count, schema drift, and the account-deletion row.
- **plugin-health:** the vocabularies and `isValidOverhead`.
- **Web:**
  - `lib/overhead.test.ts`: leads, notes, and every purpose labeled.
  - SpendPage tests for the four states in §6's table.
- **Contract and mock:** §7.
- **Browser:** Spend against the seed, in night and day mode, at phone
  width.

## 11. Built differently from this spec (Phase 2)

- **A plugin's or purpose's `usd` is always a number:** the priced tokens'
  estimate, with `unpriced_tokens` beside it. By-model's `null` would hide
  the priced part of a plugin that made one `mixed` call. A purpose row with
  no priced token at all reads "No list price".
- **Purposes are always-visible sub-rows** under each plugin in one table,
  not rows that open. A table with collapsible rows needs its own keyboard
  handling for no gain at nine plugins.
- **The status label is `Overhead:`.** `Plugin overhead:` would break the
  ten-column alignment `status` pads every label to.
- **`overhead` is optional on the web's `Spend` type,** so a response from
  an API older than this change reads as none on record.
- **The seed puts overhead on the laptop only,** the machine with usage on,
  so the share draws. "Usage off, overhead on" is covered by page tests
  rather than the seed.
- **`overheadOf` takes the plugin from the envelope as an argument,** so the
  read is one function. eventlog.ts passes `record.plugin`.
- **`expected-schema.ts` is generated from `packages/db/dist`.** A stale
  build regenerates it without the newest tables, which here dropped six.
  Run `pnpm --filter @onlooker/db build` before
  `generate:expected-schema`.
- **The lead reads "added about $A, or B% of the $T that the N sessions
  with both counts cost in all"**, not §6's two sentences, which read badly
  on the page.
- **A plugin with no priced token reads "No list price"**, not $0.00, on its
  own row as on its purposes'. Seen in the browser on the seed's librarian
  jury, which is all `mixed`.
- **Checked in the browser** against the seed, in night and day mode, and
  at 390px. At that width the page doesn't scroll sideways. The table
  scrolls inside its own wrapper, as By repository does, and purpose labels
  wrap.

## 12. ecosystem `docs/data-and-cost.md` (drafted, not made)

Drafted against ecosystem `origin/main` at `d813b6ad`. The doc lives in
another repository, so these edits are yours to make.

1. **"At a glance"**, after the quality sentence (line 39):

   > What each plugin's own model calls used (calls and token counts by
   > plugin, purpose and model) leaves your machine only if you run
   > `onlooker overhead on`. The prompts, replies and error text never do.

2. **"The shared event log"**, after the quality paragraph (around line 89):

   > With `onlooker overhead on`, it reads the three `onlooker.llm.*` events
   > each plugin model call emits, and sends per session how many calls each
   > plugin made, for which purpose, with which model, how they ended, and
   > their token counts. It never reads their duration.

3. **"Other network traffic"** (line 181): add "plugin model-call counts"
   to the list of what summaries carry when turned on, and
   `onlooker overhead off` to the switches that delete what they sent.

4. **"Turning things down"** (line 193): add `onlooker overhead` to the
   switches named, and make "either of those two" read "any of those".
