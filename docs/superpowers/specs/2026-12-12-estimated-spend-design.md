# Estimated spend from per-session token counts (ONL-343)

Onlooker has no cost or token data. This collects token counts per session
on the machine, opt-in, syncs them, and estimates cost at API list prices when
the numbers are read. Dollars are never stored.

## What the code and the disk say (Step 0)

### Where usage is

- **The event log carries none.** Over the last 40,000 lines of one machine's
  log, the only spend-shaped events are bursar's. `bursar.session.recorded`
  carries `model` and nothing else unless governor is installed.
  `bursar.rollup.surfaced` is a per-project rollup with a dollar figure bursar
  computed itself, which would be storing dollars.
- **Claude Code's transcript has it.** It lives at
  `$CLAUDE_CONFIG_DIR/projects/<slug>/<session>.jsonl`, and each subagent writes
  `<session>/subagents/agent-*.jsonl` beside it. Every `assistant` record's
  `message` carries `id`, `model` and `usage`. The `usage` holds
  `input_tokens`, `cache_creation_input_tokens` (split in `cache_creation` into
  `ephemeral_5m_input_tokens` and `ephemeral_1h_input_tokens`),
  `cache_read_input_tokens`, `output_tokens`, `speed`, `service_tier` and
  `inference_geo`.

**Choice:** the transcript. The reader reads `message.id`, `message.model`,
the token counts and those three price modifiers, and nothing else. A line is
parsed only if it contains `"usage"`, and an assistant record's content is
never touched. Nothing calls the network.

Measured 2026-12-12 over every transcript on one machine: 7,078 files,
35,590 usage records, 17,465 distinct requests.

### Double counting

- **Within a transcript.** One request is written once per content block, so
  its `message.id` repeats: 1,238 lines for 460 requests in one session. Across
  all 35,590 records, a repeated id never carried different numbers. Usage is
  folded once per `message.id`, and the last occurrence wins, so a streamed
  record that grew would count at its final size. Tested.
- **Across sessions.** No `message.id` appears in two sessions' transcripts, so
  a resumed session doesn't copy its history's usage.
- **Subagents** are counted in the session that ran them. Their records carry
  the parent's session id (200 of 200 checked) and are marked `isSidechain`.
  A subagent's tokens are spent by that session. They are 10,478 of the 35,590
  records.
- **Spawned sessions** (`claude -p` from a hook, ONL-221) have their own
  session ids and transcripts, and count as themselves.
- **Compaction is not counted.** The call that writes a compaction summary
  leaves no assistant record with usage, nor do Claude Code's own side calls.
  An estimate runs low by whatever those cost, and the Spend page says it
  counts what transcripts record.

### Partial transcripts

- **A running session** gets the usage written so far, and each sync
  recomputes the whole session from its transcript and replaces what's stored.
  That makes re-syncing idempotent.
- **A missing or unreadable transcript** sends no `usage` field, which means
  "leave what's stored". A transcript that was read once and later rotated
  keeps its last count. A session never read shows no usage, never $0.
- **Usage turned on halfway through a session:** the transcript holds the
  whole session, so the whole session is counted.
- **Which transcripts:** those under `CLAUDE_CONFIG_DIR` when it's set, else
  `~/.claude`. A machine with several config directories only finds the
  sessions of the directory `sync` runs under, and the others keep what an
  earlier sync stored. `onlooker usage status` names the directory.

### Re-sync and history

`POST /machine/sessions` is an idempotent upsert per `(machine_id, session_id)`,
and `sync` resends every session from the last 7 days. The first sync after
`on` therefore counts usage for that whole window. Older sessions get none.

### Storage shape

A child table, `session_usage`, with one row per `(session, model, variant)`
and five integer columns. It's shaped like `session_projects`: replaced whole
on each report and cascading from the summary.

The Spend page sums by day, repository, model and session. A JSON column
would mean `json_each` over every session in the period for every one of
those. A table lets D1 `SUM` the counts grouped by `(model, variant)` plus
whichever dimension, and prices are applied to that handful of rows in
TypeScript. Pricing per `(model, variant)` is linear, so pricing the sums
equals summing the prices.

### Three deviations from the brief, all for accuracy

1. **Five categories, not four.** A cache write costs 1.25x base input for a
   5-minute cache and 2x for a 1-hour one. On this machine, 79M of 110M
   cache-write tokens were 1-hour writes. One `cache_write` column can't be
   priced correctly, so there are `cache_write_5m` and `cache_write_1h`.
2. **Usage is keyed by model plus variant.** Some prices are set per request
   rather than per model:
   - Claude Haiku 5.5 charges a higher rate for a whole request whose prompt is
     over 100,000 tokens.
   - Fast mode doubles Opus 5.5 and Opus 5.
   - `inference_geo: "us"` adds 1.1x.

   A model-only total loses which requests those were. The CLI records the
   facts per request, and the server's table prices them. A key is
   `model` or `model@variant`, where the variant joins, sorted with `+`:
   - `fast`, when `speed` is `"fast"`;
   - `long`, when the prompt (input plus cache writes plus cache reads) is
     over 100,000 tokens, recorded for every model and not only Haiku 5.5;
   - `us`, for `inference_geo: "us"`;
   - `other`, for any `speed`, `service_tier` or geo value not recognized.

   `other` is never priced, so an unknown modifier shows as "no price for this
   model" instead of a guess.
3. **`off` deletes rather than sending null**, as `session-titles off` does
   (ONL-340). A null only reaches the 7 days a sync resends, and usage is kept
   for 180. `off` calls `DELETE /machine/session-usage`. If that fails, each
   later sync retries it first and sends no usage until it lands. With usage
   on, `usage: null` still clears a single session.

### Repository attribution

Each session's cost is split across repositories by event share. A repository
gets `event_count / session event_count`. The remainder, which is the events
no repository was attributable to, goes to "No repository" with the sessions
that touched none. That way the per-repository column adds up to the total.
The Spend page says: "A session that touched several repositories is split by
each one's share of its events."

## The privacy boundary

1. **Opt-in, off by default.** `onlooker usage on|off|status`, stored as `usage`
   in `cli.json`. `on` prints what is sent: "token counts per session, by
   model; no prompts, no replies".
2. **Read apart from the summarizer.** `summarizeSessions` still never sees a
   payload or a transcript. `sync` builds a `session_id -> usage` map from the
   transcripts only when usage is on, and hands the summarizer the finished
   map, the way it hands over `titles`.
3. **Counts only.** `usage.ts` is pure. It takes a record already narrowed to
   `{ id, model, counts, speed, tier, geo }` and drops any count that isn't a
   non-negative safe integer. Each session category is capped at 10^12.
4. **Re-validated.** The API holds keys to a model-id pattern and a known
   variant set, allows at most 32 keys a session, and accepts integers from 0
   to 10^12 only.
5. **Private to the owner.** Usage is read through the same `user_id`-scoped
   queries as the rest of a session, and it isn't written to logs, errors or
   Sentry. A test checks that a refused report's message doesn't echo it.

## Prices

`apps/api/src/pricing.ts` holds USD per million tokens for the five categories,
from https://platform.claude.com/docs/en/about-claude/pricing, read on
2026-12-12 (`PRICES_AS_OF`). The page shows no last-updated date. `costOf`
returns `{ usd, unpriced }`, and a key with no row is never guessed. Each
variant applies as the page states:

- `long`: only Haiku 5.5 has its own row, and every other model costs the same.
- `fast`: the page gives Opus 5.5 and Opus 5 input and output rates, and says
  the cache multipliers apply on top. Their fast cache rates are derived as
  1.25x, 2x, and 0.05x of the fast input rate, and nothing else is priced in
  fast mode.
- `us`: 1.1x on every category, for models from 4.6 on.

## Decided while building

- **Transcripts are found by session id**, by listing `projects/*/`, not by
  rebuilding Claude Code's directory slug from a working directory. Only lines
  containing `"usage"` are parsed, and `narrow` keeps the id, model and
  numbers before anything else sees the record.
- **One config directory per sync**: `CLAUDE_CONFIG_DIR`, else `~/.claude`.
  Sessions run under another config directory are not counted; `onlooker
  usage on` prints the directory it reads.
- **A cache write with no 5-minute/1-hour split** is counted under an `other`
  key, so its tokens stay visible and are never priced. None was seen in the
  36,028 records measured.
- **More than 32 keys** merge their smallest into `unknown@other`, keeping
  every token and pricing none of the merged ones.
- **A transcript that can't be read sends no `usage` field**, which keeps what
  was stored. Reading failures never stop the sessions being reported; sync
  says "Token counts not read" instead.
- **"Partial period"** on Spend is the sessions in the period with no counts
  (before `usage on`, or from a machine without it), said in a sentence. The
  page can't tell "usage off" from "no usage yet", so the empty state names
  the command either way.
- **Nav icon: Cash**, added to `UNPLATED_ICONS`. Measured 41% at worst (day
  panel and day ground) against the 25% floor; Coin was 31%.
- **Projects' cost is over every session on record**, Spend's over the chosen
  period, so the two differ by design.
