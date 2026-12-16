# Plugin run times on the plugin pages (ONL-368)

Onlooker counts plugin events by role but records no timing, so a plugin that
is getting slower without failing is invisible. This records, per session and
only when the person turns it on, how long each plugin run took, and shows the
typical and slowest-typical run on the Plugins list and the Plugin page.

Decided with the user on 2026-12-15:

- **Skips are read as a flag.** The duration callback also reads whether a
  completion was a skip, and keeps only that boolean.
- **Successful runs only, for now.** No failed run carries a duration (below).
  The wire and the table keep a `failed` slot so it fills in once plugins send
  one (ONL-369).

## Step 0 answers

Measured on 2026-12-15 over the whole local event log: the live file and four
monthly segments, 166,129 events.

### Where timing exists

Every duration is a `duration_ms` field in an event's payload. No plugin event
carries a start and end pair with a shared run id that isn't already timed, and
none carries only a timestamp that could be paired. So every plugin is case (a)
or case (c).

**Case (a): the completion event reports its own duration.**

| Run event | Events | Notes |
|---|---|---|
| `assayer.audit.complete` | 2,257 | |
| `cartographer.audit.complete` | 271 | 5 report 0, 1 over an hour |
| `curator.scan.complete` | 3,409 | 1,067 are skips; 2,219 of 2,342 runs report 0 |
| `echo.suite.complete` | 13 | |
| `governor.session.complete` | 69 | all report 0 |
| `historian.indexing.complete` | 1,588 | 170 are skips |
| `historian.retrieval.complete` | 2,190 | 1,054 are skips |
| `inspector.run.completed` | 5,146 | |
| `librarian.scan.complete` | 2,600 | 2,280 are skips; 2 over an hour |

Not runs, so not read:

- `inspector.check.passed/failed/skipped` carry a duration, but each is one
  check inside an `inspector.run.completed`. Counting them would count a run
  twice.
- `governor.call.recorded` is one API call's latency, an output.
- `onlooker.currency.checked` is the CLI's own check, not a plugin's.
- `tool.*` and `session.end` are `observed`, the harness.

**Case (c): no timing.** bursar, lineage, scribe, tribunal, compass, counsel,
archivist, warden and customs. Their pages show dashes. No duration is
inferred from gaps between unrelated events.

### Skips

A completion with `outcome: "skipped"` or a `skip_reason` is a skip: the
plugin looked and decided there was nothing to do. Skips are a large share of
some plugins' completions, and far faster than a real run. librarian's skips
take about 0.13 s and its scans about 24 s. Counted together, librarian's
typical run would read 0.13 s.

The callback reads `outcome` and `skip_reason` only to decide the boolean, and
only on the run events above. A skip is counted per kind and gets no duration.

### Failed runs

None carries a duration. The failure-role events
(`curator.scan.errored`, `historian.embedder.failed`, `scribe.distill.errored`,
`librarian.classifier.errored`, `inspector.check.errored`,
`compass.check.errored`, `tribunal.gate.errored`) have no `duration_ms` and no
run id, and no completion says it failed. So:

- Timing stores successful runs only. A run that failed fast can't make a
  plugin look quick, because it isn't in the numbers.
- Failure verdicts keep coming from the role counts the pages already use.
  Slow and failing are computed from different data, so neither can stand in
  for the other.
- The wire and the table carry a `failed` slot, unused until ONL-369.

### What a run is

A run is one completion event of a run type, with a valid duration, that isn't
a skip.

- **A start with no end** (a killed session, an interrupted hook) has no
  completion, so it is never a run and never gets a duration. It can't be
  counted separately: only assayer and echo put an id on both events, and
  historian logs more completions than starts (2,190 against 1,764), so a
  start-minus-end count would be wrong.
- **Retries:** each completion is its own run. Nothing marks a run as a retry
  of another, so none is merged.
- **Overlapping runs:** each completion carries its own duration, so two runs
  that overlap are two runs with two durations, and nothing is paired.

### Invalid values

Each is dropped and counted per kind as `dropped`, and never stored as a
duration:

- **0:** governor's and curator's zeros are unmeasured, not fast: a shell hook
  can't finish in 0 ms. 0 means not measured.
- **Negative, non-finite or not a number.**
- **Over an hour** (`MAX_DURATION_MS = 3,600,000`). The longest plausible run
  measured is cartographer's p95 of 132 s; the four values over an hour (10.8 h,
  12 h, 12 h, 1 h) are a laptop asleep mid-run.

A fractional value is rounded to the nearest millisecond.

### Clocks

Every duration is the emitter's own measurement on one machine. Nothing is
computed from two timestamps, so clock skew between machines can't enter.

### Storage shape

Raw durations aren't sent. Per session and per run kind, the CLI sends counts:

```json
"timing": {
  "historian.retrieval.complete": {
    "ok": { "runs": 12, "sum_ms": 7310, "min_ms": 190, "max_ms": 2130,
            "buckets": [0, 0, 1, 4, 5, 2, 0, 0, 0, 0, 0, 0, 0, 0] },
    "skipped": 9,
    "dropped": 0
  }
}
```

The buckets are finer than the five bands the pages show, because for four
plugins at least 95% of runs are under a second, and the five bands would put
every one of them in "under 1s". The bucket edges are log-spaced:

| Bucket | Range |
|---|---|
| 0 | under 50 ms |
| 1 | 50-100 ms |
| 2 | 100-250 ms |
| 3 | 250-500 ms |
| 4 | 500 ms-1 s |
| 5 | 1-2.5 s |
| 6 | 2.5-5 s |
| 7 | 5-15 s |
| 8 | 15-30 s |
| 9 | 30-60 s |
| 10 | 1-2 min |
| 11 | 2-5 min |
| 12 | 5-15 min |
| 13 | 15 min or more (to the one-hour cap) |

Each bucket includes its lower edge. The five display bands are unions of
these, with the same edges: under 1 s is 0-4, 1-5 s is 5-6, 5-15 s is 7,
15-60 s is 8-9, over a minute is 10-13. "Runs over 15 seconds" is 8-13.

The first cut stopped at "a minute or more" (11 buckets). Measured below, its
open last bucket put librarian's p95 at 130 s against an exact 66 s, so the
three edges above a minute were added.

**Estimating the median and the 95th percentile.** The rank `q * runs`
(rounded up, at least 1) is found in the cumulative bucket counts. Within its
bucket the value is interpolated on a log scale between the bucket's edges,
narrowed to the observed `min_ms` and `max_ms` where those fall inside it. The
last bucket has no upper edge, so `max_ms` is its upper bound.

**Accuracy** is in "Percentile accuracy" below, measured against the raw
durations.

### Names

The plugin is `pluginOf(event_type)` from `@onlooker/plugin-health`, the same
split the plugin pages already use, so `historian.retrieval.complete` is
`historian`. A plugin's kinds are summed for its page.

## Consent

`onlooker plugin-timing on|off|status`, off by default, modeled on
`onlooker tool-usage`.

- `on` prints what is sent: "how long each plugin run took, by plugin; no
  commands, no file names, no output".
- `off` records the choice, then calls `DELETE /machine/session-timing`, which
  clears every timing row the machine sent. A null on a summary reaches only
  the 7-day window. A clear that fails is retried at the next sync
  (`pluginTimingPending: "clear"`).
- With it off, `onTiming` isn't passed, so no payload of a run event is read.
- On the summary, `timing` follows `tools`: absent keeps what is stored, null
  clears it, an object replaces it. With it on, a session with no timed run
  sends null.

The callback reads only `duration_ms`, `outcome` and `skip_reason`, and only
on the run kinds above. Nothing else of the payload reaches it, and the fold
in `summarizeSessions` is unchanged. A duration never reaches a log line, an
error message or Sentry: a sync note names an error's class only.

## API

`timing` is validated strictly: only the keys above, a known event type
pattern, at most 32 kinds per session, bucket arrays of exactly 14
non-negative integers that sum to `runs`, `1 <= min_ms <= max_ms <=
MAX_DURATION_MS`, `sum_ms` between `runs * min_ms` and `runs * max_ms`, counts
at most 1e6.

Table `session_plugin_timing`, keyed `(machine_id, session_id, kind,
outcome)`, with `outcome` one of `ok`, `failed`, `skipped`, `dropped`, and
`b0`..`b13` columns so sums can be taken in SQL. Skipped and dropped rows use
`runs` only. Cascades from `session_summaries`, so retention and account
deletion need nothing new.

`GET /api/plugins` and `GET /api/plugins/:name` add a `timing` object per
plugin, or null when no session in the 12 weeks carried a timed run of it. The
read sums each session's buckets per plugin in SQL and places sessions into
weeks in the reader's zone, as the failure counts are.

## Verdicts

In `@onlooker/plugin-health`'s `timing.ts`, with tests at the boundaries:

| Constant | Value | Meaning |
|---|---|---|
| `MIN_RUNS` | 10 | Fewer runs than this in either period: no typical run for that period, no verdict ("Too few runs to say"). |
| `SLOWER_FACTOR` | 2 | Slower when the typical run is at least twice what it was... |
| `SLOWER_MIN_SECONDS` | 1 | ...and at least one second longer. |

Faster is the mirror: at most half and at least a second shorter. Failing more
is `pluginTrend`'s existing `worse` (`PERIOD_WEEKS`, `MIN_SESSIONS`,
`FLAT_POINTS`), unchanged. The verdict is one of Getting slower, Failing more,
Slower and failing more, Fine, Too few runs to say. Thresholds apply on read,
so changing one changes history.

## Percentile accuracy

Measured against the 10,676 valid, non-skip run durations in the local log.
Runs were folded per session as the CLI folds them, merged per plugin as the
API merges them, and the estimate compared with the exact quantile
(rank `ceil(q * n)`). 46 estimates: the median and p95 of each plugin over its
whole history and over every 28-day period with at least 10 runs.

- **Same fine bucket as the exact value: 46 of 46.** Same display band: 46 of
  46. So the estimate always names the right band, which is what the brief
  asked of it.
- **Relative error:** median 10%, 90th percentile 23%, worst 45%.

| Plugin | Median exact / estimate | p95 exact / estimate |
|---|---|---|
| assayer | 80 / 91 ms | 424 / 437 ms |
| cartographer | 75 / 66 s | 127 / 184 s |
| curator | 304 / 319 ms | 479 / 487 ms |
| echo | 32.7 / 36.2 s | 58.9 / 56.8 s |
| historian | 659 / 711 ms | 2.6 / 2.8 s |
| inspector | 160 / 177 ms | 357 / 450 ms |
| librarian | 22.4 / 20.5 s | 66.4 / 78.9 s |

The worst case, cartographer's p95, has its runs bunched just above the
2-minute edge of a 2-5 minute bucket, where log interpolation reads high. A
finer edge there would fix that one plugin and was left out: the pages
compare a plugin with itself across periods, and a bias that repeats in both
periods doesn't change a verdict. The slower rule also needs a doubling, far
above this error.

The script is not committed; it read the raw log, which stays on the machine.

## Changes from the task brief

- **The request contract lives with the API, not `packages/api-contract`**,
  as for ONL-355's `tools`: `api-contract` holds HTTP response cases, the
  ingest shape is the CLI's type and the API's validator, and the shared
  constants are kept equal by `scripts/source-guards.test.sh`.
- **Wire keyed by run kind, not plugin.** The brief says to record the event
  kind. Plugin names are derived from it on read.
- **Failed runs are an empty slot** (above).
- **No count of starts without an end** (above).
- **`pnpm lint:fix` isn't run.** It rewrites files through the shell, which the
  lineage ledger can't attribute; lint findings are fixed with the file tools.
- **`off` clears through `DELETE /machine/session-timing`, not only a null.**
  A null on a summary reaches only the 7-day window a sync resends, so an
  explicit null alone would leave older sessions' timing stored. The DELETE
  is ONL-355's mechanism. With timing on, a session with no timed run still
  sends `timing: null`.
- **The API sends weekly bucket counts, not medians.** The plugin reads
  already send counts and leave rates and sentences to the web, so a rule
  change needs no API deploy. The estimates and the rules run in the browser
  from `@onlooker/plugin-health`, the same module the API uses for buckets.
  Per period, per week and per machine all come from the same counts.
- **`PERIOD_WEEKS` moved to `@onlooker/plugin-health`.** The failure trend
  and the run times now read one constant, so the two verdicts cover the same
  weeks. `lib/pluginTrend.ts` re-exports it, so its callers are unchanged.
- **`TIMED_PLUGINS` in `@onlooker/plugin-health`.** The pages need to tell a
  plugin that reports no durations ("doesn't report one") from timing that
  is off ("needs timing turned on"). The source guards hold it to the
  plugins `RUN_EVENTS` reads.
- **Verdict labels are the brief's:** Getting slower, Failing more, Slower and
  failing more, Fine, Too few runs to say. The mockup's longer forms ("Failing
  more, speed unchanged") claim a speed that is sometimes unknown.
- **A plugin with no timing and a failure trend too thin to call** reads Too
  few runs to say, as archivist does in the mockup.
- **The overview lead also names a plugin that is slower and failing more.**
  The brief's lead names the plugin getting slower without failing, and the
  failure sentence names the one failing more, so a plugin that was both had
  its slowdown in no sentence: "librarian is getting slower as well as
  failing more: its typical run went from 13s to 27s." One slower without
  failing still comes first.

## Checked in the browser

The dev seed (`pnpm seed:dev`) carries run times, so every state draws
locally: librarian slower and failing more, cartographer getting slower,
historian steady across three machines, curator with too few runs (most of
its completions report 0), and bursar, which reports no durations.
`fixtures.test.ts` holds each session's timing to the API's validator and its
runs to the session's completion counts.

Seen that way, a plugin with fewer than `MIN_RUNS` timed runs in every week
draws twelve empty slots, as curator does. That follows the rule that a week
too thin to say has no bar. It is left as is and called out here, since a
sentence in place of an empty chart is a design change the brief didn't ask
for.
