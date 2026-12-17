# How tribunal and assayer judged work, on the plugin pages (ONL-374)

Status: approved 2026-12-17 with all three recommendations: echo left out,
the threshold joined on the machine, and sections on the plugin pages.
Phase 2 in progress under ONL-374.

Onlooker can show that tribunal and assayer ran, how long assayer took
(ONL-368), and how often tribunal blocked (the Gates page, ONL-371). It can't
show what tribunal scored or decided, or how many of assayer's claims held up.
This adds a fourth opt-in category, **quality**. Per session, and only when
the person turns it on, it records counts and score buckets from four event
types, and charts them on `/plugins/tribunal` and `/plugins/assayer`.

Read from this repository at `origin/main` (`1d83f27` plus ONL-372) and from
ecosystem `origin/main` at `6fa0fff7`. ONL-368 (`8b8a883`) is the template
for every layer below, and its spec is
`2026-12-15-plugin-timing-design.md`.

## 1. What the events actually carry

The brief listed fields from four events. Read against the emitters, three
of the four are usable, and each needs a guard.

| Event | Emitted on main | Fields this category reads | Never read |
|---|---|---|---|
| `tribunal.session.complete` | Yes, by two emitters (below) | `outcome`, `final_score`, `iterations_used` | `task_id`, `total_cost_usd`, `total_duration_ms` |
| `tribunal.gate.blocked` | Yes, by the same two | `reason` | `task_id`, `iteration_id`, `failed_criterion`, and the rest |
| `assayer.audit.complete` | Yes | `claim_count`, `corroborated`, `contradicted`, `unverified`, `verdict` | `audit_id`, `duration_ms` |
| `echo.suite.complete` | **No.** Its only emitter was deleted with echo's stop gate (ecosystem #411, ADR-005) | none | all of it |

What the guards are for:

- **Payload validation is off on users' machines.** It only runs under
  `ONLOOKER_VALIDATE=1` (`scripts/lib/onlooker-event.mjs:161-195`), so
  neither enums nor ranges are enforced where the events are written. The
  CLI re-checks every value it reads (§3), and the API checks again (§5).
- **`final_score` is not clamped.** The Stop gate passes the judge model's
  raw `.score` (`tribunal-stop-gate.sh:329`). The schema says 0–1, but
  nothing enforces it.
- **The `/tribunal` skill's payloads are assembled by a model** following
  `SKILL.md:159,173`, not by a script. Their shape is only as reliable as the
  model, which is one more reason for the CLI to re-check.
- **`outcome` and `reason` are closed enums in practice:**
  - `outcome` is `accepted | rejected` from the Stop gate, and
    `accepted | exhausted_iterations | aborted` from the skill.
  - `reason` is printed from five literals in `tribunal-gate.sh`.
  - Anything else counts as `other`. The raw string is never sent.
- **assayer's `verdict` comes from a function with three return values**
  (`assayer-verify.sh:78-95`). Note that `clean` also covers "only unverified
  claims", so the page has to chart the counts, not the verdict, to say
  whether anything was verified.
- **assayer's three counts can add up to less than `claim_count`.** Claims
  below `min_confidence` are skipped before checking (`assayer-audit.sh:156-166`).

### Echo: recommend leaving it out

Nothing has produced `echo.suite.complete` since 2026-10-04. Its
`echo.drift_threshold` setting is documented as inert (ADR-005:70). Building
the wire format, table rows and a chart for it would ship code that no live
plugin can fill, and nothing would test it against real data. I propose
**leaving echo out** and stating why in the code. If echo is revived, it adds
its metrics to the vocabulary in §4, which takes no migration, because the
storage is generic (§6). `/plugins/echo` keeps what it shows today.

**Decision needed (1):** leave echo out, or build it anyway with a chart that
stays empty.

### The gate threshold isn't in the completion payload

Neither `tribunal.session.complete` nor `tribunal.gate.blocked` carries the
threshold. It is only in `tribunal.session.start.score_threshold`: the Stop
gate writes it at `:289` and the skill at `SKILL.md:60`. The default is
0.75 (`config.json:24`), and a rubric can set its own.

Proposal: the CLI reads `score_threshold` from `tribunal.session.start` and
joins it to the completion **on the machine**, by `task_id`. The task id is
used only for that join and is never sent. Each session then sends the
lowest and highest threshold its runs used (§4). The chart can draw the line
people actually ran against, not an assumed 0.75.

The Stop gate decides pass or fail from the judge's own `.passed`, and uses
the threshold only as a fallback (`:320`). So a score at or above the line
isn't always an accept. The chart plots scores and the threshold, and the
outcome chart plots what was decided. It never derives one from the other.

**Decision needed (2):** join locally for the real threshold (proposed), or
draw a fixed 0.75 line.

## 2. Consent: `onlooker quality on|off|status`

This mirrors `onlooker plugin-timing` (`apps/cli/src/commands/plugin-timing.ts`)
line for line:

- **No argument means `status`.** Any other word is a `CliError`.
- **Config keys.** `quality?: boolean` and `qualityPending?: "clear"` go in
  `config.ts`. If `quality` is absent, the category is off.
- **`on`** saves `quality: true` and prints what is sent (the §4
  vocabulary, in words).
- **`off`** saves `quality: false` first, then calls
  `DELETE /machine/session-quality`.
  - If that call fails, it sets `qualityPending: "clear"`. The next sync
    retries the clear, and sends no quality data until the clear succeeds.
  - On an unlinked machine, nothing is sent.
- **Registration.** The command is registered in `cli.ts` with the help
  line "whether sync may send how tribunal and assayer judged work".
- **Status.** `onlooker status` gains a `Quality:` line that covers on,
  off, and both pending-clear states, as `describePluginTiming` does.
- **Version.** `apps/cli/package.json` goes from 2.27.0 to 2.28.0, because
  releases are cut from that bump.

When the switch is off, the event-log reader never opens these four events'
payloads. It's the same gate as timing's `onTiming`, which is only spread in
when timing is on (`eventlog.ts:629-640`).

## 3. Extraction (CLI)

New file: `apps/cli/src/quality.ts`.

- **`QUALITY_EVENTS`** is an explicit set of three event types: the two
  tribunal events and `assayer.audit.complete`. `tribunal.session.start` is
  read too, but only for the threshold join; it adds nothing on its own.
- **`foldQuality(records)`** turns one session's records into the flat map in
  §4. It returns `null` when the session had no quality event.
- **Value checks, per field.** A value that fails its check is counted in
  that plugin's `dropped` metric and contributes nothing else. The raw value
  is never sent.
  - `final_score` must be a finite number in 0..1. It goes into one of ten
    buckets of 0.1 each, with 1.0 counted in the top bucket.
  - `iterations_used` must be an integer from 1 to 100.
  - `outcome` must be one of `accepted | rejected | exhausted_iterations |
    aborted`. Any other string counts as `other`.
  - `reason` must be one of the five literals. Any other string counts as
    `other`.
  - The assayer counts must be integers from 0 to 1,000, and corroborated,
    contradicted and unverified together must not exceed `claim_count`.
    Failing either drops the whole audit.
  - `verdict` must be one of the three values. Any other string counts as
    `other`.
  - `score_threshold` must be in 0..1, and is stored in thousandths.
- **Wiring.** `eventlog.ts` gains an `onQuality` callback beside `onTiming`.
  `sync.ts`'s `reportSessions` gains `withQuality`. `sessions.ts` adds
  `quality?: SessionQuality | null` to the summary type.
- **Three states on the wire, as timing has:**
  - absent keeps what is stored;
  - `null` clears it;
  - an object replaces it.

  With the switch on, a session that had no quality events sends `null`.

## 4. Wire format

There is one flat object on each session summary. Each key is a metric from
a closed vocabulary, and each value is a positive integer. Metrics with a
count of zero are left out, so `{}` is never sent; `null` is sent instead.

```json
"quality": {
  "tribunal.run.accepted": 3,
  "tribunal.run.rejected": 1,
  "tribunal.score.b7": 2,
  "tribunal.score.b8": 2,
  "tribunal.iterations.sum": 5,
  "tribunal.iterations.max": 2,
  "tribunal.threshold.min": 750,
  "tribunal.threshold.max": 750,
  "tribunal.blocked.low_score": 1,
  "assayer.audit.contradictions_found": 1,
  "assayer.audit.clean": 2,
  "assayer.claims.total": 14,
  "assayer.claims.corroborated": 9,
  "assayer.claims.contradicted": 1,
  "assayer.claims.unverified": 3
}
```

The full vocabulary, defined once as `QUALITY_METRICS` in
`packages/plugin-health/src/quality.ts`:

| Metric | Meaning |
|---|---|
| `tribunal.run.{accepted,rejected,exhausted_iterations,aborted,other}` | completions by outcome |
| `tribunal.score.b0` … `b9` | final scores in buckets of 0.1 |
| `tribunal.iterations.sum`, `tribunal.iterations.max` | iterations over the session's runs |
| `tribunal.threshold.min`, `tribunal.threshold.max` | the gate threshold the runs used, in thousandths |
| `tribunal.blocked.{low_score,meta_override,bias_detected,dissent_unresolved,criterion_floor,other}` | blocks by reason |
| `tribunal.dropped` | tribunal values that failed a check |
| `assayer.audit.{clean,contradictions_found,nothing_to_verify,other}` | audits by verdict |
| `assayer.claims.{total,corroborated,contradicted,unverified}` | claims over the session's audits |
| `assayer.dropped` | audits that failed a check |

That is 35 names: 26 for tribunal and 9 for assayer. Every one is a fixed string, so the category carries only
numbers and fixed names. There are no free-text values and no identifiers.

## 5. API

- **Validation.** `apps/api/src/db/session-quality.ts` adds `isValidQuality`,
  and `isValidSummary` checks `quality` if it is present, as it does
  `timing` (`routes/sessions.ts:284`). A bad value rejects the whole request
  with `400 invalid_sessions`, the same as timing. Nothing is silently
  dropped, because the CLI has already dropped what it couldn't check. The
  checks:
  - Every key is in `QUALITY_METRICS`. This is an exact allowlist, not a
    pattern.
  - Every value is an integer from 1 to 1,000,000. Threshold metrics are at
    most 1,000.
  - The score buckets sum to no more than the tribunal completions.
  - `iterations.max` is at most `iterations.sum`.
  - `threshold.min` is at most `threshold.max`, and either both are present
    or neither.
  - Corroborated, contradicted and unverified sum to no more than
    `claims.total`.
  - An empty object is refused.
- **Writing.** `qualityStatements` deletes the session's rows, then inserts
  one row per metric. It's one statement per row because of D1's
  100-parameter limit, which ONL-368 hit (`session-timing.ts:182-183`). It is
  called from `putSessionSummaries`.
- **Clearing.** `DELETE /machine/session-quality` (machine auth) deletes the
  calling machine's rows and returns how many sessions it cleared, like
  `handleDeleteSessionTiming`.
- **Reading.** `GET /api/plugins/:name` gains a `quality` field for tribunal
  and assayer: weekly sums per metric over the 12-week window
  `plugin-health.ts` already uses, plus the session count. As with timing,
  the API sends counts, and the browser computes medians and rates.

## 6. Storage: one generic table, not one per plugin

```sql
CREATE TABLE `session_quality` (
  `user_id` text NOT NULL,
  `machine_id` text NOT NULL,
  `session_id` text NOT NULL,
  `metric` text NOT NULL,
  `value` integer NOT NULL,
  PRIMARY KEY(`machine_id`, `metric`, `session_id`),
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade,
  FOREIGN KEY (`machine_id`, `session_id`)
    REFERENCES `session_summaries`(`machine_id`, `session_id`) ON DELETE cascade
);
CREATE INDEX `session_quality_session_idx` ON `session_quality` (`machine_id`, `session_id`);
```

The migration is `0032_*.sql`, generated by drizzle-kit from `schema.ts`,
with the matching entry in `expected-schema.ts`.

Why one table keyed by metric, not one per plugin:

- **The vocabulary is already closed in three places.** These are the
  `QUALITY_METRICS` constant, the API's exact allowlist, and a source guard
  that checks the CLI and API agree (§8). Typed columns would be a fourth
  copy of the same list.
- **Every value is an integer count.** Scores are bucketed and thresholds
  are in thousandths, so a generic `value integer` loses nothing.
- **Adding a plugin takes no migration.** It extends the vocabulary instead,
  which is the echo path in §1.
- **One table means one cascade, one clear route and one test.** Two or
  three typed tables would multiply the deletion and drift surface for no
  query that needs it. The reads are "sum each metric by week", which group
  the same way on either shape.

The cost is that the database can't check consistency between rows, for
example that the score buckets fit within the completion count. The API
validator does that on write (§5), and that is the only write path.

## 7. Deletion and export

- **Account deletion.** The account row cascades to this table, through
  `user_id` and through `session_summaries`. The anonymize path's explicit
  `DELETE FROM session_summaries` (`queries.ts:395-397`) cascades here too.
- **Retention.** Retention deletes `session_summaries` after 180 days, and
  this table cascades with it.
- **Opting out.** `onlooker quality off` deletes the machine's rows (§2).
- **Machine revoke and remove.** Like timing, these keep the rows. Revoke
  deliberately keeps sessions (`machine-tokens.ts:140-156`), and quality
  rows belong to sessions.
- **Export.** There is no data-export endpoint today (`routes/data.ts` is a
  stub), so this category has nothing to join. If an export is built, it
  needs a "this table is included" check for every session-scoped table, and
  this table would be one of them. That is not part of this change.
- **Tests.**
  - `account-deletion.test.ts` gains a `session_quality` row and asserts it
    is gone after deletion. It already does the same for `session_projects`.
  - The table-count test (`packages/db/src/__tests__/schema.test.ts:409-414`)
    goes from 23 to 24, with its history comment extended.
  - `schema-drift.test.ts` catches any mismatch with `expected-schema.ts`.

## 8. Source guards

Add a section to `scripts/source-guards.test.sh`, modeled on ONL-368's at
`:744-811`, so that:

- The CLI's metric list and `QUALITY_METRICS` are the same set, so a metric
  the API would reject can't ship.
- `QUALITY_EVENTS` names only tribunal and assayer event types.
- `quality.ts` reads no payload field outside the allowlist in §1. The
  guard greps for the field names used, so a future edit that reads
  `failed_criterion` or `task_id` for anything but the threshold join fails
  CI.

## 9. Where it shows: sections on the plugin pages, not a `/quality` page

These go on `/plugins/tribunal` and `/plugins/assayer`:

- **Consistency with timing.** The data describes one plugin at a time, and
  that is where people look for a plugin, as ONL-368 found.
- **No new header link.** ONL-372 just took the header from nine links to
  six. A `/quality` page would add one, or become a third Plugins tab with
  two sections on it.
- **The Gates page already covers tribunal's blocks** across gates. The
  plugin page goes deeper on one plugin.

`PluginDetailPage` renders a "How it judged" section for plugins in
`QUALITY_PLUGINS` (tribunal and assayer).

- **When quality is off,** the section says it needs
  `onlooker quality on`, the way timing's `timing-off` text does.
- **When quality is on but there's no data,** it says so for the 12 weeks.

### Charts

All three are built on `components/weekBars.ts` (ONL-371), with a hidden
table and a legend for each, as `GateWeekChart` has.

1. **tribunal: outcomes by week.** Stacked bars of accepted, rejected,
   exhausted iterations and aborted. Each bar has its run count under it,
   and "other" appears only if it is nonzero. The counts line shows the
   last 4 weeks, e.g. "Accepted 9 of 12 runs · 2 rejected · 1 ran out of
   iterations".
2. **tribunal: final score against the threshold.** For each week, the
   median score as a dot and the 25th–75th percentile range as a bar, all
   read from the buckets. Each value is an approximation: it is placed at
   its bucket's midpoint, and the hidden table says so. The threshold is a
   horizontal line at the week's `threshold.min`, with a band up to
   `threshold.max` when they differ. A week with no scored run draws
   nothing, not zero.
3. **assayer: claims by week.** Stacked bars of corroborated, contradicted
   and unverified, with the audit count under each bar. The lead says how
   many claims weren't checked, `total` minus the three. It never calls a
   `clean` verdict "verified", for the reason in §1.

The echo chart (baseline against score after, with the drift threshold) is
not built (§1).

**Decision needed (3):** confirm sections on the plugin pages (proposed), or
a `/quality` page.

## 10. Tests (Phase 2)

- **CLI:**
  - `quality.test.ts`: every check in §3, including an unclamped score of
    1.4, a free-text `reason`, and a `failed_criterion` that must not appear
    in the output.
  - The threshold join by `task_id`, with the id absent from the output.
  - `quality-command.test.ts`: the switch, mirroring
    `plugin-timing-command.test.ts`.
  - `quality-sync.test.ts`: "reads no quality payload and sends nothing
    until turned on", and that a pending clear blocks sending.
- **API:**
  - `session-quality.test.ts`: the validator, one case per rule.
  - Write, replace and clear behavior.
  - The DELETE route, including auth.
  - The read added to the plugin detail route.
  - A query-plan test for the new read, beside
    `plugin-health-query-plan.test.ts`.
- **db:** the table count, the drift test, and the account-deletion row.
- **plugin-health:** the vocabulary, and the bucket-to-percentile helpers,
  tested in one place.
- **Web:**
  - Lib tests for the lead and counts wording, including "never calls clean
    verified".
  - Chart tests for the hidden tables.
  - Page tests for off, empty and charted.
- **Contract:** `packages/api-contract` cases for the DELETE route, run
  against both the API and the mock.
- **Seed:** `seed-dev` gains quality rows on the seed laptop's trend
  sessions, so `pnpm dev` shows both pages' charts.
- **Browser:** both pages against the seed, in night and day mode.

## 11. ecosystem `docs/data-and-cost.md` (Phase 2 lists the edits, doesn't make them)

The file currently says "**Nothing is sent to Onlooker.**" under "The short
version". That stays true only while the CLI's switches are off. Phase 2
will draft the edits, without making them, for these sections:

- "The short version"
- "At a glance": the tribunal and assayer rows
- "What's stored"
- "Other network traffic": a row for `onlooker sync` with quality on
- "Turning things down"

Separately, `docs/architecture.md:~78-90` uses `echo.suite.complete` as its
example envelope. That is stale whatever is decided here, and is worth its
own small ecosystem fix.

### The edits, drafted against ecosystem `origin/main` at `6fa0fff7`

Not made here. The doc is in another repository, and it's yours to change.

The doc already lags the CLI before this change. It never says that
`onlooker sync` sends session summaries (counts by event type) or that
ONL-368's `onlooker plugin-timing` exists. It only mentions sync for
librarian's lessons, at line 154. The edits below fix that gap together with
quality, because quality can't be described honestly without it.

1. **"The short version"** (line 9). Replace the first bullet with:

   > **Plugins send nothing to Onlooker.** No plugin posts to onlooker.dev.
   > The separate `onlooker` CLI does, and only when you link a machine and
   > run `onlooker sync`. It sends per-session counts by event type, never
   > payloads. Two opt-in switches add more numbers: `onlooker plugin-timing`
   > (how long runs took) and `onlooker quality` (how tribunal and assayer
   > judged work). Both are off by default. See
   > [Other network traffic](#other-network-traffic).

2. **"At a glance"**: add a sentence under the table:

   > tribunal's and assayer's outcomes, scores and claim counts leave the
   > machine only through `onlooker quality on`. Their task ids, criterion
   > names, claim text and feedback never do.

3. **"What's stored" → "The shared event log"**: after the assayer/inspector
   paragraph (line 77), add:

   > With `onlooker quality on`, `onlooker sync` reads four of these events:
   > `tribunal.session.start` (only its threshold, matched to a run on your
   > machine), `tribunal.session.complete`, `tribunal.gate.blocked` and
   > `assayer.audit.complete`. It sends counts per session: runs by outcome,
   > scores in tenths, iterations, the threshold in thousandths, blocks by
   > reason, audits by verdict, and claim counts.

4. **"Other network traffic"**: add a row after librarian's (line 154):

   | What | When | Off switch |
   |------|------|-----------|
   | The `onlooker` CLI sends session summaries to onlooker.dev: counts by event type, plugin versions, and, if you turned them on, run times and quality counts | When you run `onlooker sync`, on a machine you linked | Don't link the machine. `onlooker plugin-timing off` and `onlooker quality off` stop the extras and delete what was sent. |

5. **"Turning things down"**: add a bullet:

   > **Less sent to Onlooker:** leave `onlooker plugin-timing` and
   > `onlooker quality` off (the default). Turning either off deletes what it
   > had sent from that machine.

## 12. Built differently from this spec (Phase 2)

- **The validator lives in plugin-health.** `isValidQuality` is in
  `packages/plugin-health/src/quality.ts`. `apps/api/src/db/session-quality.ts`
  calls it and adds only the `null` case, so the rules exist in one place.
- **No contract cases.** `packages/api-contract` covers no machine routes,
  and ONL-368 added none for its DELETE. The route is tested in
  `routes/session-quality.test.ts`, including auth.
- **The mock answers 404 for `/api/plugins/:name`,** tribunal and assayer
  included, the same as it does for timing. It holds no sessions, so a
  detail there would invent a plugin the API 404s.
- **CLI choices the spec didn't settle:**
  - A threshold that rounds to 0 thousandths counts as dropped, because the
    API allows 1..1000.
  - A completion always counts under its outcome; only its bad fields count
    as dropped.
  - The threshold join works in either log order, and the last start for a
    task wins.
  - The CLI tests can't import plugin-health, so they restate its rules to
    check the fold's output.
- **Wording added on the page:**
  - The tribunal caption ends with blocked reasons, e.g. "Sent back 2 stops:
    2 for a low score."
  - A note appears when the CLI dropped values.
  - Each week of the score chart shows its scored-run count.
  - "rejected" and "ran out of iterations" are always in the counts line,
    because each comes from one of tribunal's two emitters.
- **Colors:**
  - rejected and contradicted are `--mark`, not `--red`. At night `--red` is
    1.24:1 from `--heat-high`, so the two would differ by hue alone.
  - unverified and ran-out-of-iterations are `--plate-gold`.
  - The score chart's middle-half bar is `--edge` and its threshold line is
    a dashed `--gold`.
- **The seed's tribunal sessions skip the period before the recent one**
  (roughly days 28–62). The Plugins page's "too few to say" case relies on
  tribunal being thin there. So the score chart has a four-week gap in its
  middle under `pnpm dev`.
- **Checked in the browser** against the seed, at 812px, in night and day
  mode: `/plugins/tribunal` and `/plugins/assayer`.

## 13. Changes from the task brief

- **Echo is left out**, pending decision 1, because nothing emits it (§1).
- **The threshold is joined on the CLI**, pending decision 2. It isn't in
  the events the brief named.
- **Final score is shown as buckets**, not raw values. The category carries
  integers only, and a 0.1 bucket is finer than the chart needs.
- **No export coverage to add**, because there is no export (§7).
