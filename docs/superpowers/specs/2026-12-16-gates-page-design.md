# A Gates page: what compass, warden, customs, governor and tribunal decided

Status: approved 2026-12-16 with (B) and `errored` kept, drawn beside the
bar rather than stacked on it (§2, §3). Phase 2 in progress under ONL-371.

The web app can say a plugin ran and whether it failed, but not what a gate
decided. compass, warden, customs, governor and tribunal each decide whether a
tool call or a stop goes ahead, and `pluginTallies` counts every one of those
decisions as `output`, so a block and a pass add up to the same number. This
page charts the decisions by week from the per-type counts the API already
stores (`session_summaries.counts_by_type`). It adds no data category, no
column and no consent switch.

Read from this repository at `5977e46` and ecosystem `origin/main` at
`3a777b1a`.

## 1. What the event types say

Every type below is registered in `packages/schema/src/event-roles.ts`. "Emitted"
means a hook or script on ecosystem `main` emits it.

| Gate | Type | Role | Emitted | What the type alone says |
|---|---|---|---|---|
| compass | `compass.check.passed` | output | yes | let a write through |
| | `compass.check.failed` | output | yes | stopped a write for the person to decide |
| | `compass.check.skipped` | skipped | yes | not evaluated |
| | `compass.check.overridden` | skipped | yes | the person typed `compass: proceed` |
| | `compass.check.errored` | failed | yes | the evaluator broke |
| | `compass.check.canceled` | output | no | design only |
| warden | `warden.gate.blocked` | output | yes | blocked a write after a threat |
| | `warden.threat.detected` | output | yes | a finding, not a decision |
| | `warden.threat.cleared` | output | yes | the gate reopened, not a decision |
| customs | `customs.destructive.flagged` | output | yes | asked or denied a destructive command |
| | `customs.destructive.passed` | skipped | yes | let a destructive-shaped command through |
| | `customs.egress.flagged` | output | yes | asked, denied **or only recorded** a secret leaving |
| | `customs.egress.allowed` | skipped | yes | a secret going to its own issuer |
| | `customs.check.failed` | failed | yes | the check broke |
| governor | `governor.gate.checked` | output | yes | **allowed or blocked**: the decision is in the payload |
| | `governor.budget.exceeded`, `.warning` | output | no | not emitted by governor's hooks |
| tribunal | `tribunal.gate.passed` | output | yes | let the stop through |
| | `tribunal.gate.blocked` | output | yes | sent the work back |
| | `tribunal.gate.skipped` | skipped | yes | not evaluated |
| | `tribunal.gate.errored` | failed | yes | a judge or the CLI broke |

Four things in that table shape the design, because a session summary keeps
the type and never the payload:

1. **governor can't be split.** It emits one type, `governor.gate.checked`,
   with `decision: allow | block` in the payload. From counts alone it has
   checks, not blocks or passes.
2. **customs' egress "flagged" isn't always a stop.** `decision: none` is
   record-only and lets the call through. So customs gets "flagged", never
   "blocked".
3. **warden records no passes.** It emits on a block and on a threat, never
   on a clean call. Its chart has no denominator.
4. **customs' egress check has no pass event either.** A call with no
   secret in it emits nothing. Only the destructive check has a pass type.

## 2. Where the classification lives: (B), a fixed list in plugin-health

### (A) A new `decision` role in the schema

`EVENT_ROLES` gains `decision`, and each gate type moves from `output` to it,
with a second map saying blocked or allowed.

- **It doesn't solve the problem.** A role is one word per type, and
  blocked-or-allowed is a second dimension, so it needs a second map anyway.
  Neither map can split `governor.gate.checked` or `customs.egress.flagged`,
  whose decision is in the payload.
- **It changes what every role reader gets.** `pluginTallies` would sort gate
  events into a new bucket. The Plugins pages, the home panel, the session
  rows and the seed test would all need changes in the same PR, or every gate
  would show less output than before.
- **Cost to ecosystem:** nothing reads event roles there. It does take a
  schema version bump, which ecosystem's `^3.16.0` picks up on its next
  `npm update`. Ecosystem's tests validate payloads and the type registry,
  not roles, so no ecosystem code changes. The role vocabulary is part of the
  published package's API, though, so other consumers such as adapter-sdk
  would see a new value appear.

### (B) A fixed list of gate types in packages/plugin-health

A new `packages/plugin-health/src/gates.ts` maps each gate type to an outcome.
Roles stay as they are, and the Plugins pages don't change.

- **The type system enforces the list.** The map is typed
  `Record<GateType, Outcome | null>` over
  `Extract<EventType, \`${Gate}.${string}\`>`. Registering a new compass,
  warden, customs, governor or tribunal type in `packages/schema` without
  deciding its outcome here is a compile error. `null` means "not a
  decision", e.g. `warden.threat.detected`. Since the schema moved into this
  repo (ONL-370), that error lands in the same PR as the new type.
- **Cost to ecosystem:** none. No schema change, no version bump, no npm
  publish.
- **Cost here:** the gate list (five names) is hand-kept. A sixth gate
  plugin is a one-line change plus its types, and the compile error above
  doesn't fire for a new prefix. A test pins the list against the gates the
  schema registers, and its comment says so.

**Decision: (B).** It answers the question without changing what a role
means, costs ecosystem nothing, and moving to (A) later stays open if a
second consumer ever needs the split.

### The outcome vocabulary

| Outcome | Meaning | Types |
|---|---|---|
| `blocked` | stopped the call or the stop | `compass.check.failed`, `warden.gate.blocked`, `tribunal.gate.blocked` |
| `flagged` | asked, denied or recorded; can't say which | `customs.destructive.flagged`, `customs.egress.flagged` |
| `passed` | evaluated and let through | `compass.check.passed`, `customs.destructive.passed`, `tribunal.gate.passed` |
| `skipped` | not evaluated | `compass.check.skipped`, `compass.check.overridden`, `tribunal.gate.skipped`, `customs.egress.allowed` |
| `errored` | the gate couldn't decide | `compass.check.errored`, `customs.check.failed`, `tribunal.gate.errored` |
| `checked` | decided, direction unknown | `governor.gate.checked` |
| `null` | not a decision | `warden.threat.detected`, `warden.threat.cleared`, every `tribunal.*` that isn't `gate.*`, `governor.*` other than `gate.checked`, `compass.check.canceled` |

`errored` is in addition to the three outcomes the brief named, and stays on
the page. Without it a week where a gate couldn't decide looks like a quiet
week. Three rules keep it honest:

- **"Couldn't decide", never "let through".** That's true of tribunal, which
  skips the gate when a judge or the CLI is missing. It isn't true of
  compass: `compass.check.errored` fires whichever way its error policy went,
  including a block. The type alone can't say which, so only tribunal's note
  may say its errors let the stop go ahead.
- **Drawn beside the decisions, not stacked on them.** A broken evaluator
  errors on every call, and 200 errors on top of 14 blocks would flatten the
  blocks to a sliver (§3).
- **Same definition as the Plugins page.** The `errored` types are exactly the
  gate plugins' `failed`-role types, less one named exception, and a test
  pins that, so the two pages can't disagree about what an error is. The
  exception is `governor.ledger.write_failed`: governor's spend ledger failed
  to write, which says nothing about a gate decision. warden and governor
  have no errored type, so their panels say they record no errors rather
  than showing a zero.

`compass.check.overridden` counts as skipped (nothing was evaluated), but the
page names override counts in compass's row, because a person overriding a
block is the signal compass exists to produce.

`customs.egress.allowed` counts as skipped, not passed. It means "a secret,
going to its issuer". Counting it as a pass would make the egress check look
like it has a denominator it doesn't have.

## 3. The page

### Route and navigation

`/gates`, with a "Gates" entry in `components/sections.ts` after Plugins.
Not `/plugins/gates`: it would sit next to `/plugins/:name`, and nothing
stops a plugin being named `gates`. The icon has to clear the brand coverage
floor in `packages/brand/assets.test.ts`. Phase 2 measures candidates with
that probe and picks one; the spec doesn't pre-pick it.

### Lead sentence

Following the "lead with the finding" pattern, in counts, over the last
`PERIOD_WEEKS` (4) weeks, e.g.:

> compass held 14 writes and customs flagged 3 commands in the last 4 weeks.
> Nothing errored.

If something errored, that comes first, in the same sentence, with the period
said once: "tribunal couldn't decide 6 times, and compass held 1 write, in
the last 4 weeks." With errors and no holds: "tribunal couldn't decide 6
times in the last 4 weeks, and no gate held anything." With no decisions at
all: "No gate decided anything in the last 12 weeks." "Nothing errored" only
appears when no gate errored.

### One panel per gate, in a fixed order

compass, warden, customs, tribunal, governor. A fixed order keeps a gate from
moving around as its counts change.

- **Weekly stacked bars, 12 weeks.** Bottom to top: blocked or flagged,
  passed, skipped. Errors are not in the stack: a week with errors shows its
  count under the bar in the danger color, beside the session count, so a
  burst of errors can't flatten the decisions. Each chart also renders a
  hidden table of its numbers, errors included, for screen readers.
- **One line of counts** for the last 4 weeks, e.g. "Held 14 of 212
  evaluated writes · 3 overridden · couldn't decide 2". The error clause
  appears only when it's nonzero. When compass or tribunal evaluated nothing,
  the line gives its skips instead of a "0 of 0" rate: "Skipped 12 stops".
  Skips stay in the bars' height: they are what the gate did that week.
- **Per-gate notes from §1,** written once in `lib/gates.ts`:
  - warden: "warden records blocks, not passes, so there's no rate. It
    records no errors."
  - tribunal, when it errored: "When tribunal can't decide, the stop goes
    ahead."
  - customs: "Egress records a flag, not whether the call was stopped."
  - governor: "governor records allow and block as one event, so only checks
    are counted. It records no errors." governor's chart is a single
    `checked` series, not a blocked/passed stack.

### Reusing the existing charts

`DayBar` draws one day's duration, and `Sparkline` and `FailureRateChart`
take `PluginWeek` and draw a failure rate, so none of them fits as-is.
Phase 2:

- **Moves** `FailureRateChart`'s `weekLabel` and `HIDDEN` helpers, and its
  bar geometry constants, into a shared `components/weekBars.ts`.
- **Builds** `GateWeekChart` on that module, with stacked segments in
  existing brand tokens: held in `--plate-gold`, passed in `--heat-high`,
  skipped in `--heat-low`. No new token is introduced. Held was first
  `--teal`, which sits beside `--heat-high` in both themes, so in the browser
  a hold was indistinguishable from a pass. Gold is the plate the brand keeps
  for "look at this" that isn't a failure.
`FailureRateChart` keeps its behavior, and its tests guard that.

Dropped in Phase 2: generalizing `Sparkline` for a held-per-week sparkline
in the lead. Every gate's panel already charts its twelve weeks at full
size, so a sparkline would repeat the panels in miniature, and `Sparkline`
stays a failure-rate mark for the Plugins list.

### Recent holds

Under the panels: the 25 most recent sessions where any gate blocked or
flagged something. Each row shows the gate, the count, the machine, the
project and when, and links to `/sessions/:machineId/:sessionId`. These are
the same fields `failed_sessions` already sends: no file path, prompt or
command, because the API has none.

### Empty states

Each gate panel is in exactly one of these states:

| State | Test | Copy |
|---|---|---|
| Decided | any classified event in the window | the chart |
| Enabled, silent | enabled on a reporting machine, no events | "Enabled on 2 machines, no decisions in 12 weeks." Customs adds: "It records nothing until a command or a secret triggers it." |
| Not enabled | no reporting machine has it enabled | "Not enabled on any machine that reports its plugins." Customs adds that it's opt-in, with a link to its README. |
| Unknown | no machine reports an inventory | "No machine has reported its plugins yet." |

"Enabled" uses `installedOnlookerPlugins`, the rule the Plugins page's
`silent` list already uses. Customs' own opt-in is its `enabledPlugins`
entry, which is what the inventory reports, so "not enabled" covers it
correctly.

## 4. API: `GET /api/gates?tz=`

Browser-authenticated like `/api/plugins`. `tz` is required, with the same
`invalid_timezone` 400. It reuses `readWindow`, `place`, `reporting` and
`readMachines` from `apps/api/src/db/plugin-health.ts`, so the same twelve
weeks and the same rule for skipping bad rows apply.

```ts
interface GatesOverview {
	window: { start: string; weeks: number };
	/** Always all five, in the fixed order. */
	gates: {
		name: "compass" | "warden" | "customs" | "tribunal" | "governor";
		/** Twelve, oldest first; zeros for a week with no events. */
		weeks: {
			week_start: string;
			sessions: number; // sessions carrying any classified event of the gate
			blocked: number;
			flagged: number;
			passed: number;
			skipped: number;
			overridden: number; // also counted in skipped; compass only
			errored: number;
			checked: number;
		}[];
		installed_machines: number;
	}[];
	reporting_machines: number;
	/** Newest first, at most 25. */
	recent_holds: {
		machine_id: string;
		session_id: string;
		started_at: string;
		machine_name: string;
		projects: { key: string; basis: "remote" | "root" }[];
		holds: { gate: string; blocked: number; flagged: number }[];
	}[];
}
```

The API returns counts only. Sentences, notes and the period math live in the
web app's `lib/gates.ts`, as on the Plugins pages, so wording changes ship
without an API deploy.

Event counts, not sessions, are the unit. Gates fire per tool call, and "held
14 writes" is what a person wants to know. `sessions` is still sent per week,
so a week of 200 checks built on one session reads as one session.

Sessions synced by a CLI older than 2.12.0 carry no per-type counts and add
nothing. That understates rather than invents, as the Plugins page does.

## 5. Contract and mock

New `packages/api-contract` cases, asserted against the real API
(`apps/api/src/contract.test.ts`) and the web mock
(`apps/web/src/api/api-contract.test.ts`):

- **No token:** 401.
- **Valid token:** 200 with `window`, `gates` and `recent_holds` (arrays even
  for a fresh account). The contract's matchers can say "an array" but not
  its length, so "always five gates" is pinned in the route and reader tests.
- **No timezone:** 400 `invalid_timezone`.

The mock in `apps/web/src/api/mockApi.ts` holds no sessions (it can't receive
a machine push, the reason its `/api/plugins` is empty too), so it answers
what the API gives a fresh account: all five gates, twelve weeks of zeros,
no holds. A populated page in dev comes from `pnpm dev` against the seeded
API (§6), not the mock.

## 6. Tests per layer (Phase 2)

| Layer | What it proves |
|---|---|
| `plugin-health/gates.test.ts` | Every gate type maps to the outcome in §2; the gate list matches the schema's gate prefixes; `overridden` also counts as skipped; the `errored` types are exactly the gate plugins' `failed`-role types less `governor.ledger.write_failed`; an unknown type is ignored, not thrown on; `__proto__` doesn't read through. |
| `api/db/gates.test.ts` | Twelve weeks of zeros for a fresh user; a session's counts land in its week in the reader's zone; another user's sessions never appear; recent holds are newest first and capped at 25; a bad row is skipped. |
| `api/routes/gates.test.ts` | 400 without `tz`; a machine token is refused. |
| Contract | Both cases, real API and mock. |
| `web/lib/gates.test.ts` | Lead sentence for no decisions, errors present, and holds only; the per-gate notes; the 4-week line, with the error clause only when nonzero; no copy says an error let anything through except tribunal's. |
| `web` page test | Each empty state; links to the session route; the hidden table carries the chart's numbers. |
| `seed-dev` | Fixtures gain gate events, so `pnpm dev` shows a populated page. compass carries them, not customs: the inventory keeps customs installed with no events for the Plugins page's silent line. The seeded page shows compass and tribunal decided, customs and governor enabled but silent, and warden off. |

## 7. Not in this work

- Splitting `governor.gate.checked` into blocked and allowed types, and
  `customs.egress.flagged`'s record-only case into its own type. Both are
  ecosystem and schema changes and belong in an issue of their own. Once
  they're registered, `gates.ts` maps the new types and governor gets a real
  blocked/passed chart.
- Rates. Only compass, tribunal and customs' destructive check have a pass
  type, and a rate on the page for three gates but not five invites
  comparing them. Counts first; rates can follow once every gate has a
  denominator.

## Issues

This work is ONL-371, "Onlooker can't show what a gate decided: a block and
a pass count as the same output".

Not filed: an ecosystem issue, if the governor and customs gaps are worth
closing:

> **governor and customs record a gate's decision only in the payload, so a
> session summary can't tell a block from an allow**
>
> `governor.gate.checked` carries `decision: allow | block`, and
> `customs.egress.flagged` carries `ask | deny | none`. Session summaries
> keep types, not payloads, so the Gates page can only count governor checks
> and customs flags. Split them into types of their own, e.g.
> `governor.gate.blocked` / `governor.gate.allowed` and
> `customs.egress.recorded` for `none`, keeping the old types as deprecated.
