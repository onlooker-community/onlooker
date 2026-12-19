# Derived metrics from data already collected

**Status:** Phase 1, design for review. No code yet.
**Issue:** ONL-377.

## 0. The goal, and what this design does not do

The goal is to add these metrics to the web app:

- cost per commit and cost per prompt;
- cache efficiency;
- failure rate per tool and per shell program;
- steering load: prompts per tool call and per commit;
- a weekly trend of repeated-failure loops.

Every metric is built from tables the hosted app already stores. Nothing changes in the CLI, the schema or the migrations, and no new opt-in switch is added. Because no new data leaves a machine, `scripts/source-guards.test.sh` needs no new section.

One metric can't be built as asked. A failure **rate** per shell program needs a count of calls for each program, and nothing records one (§1.4). §4.5 shows failure counts by program instead, and §10 names the follow-up issue that would add the denominator.

## 1. What each field holds (confirmed by reading the code)

### 1.1 `session_summaries` (`packages/db/src/schema.ts:532`)

- **`prompts`** is NOT NULL with a default of 0. The CLI counts one per `session.prompt` event (`apps/cli/src/sessions.ts:416`). A recorded 0 can mean either of two things:
  - no person typed anything, which is the case for a session started by a script or another session;
  - the prompt hook didn't fire.

  The data can't tell those two apart, so §2 treats a 0 as unknown whenever it would be a denominator.
- **`subordinate`** is nullable:
  - 1 when another session or a script started the session;
  - 0 when a person did;
  - null when it's not known.

### 1.2 `session_usage` (`schema.ts:692`)

- One row per (model, variant) holding token counts by category. It holds no dollars: the API prices the counts when it reads them, using `apps/api/src/pricing.ts`.
- A session with no rows has no usage on record. That is not $0.

### 1.3 `session_git` (`schema.ts:1010`)

At most one row per session. It is sent only after `onlooker git-context on`.

`commits_during` comes from `countsFor` in `apps/cli/src/git-context.ts:534`. It is a count only when all of these hold:

- the session's start head is known;
- the branch never switched;
- no parent session started it;
- the end head descends from the start head;
- no other session overlapped it in the same working tree.

Otherwise it is **null**.

Two details matter later:

- Commits by the session's own descendants count toward it.
- It counts commits only in the session's own repository (`project_key`, the one `session.start` named), even if the session touched other repositories too.

### 1.4 `session_tools` and `session_tool_marks` (`schema.ts:736`, `:779`)

**`session_tools`** holds `(tool, calls, failed)` per session.

- A failure means `is_error` and not denied. Denied calls aren't counted at all (`apps/cli/src/tool-usage.ts:144-157`).
- A session keeps at most 64 tool names. Past that, the rest go into `(other)`.
- MCP tool names (`mcp__<server>__<tool>`) are names the user chose.

**`session_tool_marks`** holds only:

- the failing calls;
- the first pass after a failing run of the same (tool, fingerprint) (`tool-usage.ts:203-221`).

It holds no other passes, and it is capped at 100 marks per session.

`program` is the first word of a Bash command if that word is on the `PROGRAMS` allowlist, and null otherwise. It appears **only on marks**. So, per program:

- failures are known, but only as a lower bound when the session's marks were capped;
- the number of calls is not known at all.

### 1.5 What the web reads today

| Source | Has | Lacks |
|---|---|---|
| `GET /api/sessions`, pages of up to 200 | `prompts`, `subordinate`, `usage`, `cost`, `git` (with `commits_during`) | `tools` |
| `GET /api/sessions/:m/:s` | all of the above plus `tools` (`viewOf`: `repeats`, `cut`) | — |
| `GET /api/spend` | period aggregates: `tokens` by category, `usd`, by day, repository and model | anything per commit, prompt or tool |

**Libs:**

- `lib/spend.ts` already has `cacheShare` (cache reads over all input), which Spend shows as "of input read from cache".
- `lib/sessionTools.ts` defines a loop as a run of `LOOP = 3` or more. A cut run is never "the loop" in the session lead.
- `lib/pluginTrend.ts` sets the minimum sample:
  - it compares the last `PERIOD_WEEKS = 4` weeks against the 4 before;
  - `MIN_SESSIONS = 5` sessions are needed in each period;
  - a change under `FLAT_POINTS = 5` points counts as flat;
  - the API sends counts, and every rate and sentence is made in the browser.
- `lib/sessionRollup.ts`'s `countedSessions` leaves out subordinate sessions with `!== true`, so unknown sessions stay counted.

**Why a browser-only computation is ruled out for every metric:**

- The sessions list is paged, so a ratio built from the loaded rows would describe the loaded rows and not the period. The `complete` flag in `rollupSessions` exists because of this.
- Tool rows never appear on the list at all.

So every metric that spans the whole period gets its sums from the API, and the browser does the division.

## 2. Rules that apply to every metric

1. **Sums, never averages of ratios.** Each ratio is Σ numerator ÷ Σ denominator over the sessions in its basis, as `pluginTrend`'s `period()` computes it. One short session can't swing the figure. One very large session can, so the "What is counted" note says the figure is a total over a total.
2. **Unknown is not zero.**
   - A session missing either side of a ratio is left out of both sides. It is counted under a named reason in `left_out`.
   - The page states how many sessions the figure covers, out of how many in the period.
   - A known 0 stays in the basis. For example, `commits_during = 0` with usage on record is spend that produced no commit, and it belongs in cost per commit.
3. **Partly priced usage is left out of dollar ratios.** A session whose usage includes a key the price table doesn't cover is excluded as `partly_priced`. Pricing only its covered keys would understate the numerator. Spend's own totals keep their present rule.
4. **Subordinate sessions (`subordinate === true`) are left out of every per-prompt and per-commit ratio** as `spawned`:
   - their prompts come from code;
   - their `commits_during` is null by construction.

   Unknown sessions (`subordinate === null`) stay in, matching `countedSessions`.
5. **Plugin overhead (ONL-376) stays out of every figure**, as §9 of its spec decided for Spend's breakdowns.
6. **Minimum sample.**
   - A ratio is stated only when its basis has at least **`MIN_SESSIONS` = 5** sessions. Below that, the page gives the raw counts and says "too few sessions to say".
   - A per-tool rate needs at least **`MIN_CALLS` = 20** calls.
   - A trend direction uses `trendOf` itself: 4 weeks against 4, at least 5 sessions in each period, and 5 points or more to count as a change.
7. **The API sends sums and counts; `apps/web/src/lib` divides and writes the sentences**, as `pluginTrend` does. The one exception is dollars, which only the server can price.

## 3. Spend: cost per commit, cost per prompt and the cache

### 3.1 Definitions

Let *P* be the period's sessions under the page's filters, the same set `readSpend` reads.

**Cost per commit**

- Basis: sessions in *P* where:
  - usage is on record and fully priced;
  - the session isn't subordinate;
  - a `session_git` row exists;
  - `commits_during` isn't null;
  - with a project filter on, the row's `project_key` is one of the filtered projects (§3.3).
- Value: Σ usd ÷ Σ commits_during.
- If Σ commits_during is 0, there is no figure. The page says "No commits from these N sessions, which cost $X."

**Cost per prompt**

- Basis: sessions in *P* where:
  - usage is on record and fully priced;
  - the session isn't subordinate;
  - `prompts > 0`.
- Value: Σ usd ÷ Σ prompts.

**Cache read share** is unchanged: `cacheShare(spend.tokens)`.

**Cache saving**

- It is computed over priced usage keys only, using each key's own rates, so that fast mode, long-context and the per-model read multipliers all come out right. Rates are in USD per million tokens. For each key:
  - `saved = cache_read × (input − cache_read rate) / 1e6`. This is what the cache reads would have cost as fresh input, less what they did cost.
  - `premium = cache_write_5m × (w5m − input) / 1e6 + cache_write_1h × (w1h − input) / 1e6`. This is what writing to the cache cost over sending the same tokens as fresh input.
- `net = Σ saved − Σ premium`.
- Shown as: "Reading from the cache saved about $S at list prices. Writing to it cost $W more than plain input, so the cache came out $N ahead." If net is negative, the wording changes to "behind".

**Reads per written token**

- Σ cache_read ÷ Σ (cache_write_5m + cache_write_1h), computed in the browser from `spend.tokens`.
- No figure when nothing was written.

### 3.2 API: an optional `efficiency` object on `GET /api/spend`

`readSpend` already reads every session in the period with its folded usage. It gains three columns:

- `s.prompts` and `s.subordinate`;
- the session's git fields, through a `LEFT JOIN session_git g ON (g.machine_id, g.session_id) = (s.machine_id, s.session_id)`. That join uses the git table's primary key, and gives `g.project_key` and `g.commits_during`, plus `g.session_id IS NOT NULL` as `has_git`.

It folds the result into:

```ts
interface SpendRatio {
  /** Sessions in the basis. */
  sessions: number;
  usd: number;
  /** Commits or prompts, the ratio's denominator. */
  count: number;
}
interface SpendEfficiency {
  per_commit: SpendRatio & {
    left_out: {
      no_usage: number;
      partly_priced: number;
      spawned: number;
      no_git: number;
      commits_unknown: number;
      other_repository: number;
    };
  };
  per_prompt: SpendRatio & {
    left_out: {
      no_usage: number;
      partly_priced: number;
      spawned: number;
      no_prompts: number;
    };
  };
  cache: { saved_usd: number; premium_usd: number };
}
```

How `left_out` is counted:

- Each session that is left out is counted under its **first** failing reason, in the order listed. So `sessions + Σ left_out = sessions_in_period`, and a test pins that identity.
- In the web's `Spend` type, `efficiency` is optional, as `overhead` is, so a response from an older API reads as "not on record".

### 3.3 Two decisions to confirm

- **Project filter and commits.** A session can touch repository A while its `session_git` row is for repository B. Under a filter on A, its commits belong to B. I propose leaving it out as `other_repository` rather than counting B's commits against A's spend. With no project filter, nothing is left out for this reason.
- **Spawned sessions' spend.** Leaving out sessions that a script or another session started keeps the ratio about work a person drove. The cost is that the figure leaves out spawned spend. `left_out.spawned` is stated on the page, so the reader can see how much was left out.

### 3.4 Pure functions in `apps/web/src/lib/efficiency.ts` (tests first)

- `costPerCommit(e)` and `costPerPrompt(e)` return one of:
  - `{ kind: "figure", usd, per, sessions }`;
  - `{ kind: "thin", sessions, usd, count }`, below `MIN_SESSIONS`;
  - `{ kind: "none", sessions, usd }`, when the denominator is 0;
  - `{ kind: "unknown" }`, when there is no basis.
- `leftOutNote(left_out, kind)` gives one sentence naming the two largest reasons. For example: "Leaves out 14 sessions: 9 without git context, 5 started by another session."
- `cacheSaving(cache)` returns the sentence above, or null when both figures are 0.
- `readsPerWrite(tokens)` returns a number or null.

### 3.5 Page placement

There is a new section between "This period in numbers" and "Day by day". Its heading is **"What it bought"**, and it contains:

- a `StatBand` with three stats: per commit, per prompt, and reads per written token;
- the `leftOutNote` lines under the band;
- the cache-saving sentence under the band.

The existing "of input read from cache" stat stays where it is.

`WhatIsCounted` gains one line saying that the ratios are totals over totals, leave out spawned and partly priced sessions, and exclude plugins' own calls.

The section isn't shown at all when `efficiency` is absent or both ratios are `unknown`. When there is no git context, Spend says so and names the switch, the way `OverheadOff` does.

No chart is added here. A ratio's day-by-day series would be thin on most days and would invite reading noise as a change.

## 4. A tools view: failure rates, programs, steering and loops

### 4.1 Where it lives

A fourth Session tab is added, **"By tool"**, at `/sessions/tools`. It's added to `SessionViewTabs` in `components/ViewTabs.tsx` beside List, By time and By starter. A sibling tab keeps the header at six links (ONL-372). The page is `pages/SessionsToolsPage.tsx`.

### 4.2 API: a new `GET /api/tools?days=7|30|180&tz=&machine=&project=`

The period and filters are the same as Spend's, parsed by the same validators. The response:

```ts
interface ToolsReport {
  days: 7 | 30 | 180;
  from: string;
  to: string;
  sessions_in_period: number;
  /** Sessions with tool rows on record. */
  sessions_with_tools: number;
  /** Top 20 by calls, then one "(other)" row for the rest. */
  tools: { tool: string; calls: number; failed: number; sessions: number }[];
  programs: {
    /** Failing Bash marks by program, most first; null = not on the allowlist. */
    failures: { program: string | null; failures: number; sessions: number }[];
    /** Σ failed for the Bash tool, the figure the marks are a part of. */
    bash_failed: number;
    /** Sessions whose marks hit the cap, so their counts run low. */
    capped_sessions: number;
  };
  steering: {
    per_call: {
      sessions: number;
      prompts: number;
      calls: number;
      left_out: { no_tools: number; spawned: number; no_prompts: number };
    };
    per_commit: {
      sessions: number;
      prompts: number;
      commits: number;
      left_out: {
        spawned: number;
        no_prompts: number;
        no_git: number;
        commits_unknown: number;
        other_repository: number;
      };
    };
  };
  /** Twelve weeks, oldest first, whatever `days` is. */
  loops: {
    week_start: string;
    sessions: number;
    looped: number;
    unrecovered: number;
  }[];
}
```

**Tool names.** Each session already capped its own tool names at 64, with an `(other)` bucket. The account-wide list is capped again here at 20 rows plus `(other)`. That second cap keeps chosen MCP names bounded on the page and in the payload, by the same rule the tool table follows. A session's own `(other)` rows fold into the account-wide `(other)`.

**Queries.** There are three, all scoped by `s.user_id`:

- the period's sessions joined to their `session_tools` sums and git row;
- the period's Bash failure marks grouped by `program`;
- the 12-week marks read for loops (§4.6).

Each gets a query-plan test, like `session-projects-query-plan.test.ts`, so that each uses `session_summaries_user_started_idx` and then a per-session index.

### 4.3 Steering load

**Prompts per tool call**

- Basis: sessions with tool rows on record, not subordinate, and with `prompts > 0`.
- Value: Σ prompts ÷ Σ calls.
- Shown inverted, because the inverse reads better: "One prompt for every 23 tool calls." The stored and tested ratio is still prompts per call, as asked.

**Prompts per commit**

- Basis: the same git basis as cost per commit, but with no usage requirement, plus `prompts > 0`.
- Value: Σ prompts ÷ Σ commits.
- If Σ commits is 0, there is no figure.

A trend direction for either one is out of scope. A later version could add one with `trendOf`'s thresholds.

### 4.4 Failure rate per tool

- For each tool row, the rate is `failed ÷ calls`, summed across the period. It is shown as a rate only when `calls ≥ MIN_CALLS`. Below that, the page shows "2 of 9" with "too few calls to give a rate".
- Rows are ordered by failures, highest first, then by calls.
- Each tool's label comes from `toolLabel`.
- `(other)` reads "Other tools", and is never ranked above a named tool.

### 4.5 Shell programs: failures, not a rate

The heading reads **"Bash failures by program"**, not "failure rate".

- Each row gives the program's failures and the number of sessions they came from, plus its share of Bash failures (`failures ÷ bash_failed`).
- The `null` row reads "Programs not on the list", which is the existing allowlist's "(other)".
- When `capped_sessions > 0`, a note says "In N sessions the CLI kept only its first 100 marks, so these counts run low."
- One line under the table says why there's no rate: Onlooker records the program only on a failing call.

### 4.6 Weekly trend of repeated-failure loops

**Week buckets** are the 12 Monday-start weeks in the reader's zone, from `apps/api/src/utils/weeks.ts`'s `windowWeeks` and `readFrom`, the same as Plugins and Gates.

Each week counts:

- **`sessions`**: sessions in that week that have tool rows on record. This is the denominator. A session with no tool data is unknown and isn't counted.
- **`looped`**: sessions with at least one run of 3 or more consecutive failures of the same (tool, fingerprint). This is the `LOOP` threshold from `lib/sessionTools.ts`.
- **`unrecovered`**: sessions with a loop that ended without a pass and wasn't cut.

**The cut-run decision.** A cut run is still a loop: the failures happened, and only the recovery is unknown. This is deliberately not the session lead's rule. The lead's "never the loop" is about picking a recovered or unrecovered loop to tell as a story. A cut run counts toward `looped` and never toward `unrecovered`.

**One definition of a run.** The run-finding loop is pulled out of `viewOf` in `apps/api/src/db/session-tools.ts` into an exported `runsOf(marks)`. Both the session page and this trend call it, so they can't disagree. The query reads only `machine_id, session_id, seq, tool, fingerprint, failed` for the window, in `seq` order.

**Cost to confirm before building.** There are at most 100 marks per session. A heavy account might have about 1,500 sessions with tool data in 12 weeks, so the worst case is 150k rows. I'll measure the real spread of marks per session first. If the 95th percentile makes this costly, the fallback is a SQL window function that returns one row per session, and the shared `runsOf` would then live in a test fixture that both are checked against.

**Browser side.** `lib/toolTrend.ts`:

- maps `loops` to `PluginWeek` (`{ week_start, sessions, failed_sessions: looped }`);
- reuses `trendOf`, `weeklyRates` and `FailureRateChart` unchanged.

A `loopFinding(trend)` mirrors `detailFinding` in counts: "Loops in 6 of 41 sessions over the last 4 weeks, up from 2 of 38." It says "too few sessions to call" when `thin`.

### 4.7 Page layout and lead

The lead is one sentence, following the pattern of leading with findings in natural language. It names the tool with the most failures and the loop direction. For example: "Bash failed 212 of 1,940 calls (11%) over the last 30 days, and loops rose from 2 of 38 sessions to 6 of 41."

Below the lead, in order:

1. Loops: chart and finding.
2. Failure rate by tool: a table with a `ShareBar`-style bar.
3. Bash failures by program.
4. Steering: a `StatBand` with two stats.
5. "What is counted".

When no session has tool data, the page has an empty state naming `onlooker tool-usage on`.

## 5. Home

I propose no change in this phase.

- Home's panels read the week's sessions from the list endpoint, which has no tool rows. A Home line about loops or tools would need a second request just for that one sentence.
- Spend's per-commit figure would need git context and usage, which many accounts don't have.

If you want one, the cheapest is a loop-trend line linking to `/sessions/tools`. It would come from a `GET /api/tools?days=7` call the Home page already waits on in parallel. I'd rather wait until the page has been used for a while.

## 6. Mock and api-contract

- **`apps/web/src/api/mockApi.ts`:**
  - `/api/spend` gains an `efficiency` object with zero sessions in both ratios, and `left_out` all zero.
  - `/api/tools` returns `sessions_with_tools: 0`, empty lists and twelve zero weeks.

  The mock stays an empty account, as `/api/plugins` does. The seeded API is where data shows.
- **`packages/api-contract`:**
  - The "spend, valid token" case adds an `efficiency` subset.
  - A new "tools, valid token" case is asserted against both the real API and the mock.
  - So are the `invalid_period` 400 and the unauthenticated 401.
- **Seed (`apps/api/scripts/seed-dev/fixtures.ts`):** git rows on some laptop sessions, with:
  - some `commits_during` of 0;
  - some null;
  - one for another repository, so the other-repository case shows up under a project filter.

  The seed also gets marks that make one loop that recovers, one that doesn't, and one cut run.

## 7. Tests (Phase 2, tests first)

**Web lib:**

- `efficiency.test.ts`: every `kind`; `MIN_SESSIONS` exactly at 5 and at 4; Σ commits 0; ordering in `leftOutNote`; the sign of `cacheSaving`.
- `toolTrend.test.ts`: the mapping to `PluginWeek`; the wording of thin, worse, better and flat.
- `toolRates.test.ts`: `MIN_CALLS` at 20 and 19; `(other)` last; the program share.

**API:**

- `readSpend` efficiency:
  - `sessions + Σ left_out === sessions_in_period`;
  - first-reason ordering;
  - partly priced sessions excluded;
  - `other_repository` only under a project filter;
  - cache saving checked by hand against pricing for one key per variant.
- `readTools`:
  - the 20 + `(other)` cap;
  - week bucketing across a zone boundary;
  - a cut run counts as looped but not unrecovered;
  - `runsOf` agrees with `viewOf` on the existing `session-tools.test.ts` fixtures;
  - query-plan tests.

**Pages:** `spend-page.test.tsx` covers the new section's states. A new `sessions-tools-page.test.tsx` covers the empty state, a thin trend and the capped note.

**Contract:** as in §6.

## 8. Not in scope

- Any new collection (§10).
- Per-repository or per-model breakdowns of the ratios.
- Trend directions for cost per commit, cost per prompt or steering.
- Home (§5).

## 9. Decisions for you

1. **Under a project filter, leave out sessions whose commits are in another repository** (§3.3). The alternative counts B's commits against A's spend.
2. **Leave spawned sessions out of every per-prompt and per-commit ratio**, and state how many were left out (§2.4).
3. **Leave partly priced sessions out of the dollar ratios** (§2.3).
4. **Count a cut run as a loop, but never as unrecovered** (§4.6).
5. **Name the program section "failures", not "rate"**, and file the denominator as a separate collection issue (§4.5, §10).
6. **Put tools under a new "By tool" Session tab**, not on Plugins or as a seventh header link (§4.1).
7. **Make no Home change yet** (§5).

## 10. Issues to file

- **This work** is filed as ONL-377, on the branch `meagan/onl-377-derived-metrics`.
- **Follow-up, only if you want a real per-program rate.** Suggested title: "tool-usage: count Bash calls per allowlisted program". This one *is* new collection:
  - It would add `(program, calls, failed)` rows under the existing `tool-usage` switch.
  - The names would come from the same `PROGRAMS` allowlist, with no other free text.
  - It would need a source-guard update.

  Until then, §4.5 stays as failure counts.

## 11. As built (Phase 2)

All seven decisions in §9 were approved as written. The build departed from the text above in these places:

- **The marks cost wasn't measured.** §4.6 planned to measure marks per session before building. I had no read access to production, so I didn't. What stands in its place:
  - query-plan tests show that both reads go through `session_summaries_user_started_idx` and each table's per-session index;
  - dropping `session_tool_marks_session_idx` makes the test fail, which proves it by ablation.

  If the read turns out slow on a heavy account, the SQL-window fallback in §4.6 still applies.
- **`FailureRateChart` gained an optional `words` prop**, for its caption, hidden-table column and note. Its defaults are the Plugins page's words, so that page doesn't change. The loop chart passes "Sessions with a loop".
- **The By tool page filters by period and machine only.** `GET /api/tools` takes `project` as Spend does, but the page doesn't offer it yet.
- **`judge` and `formatRatio` live in `lib/efficiency.ts`.** Steering reuses them, so Spend's ratios and the tool page's ratios share one set of thresholds.
- **`periodQuery` in `routes/sessions.ts` validates both `/api/spend` and `/api/tools`.** `mockPeriodQuery` mirrors it in the mock.
- **A new source guard** keeps the web's `LOOP` equal to the API's `LOOP_FAILURES`.
- **The seed** gives every laptop session git context. It also gives the laptop's every-other-day cartographer sessions tools and marks:
  - loops happen in every other session in the last four weeks, and one in five before, so the trend reads worse;
  - the session 13 days ago (`CUT_LOOP_DAY`) ends in a cut loop.
- **Browser check** against the seed, at desktop width and at 390px. It found one bug: the tool and program row headers were centered, because a `th` centers its text by default. It's fixed.
