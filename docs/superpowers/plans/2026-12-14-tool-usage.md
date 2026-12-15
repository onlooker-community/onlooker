# Tool usage on Session detail Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** With `onlooker tool-usage on`, each session carries per-tool call and
failure counts and a bounded list of failure marks, and Session detail shows
them. With it off, nothing is read or sent.

**Architecture:**

- **CLI:** a pure fold (`tool-usage.ts`) over records narrowed from Claude Code
  transcripts. Transcripts are located by the existing ONL-343 discovery in
  `transcripts.ts` and read after the session fold, behind their own consent
  flag. Results go on the session summary as `tools`.
- **API:** the API stores two cascading child tables, `session_tools` and
  `session_tool_marks`, replaced whole on each report. On the single-session
  read it computes runs and repeats in one pass. The fingerprint never leaves
  the database.
- **Web:** the web app renders what the API computed.

**Tech Stack:** TypeScript, Node (CLI), Cloudflare Workers + D1 + Drizzle (API,
`packages/db`), React + Vitest (web), pnpm + turbo.

**Spec:** `docs/superpowers/specs/2026-12-14-tool-usage-design.md`. Read it
first. Its Step 0 answers are binding.

## Global Constraints

- **Never read, store, send or log** a tool's input, output, error text, a file
  path or a command line. The CLI reads `input` only to fingerprint it and to
  take a Bash command's first word.
- **Fields read from a transcript line, and nothing else:**
  - `type`, `timestamp`;
  - `message.content[].{type,id,name,input}` (`tool_use`);
  - `message.content[].{type,tool_use_id,is_error}` (`tool_result`);
  - `permissionDecision.decision`.
- **Only lines whose `type` is `"user"` or `"assistant"` count.** Never
  `api-request-blob`.
- **Failure:** `is_error === true` and `permissionDecision?.decision !== "reject"`.
  - A denied call is not a call, a failure or a pass. Neither is a call with no
    result.
  - Pairing is by `tool_use.id` = `tool_result.tool_use_id`, and the first one
    seen wins.
- **Fingerprint:**
  - `createHmac("sha256", secret + sessionId).update(canonical(input)).digest("hex").slice(0, 16)`;
  - `canonical`: JSON with keys sorted at every depth, and the top-level
    `description` key dropped;
  - `secret`: 32 random bytes, hex, made on first use. It is stored as
    `toolUsageSecret` in `cli.json` (mode 0600) and never sent.
- **Limits.** Each one is a named constant, kept equal between the CLI and the
  API by `scripts/source-guards.test.sh`:

  | Constant | Value |
  |---|---|
  | `MAX_TOOLS_PER_SESSION` | `64` (the overflow is merged into `OTHER_TOOL = "(other)"`) |
  | `MAX_TOOL_MARKS` | `100` |
  | `TOOL_NAME_PATTERN` | `/^[A-Za-z0-9_.:-]{1,128}$/` (plus the literal `"(other)"`) |
  | `TOOL_PROGRAM_PATTERN` | `/^[a-z0-9_.+-]{1,32}$/` |
  | `TOOL_FINGERPRINT_PATTERN` | `/^[0-9a-f]{16}$/` |
  | `MAX_TOOL_COUNT` | `1_000_000` |
  | `TOOL_AT_PATTERN` | `/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/` (also `Date.parse` must be finite) |

  The CLI ignores any record whose `at` fails `TOOL_AT_PATTERN`, so a stray
  timestamp can't get a whole sessions report refused. The API stores no other
  free text.

- **`tools` on the summary follows the `usage` rule:** absent keeps what's
  stored, `null` clears it, an object replaces it. `off` uses
  `DELETE /machine/session-tools`.
- **No tool data means no number.** Never render 0 for a session without
  `tools`. A failure rate needs at least 5 calls; Session detail shows no rate
  at all.
- **Web:** use tokens and `PALETTE` only, never a raw color. Use a real
  `<table>`. Touch targets are 44px. Abaddon icons only at 16, 32 or 48px, and
  Panel icons from `UNPLATED_ICONS`.
- **Verify** with `pnpm --filter <pkg> lint`, `pnpm typecheck` and
  `pnpm --filter <pkg> test <file>` (no `--`).
  - Never run `lint:fix`, `biome check --write` or any other shell formatter.
    Fix findings with the Edit tool (lineage).
  - Run `scripts/source-guards.test.sh` before calling the branch green.
- **Commits:** each task ends in one local commit on
  `meagan/onl-355-tool-usage`. Nothing is pushed, and no PR is opened. The
  user allowed this on 2026-12-14. Message format:
  `<type>(<scope>): <subject> :emoji:`, American English, with a body that
  explains why and ends in "Refs ONL-355".

## Review Focus

1. **A transcript that repeats a call's lines** (a resumed session, or the
   assistant record written once per content block). Counts must not double.
   Test in Task 1.
2. **A failure followed by a pass of a different input to the same tool.** It is
   not a recovery: only the same fingerprint recovers. Test in Task 5.
3. **A session reported before tool usage was turned on, then again after.** The
   first report has no `tools` field, and the stored value stays null until a
   report carries one. Test in Task 4.
4. **A Bash command starting with an env assignment, a path, or a program not on
   the list** (`FOO=1 /usr/local/bin/pnpm test`, `./run.sh`). The first gives
   `pnpm`; the others give no program. Test in Task 1.
5. **A session whose marks hit `MAX_TOOL_MARKS`.** The page says "Showing the
   first N failures of M", where M is the sum of `failed`. Tests in Tasks 5
   and 6.

---

### Task 1: The pure fold, `tool-usage.ts`

**Files:**
- Create: `apps/cli/src/tool-usage.ts`
- Test: `apps/cli/src/__tests__/tool-usage.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type ToolRecord =
    | { kind: "call"; id: string; name: string; input: unknown; at: string }
    | { kind: "result"; id: string; isError: boolean; denied: boolean; at: string };
  export interface ToolMark { at: string; tool: string; program?: string; fingerprint: string; failed: boolean }
  export interface SessionTools { by_tool: Record<string, { calls: number; failed: number }>; marks: ToolMark[] }
  export function foldTools(records: Iterable<ToolRecord>, opts: { sessionId: string; secret: string }): SessionTools | null
  export function fingerprint(input: unknown, sessionId: string, secret: string): string
  export function programOf(command: unknown): string | undefined
  export const PROGRAMS: ReadonlySet<string>
  ```
  The constants from Global Constraints are exported here as well.

- [ ] **Step 1: Write the failing tests** in `tool-usage.test.ts`:
  - **"counts a paired call once, however often its lines repeat":** two
    identical call records and two identical results with the same id give
    `by_tool.Bash = { calls: 1, failed: 0 }`.
  - **"counts a failure only from is_error, never a denial":** an error result
    with `denied: true` adds nothing to `calls` or `failed`. One with
    `denied: false` adds 1 to each.
  - **"leaves out a call with no result, and a result with no call."**
  - **"is null when no call was paired."**
  - **"marks every failure, and the first pass after each failing run of a
    fingerprint":**
    - fail A, fail A, pass A, pass A, fail B gives 3 failures plus 1 pass, in
      time order;
    - fail A, pass A, fail A, pass A gives 2 failures plus 2 passes.
  - **"stops marking at MAX_TOOL_MARKS but keeps counting":** 150 failures give
    100 marks, and `failed` is 150.
  - **"merges tools past MAX_TOOLS_PER_SESSION into (other), most calls kept."**
  - **"drops a tool name outside TOOL_NAME_PATTERN."**
  - **"fingerprints the same input the same way regardless of key order, and
    ignores description":** `{command:"x",description:"a"}` and
    `{description:"b",command:"x"}` match.
  - **"fingerprints differently in another session, or with another secret."**
  - **"takes the program after env assignments and a path, from the list
    only":**
    - `FOO=1 /usr/local/bin/pnpm test` gives `pnpm`;
    - `./run.sh` gives `undefined`;
    - `rm-secret-tool x` gives `undefined`;
    - a non-string gives `undefined`.
  - **"puts a program only on Bash marks."**
  - **"never carries input text":**
    `JSON.stringify(foldTools(...))` doesn't contain `SECRET-INPUT`, when the
    inputs hold that string.

- [ ] **Step 2: Run it and see it fail**

  Run `pnpm --filter @onlooker/cli test tool-usage`. Expected: FAIL, because the
  module isn't found.

- [ ] **Step 3: Implement `tool-usage.ts`**
  - Pair calls and results in maps keyed by id.
  - Sort the paired calls by their result's `at`.
  - Walk them once. A pass gets a mark when the previous paired call with the
    same fingerprint failed. Keep a `lastFailed: Map<fingerprint, boolean>`.
  - `PROGRAMS` holds:

    `git pnpm npm npx node bun yarn deno python python3 pip pip3 uv ruby bundle cargo rustc go make cmake docker kubectl gh jq curl wget rg grep sed awk ls cat find mkdir rm mv cp ln chmod tar zip unzip mise brew bats shellcheck biome tsc vitest jest eslint prettier wrangler op bd claude onlooker bash sh zsh fish ssh scp rsync sqlite3 psql`

- [ ] **Step 4: Run the tests and see them pass**

  Run `pnpm --filter @onlooker/cli test tool-usage`. Expected: PASS.

### Task 2: Read tool records from transcripts

**Files:**
- Modify: `apps/cli/src/transcripts.ts`
- Test: `apps/cli/src/__tests__/transcripts.test.ts`

**Interfaces:**
- Consumes:
  - `ToolRecord`, `SessionTools`, `foldTools` (Task 1);
  - the existing `findTranscripts` and `claudeConfigDir`.
- Produces:
  ```ts
  export async function readSessionTools(files: string[], sessionId: string, secret: string): Promise<SessionTools | null | undefined>
  // undefined: no file could be read; null: files were read and held no paired call.
  export async function toolsForSessions(env: NodeJS.ProcessEnv, sessionIds: string[], secret: string): Promise<Map<string, SessionTools | null>>
  ```

- [ ] **Step 1: Write the failing tests:**
  - **"reads tool calls and results, and no text":** a fixture whose call input
    and result content hold `SECRET-INPUT` and `SECRET-OUTPUT`. The folded
    value's JSON contains neither.
  - **"skips api-request-blob lines":** a blob line carrying a `tool_result`
    with `is_error: true` changes nothing.
  - **"treats a permissionDecision reject as denied":** the result line has
    `permissionDecision: { decision: "reject", source: "hook" }` and
    `is_error: true`, which gives no call and no failure.
  - **"counts a subagent's calls in the parent session."**
  - **"is undefined when no file could be read, so nothing is sent."**
  - **"has an entry only for sessions with a readable transcript."**
  - **"skips a line that isn't JSON."**

- [ ] **Step 2: Run them and see them fail**

  Run `pnpm --filter @onlooker/cli test transcripts`.

- [ ] **Step 3: Implement `readSessionTools` and `toolsForSessions`**
  - Stream with `readline`, like `eachUsageRecord`.
  - Skip, unparsed, any line that contains neither `"tool_use"` nor
    `"tool_result"`.
  - `narrowTool(record): ToolRecord[]` keeps only the fields in Global
    Constraints.
  - Each file has its own try/catch, as `readSessionUsage` does.

- [ ] **Step 4: Run the tests and see them pass**

  Run `pnpm --filter @onlooker/cli test transcripts`.

### Task 3: The setting, the command and sync

**Files:**
- Modify:
  - `apps/cli/src/config.ts` (adds `toolUsage?: boolean`,
    `toolUsagePending?: "clear"`, `toolUsageSecret?: string`);
  - `apps/cli/src/api.ts` (`clearSessionTools()` → `DELETE /machine/session-tools`);
  - `apps/cli/src/commands/sync.ts`, `apps/cli/src/commands/status.ts`;
  - `apps/cli/src/cli.ts` (the command and its help line);
  - `apps/cli/src/sessions.ts` (`tools?: SessionTools | null` on
    `SessionSummary`, documented like `usage`).
- Create: `apps/cli/src/commands/tool-usage.ts`
- Test:
  - `apps/cli/src/__tests__/sync.test.ts`
  - `apps/cli/src/__tests__/tool-usage-command.test.ts`
  - `apps/cli/src/__tests__/config.test.ts`

**Interfaces:**
- Consumes: `toolsForSessions` (Task 2).
- Produces:
  - the summary field `tools`;
  - `machineSecret(env): string`, which reads `toolUsageSecret` or creates it
    and writes it once.

- [ ] **Step 1: Write the failing tests:**
  - **"reads no transcript for tools, and sends no tools field, until turned
    on":** spies on `toolsForSessions`.
  - **"sends each session's tools once on, with only the allowed fields":**
    - every key of `tools` is `by_tool` or `marks`;
    - every mark key is in `at, tool, program, fingerprint, failed`;
    - the body has no `SECRET-` string.
  - **"still reports the sessions when a transcript can't be read."**
  - **"turning it off records false before it clears, and a failed clear
    retries at the next sync and sends no tools meanwhile."**
  - **"keeps the secret across runs, writes it 0600, and never puts it in a
    body or a log":** captures the request body and console output.
  - **"on prints exactly what is sent":** the output contains the line `tool
    names, whether each call failed, and when; no commands, file names,
    prompts or replies`.
  - **"status shows tool usage."**

- [ ] **Step 2: Run them and see them fail**

  Run `pnpm --filter @onlooker/cli test sync` and
  `pnpm --filter @onlooker/cli test tool-usage-command`.

- [ ] **Step 3: Implement**
  - Mirror `commands/usage.ts` (`whatIsSent`, on/off/status, the pending
    clear).
  - In `sync.ts`:
    - read tools only when `config.toolUsage === true` and no clear is pending;
    - add `tools` only for sessions in the map, after the fold;
    - a thrown read becomes the note `Tool usage not read (<ErrorClass>).`,
      naming only the error's class: a message can carry a path (R4).
  - The `on` text:
    ```
    Each sync then sends, per session: tool names, whether each call failed, and when; no commands, file names, prompts or replies.
    Shell calls also send the program's name when it's a common one (git, pnpm, …).
    Repeated calls are matched by a code made on this machine, which can't be turned back into the call.
    Turn it off with `onlooker tool-usage off`, which also clears what this machine sent.
    ```

- [ ] **Step 4: Run the tests and see them pass**

  Run the same commands, then `pnpm --filter @onlooker/cli lint` and
  `pnpm typecheck`.

### Task 4: Storage and ingest

**Files:**
- Modify:
  - `packages/db/src/schema.ts` (`session_tools`, `session_tool_marks`);
  - `packages/db/src/expected-schema.ts` (regenerated);
  - `apps/api/src/db/session-summaries.ts` (the batch);
  - `apps/api/src/routes/sessions.ts` (validation);
  - `apps/api/src/router.ts` (DELETE);
  - `scripts/source-guards.test.sh` (the constants).
- Create:
  - `packages/db/migrations/0029_*.sql`, generated;
  - `apps/api/src/db/session-tools.ts`.
- Test: `apps/api/src/routes/sessions.test.ts`

**Interfaces:**
- Produces, in `apps/api/src/db/session-tools.ts`:
  ```ts
  export function isValidTools(value: unknown): value is SessionToolsInput | null   // the Global Constraints limits
  export function toolsStatements(db, machineId: string, sessionId: string, tools: SessionToolsInput | null | undefined): BatchItem[]  // undefined → []
  export async function clearSessionTools(db, userId: string, machineId: string): Promise<number>
  ```

- **`session_tools` columns:** `machine_id`, `session_id`, `tool` (text),
  `calls` and `failed` (integer, not null).
  - Primary key: `(machine_id, session_id, tool)`, in column-name order per
    ONL-199.
  - Composite foreign key to `session_summaries(machine_id, session_id)` with
    `onDelete("cascade")`, plus an index on `(machine_id, session_id)`.
- **`session_tool_marks` columns:** `machine_id`, `session_id`, `seq`
  (integer), `at` (text), `tool`, `program` (nullable), `fingerprint`, `failed`
  (integer 0/1). Same foreign key and index.

- [ ] **Step 1: Write the failing tests:**
  - **"stores a session's tools and replaces them on re-report, never
    adding."**
  - **"keeps stored tools when a report has no tools field."**
  - **"clears tools on null."**
  - **"rejects a tool name, a program or a fingerprint outside its pattern, a
    negative or fractional count, and more than MAX_TOOL_MARKS marks,"** each
    with 400 `invalid_request`.
  - **"DELETE /machine/session-tools clears only this machine's rows, and
    another user's machine is untouched."**
  - **"the migration runs over a database with existing session_summaries
    rows":** they keep their data, and their `tools` reads as null.
  - **"pruning a session removes its tool rows":** this goes through the
    existing retention test helpers, with an explicit `now`.

- [ ] **Step 2: Run them and see them fail**

  Run `pnpm --filter @onlooker/api test sessions`.

- [ ] **Step 3: Implement**
  - Edit `schema.ts`, then generate:
    `pnpm --filter @onlooker/db generate:migrations` and
    `pnpm --filter @onlooker/db generate:expected-schema`.
  - Never hand-edit an old migration.
  - Add `toolsStatements` to the `putSessionSummaries` batch, after the usage
    statements.
  - Add the constants to `source-guards.test.sh`, beside the `TITLE_MAX` and
    `MAX_TYPES_PER_SESSION` checks.

- [ ] **Step 4: Run the tests and see them pass**

  Run `pnpm --filter @onlooker/api test sessions`,
  `pnpm --filter @onlooker/api test schema-drift` and
  `scripts/source-guards.test.sh`.

### Task 5: The single-session read, with runs and repeats

**Files:**
- Modify:
  - `apps/api/src/db/session-summaries.ts` (`getSessionSummary`,
    `SessionSummaryRow`);
  - `apps/api/src/db/session-tools.ts`.
  - Not `packages/api-contract`: its table has no 200 case for the
    single-session read, as for ONL-343's `usage`.
- Test:
  - `apps/api/src/db/session-tools.test.ts`
  - `apps/api/src/routes/sessions.test.ts`

**Interfaces:**
- Produces, on `SessionSummaryRow.tools: SessionToolsView | null`:
  ```ts
  interface SessionToolsView {
    tools: { tool: string; calls: number; failed: number }[];   // calls desc, then name
    calls: number; failed: number;                               // totals
    marks: { at: string; tool: string; program: string | null; failed: boolean;
             run: { index: number; of: number } | null;          // on failures in a run of >= 2
             after: number | null }[];                           // on a pass: failures it ended
    failure_marks: number;                                       // failures among marks
    capped: boolean;                                             // marks.length >= MAX_TOOL_MARKS (R7)
    repeats: { tool: string; program: string | null; failures: number;
               first_at: string; last_at: string; recovered_at: string | null;
               cut: boolean }[];  // first_at order; cut: open at the end of a capped list (R7)
  }
  export function viewOf(tools: StoredTool[], marks: StoredMark[]): SessionToolsView | null  // pure, one pass
  ```
  `fingerprint` never appears in the view.

- [ ] **Step 1: Write the failing tests** in `session-tools.test.ts`, for
  `viewOf`:
  - **"a single failure is no run"**;
  - **"two failures in a row are a run of 2"**;
  - **"three is a run of 3"** and **"four is a run of 4"**, each with
    `run.index` set in order;
  - **"a later pass of the same fingerprint recovers the run, and its mark
    carries after":** `recovered_at` is the pass's `at`;
  - **"a pass in between breaks the run into two"**;
  - **"a different fingerprint never joins a run, even for the same tool"**;
  - **"a run with no pass did not recover"** (`recovered_at: null`);
  - **"the view never carries a fingerprint"**;
  - **"failure_marks below failed means the marks were capped."**

  In `sessions.test.ts`:
  - **"the single-session read carries tools, and null for a session without
    them."**
  - **"another user's session is still a 404."**

- [ ] **Step 2: Run them and see them fail**

  Run `pnpm --filter @onlooker/api test session-tools`.

- [ ] **Step 3: Implement `viewOf`**
  - Read both tables in the same request.
  - Add the field to `toSessionSummaryRow` and `StoredSessionRow` only for the
    single read. Leave the list reads unchanged.
  - Update the web mirror of `SessionToolsView` in `sessionsApi.ts`.

- [ ] **Step 4: Run the tests and see them pass**

  Run the commands above, then `pnpm typecheck`.

### Task 6: Session detail

**Files:**
- Modify:
  - `apps/web/src/api/sessionsApi.ts` (the `SessionToolsView` type);
  - `apps/web/src/pages/SessionDetailPage.tsx`.
- Create: `apps/web/src/lib/sessionTools.ts` (pure copy and layout helpers)
- Test:
  - `apps/web/src/__tests__/session-tools.test.ts`
  - `apps/web/src/__tests__/session-detail-page.test.tsx`

**Interfaces:**
- Consumes: `SessionToolsView` (Task 5).
- Produces:
  ```ts
  export function toolLabel(tool: string, program: string | null): string   // "Bash · pnpm"; "mcp__a__b" → "a · b"
  export function toolLead(view: SessionToolsView): { calls: string; failed: string | null; loop: string | null }
  export function toolFindings(view: SessionToolsView, tz: string): string[]  // at most 3, loops first
  export function timelinePlacement(view: SessionToolsView, startedAt: string, endedAt: string | null): { pct: number; mark: SessionToolsView["marks"][number] }[]
  ```

**Copy.** `{…}` marks a value; the bold parts render with `LeadValue`.

- **Lead, with tools:**
  - "This session ran {length} and made **{N} tool calls**."
  - Then, when `failed > 0`: " **{F}** failed", followed by one of:
    - ", and one **{label}** call failed {k} times in a row before it passed."
      (the longest recovered run of 3 or more);
    - ", and one **{label}** call failed {k} times in a row and did not pass."
    - "."
  - When `failed === 0`: " None failed."
  - Without tools, the current lead is unchanged.
- **Stat band, with tools:** `compactions` is replaced by `{N} tool calls` and
  `{F} failed` (danger when > 0). The other items stay.
- **Worth a look, at most 3:**
  - a run of 3 or more that recovered: "A {label} call failed {k} times in a
    row from {t1} to {t2}, then passed at {t3}. It cost about {m} minutes."
    `{m}` is measured from first failure to pass;
  - a run of 3 or more that didn't: "A {label} call failed {k} times in a row
    from {t1} to {t2}, and did not pass.";
  - a run of 2 that didn't recover: "{label} failed twice, at {t1} and {t2},
    and was not tried again."
- **"Failures over time":**
  - The caption is "Each mark is one failed tool call."
  - The strip runs from `started_at` to `ended_at`, or to the last mark if the
    session hasn't ended, with 5 clock ticks. Marks are danger-colored, and a
    pass is the accent color.
  - The strip has `role="img"` and an `aria-label` listing every mark, such as
    "2:09 pm, Bash · git failed".
  - The list below gives each mark's clock time, its label, and "Failed once",
    "Failed, {i} of {n}" or "Passed, after {n} failures".
  - When `failure_marks < failed`: "Showing the first {failure_marks} failures
    of {failed}."
- **"Repeated failures":**
  - The caption is "The same call, failing again and again. Only the tool and
    the program name are shown, never what was passed to it."
  - Each row shows the label, "The same call failed {n} times in a row, from
    {t1} to {t2}." and "Recovered" or "Did not recover".
- **"Tools used":** a `<table>` with columns Tool, Calls, Failed and Share of
  calls. The share bar's width is `calls / total` of the bar.
- **No tools:** a caption line in the page's information style: "Tool failures
  need tool names. Turn them on with `onlooker tool-usage on`." It is not a
  danger panel, and it has no button.

- [ ] **Step 1: Write the failing tests:**
  - **lead wording:** with tools, without tools, with no failures, and with a
    recovered and an unrecovered loop;
  - **"no number without data":** a session with `tools: null` renders no
    "tool calls" text and no "0";
  - **"findings cap at 3, loops first"**;
  - **"the timeline's text alternative names every mark"**;
  - **"table share math"**;
  - **"the capped note appears only when failure_marks < failed"**;
  - **"the off-state line appears without tools"**;
  - **`toolLabel`** for Bash with and without a program, and for an MCP name.

- [ ] **Step 2: Run them and see them fail**

  Run `pnpm --filter @onlooker/web test session-tools` and
  `pnpm --filter @onlooker/web test session-detail-page`.

- [ ] **Step 3: Implement**
  - Read `SessionDetailPage.tsx`, `components/StatBand.tsx`,
    `components/ui.tsx` and `packages/brand/tokens.css` first.
  - Each section is a `Panel` with a `data-testid`: `session-tool-failures`,
    `session-tool-repeats`, `session-tools`.

- [ ] **Step 4: Run the tests and see them pass**

  Run the commands above, then `pnpm --filter @onlooker/web lint`,
  `pnpm typecheck` and `pnpm -F @onlooker/brand test`.
