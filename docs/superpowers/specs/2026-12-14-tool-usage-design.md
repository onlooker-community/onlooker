# Tool usage on Session detail (ONL-355)

Onlooker counts events by kind but not which tool ran or whether it failed. This
records, per session and only when the person turns it on, how many calls each
tool made, how many failed, and a bounded list of failure marks, and shows them
on Session detail.

Decided with the user on 2026-12-14:

- **Session detail only.** The Plugin page stays as it is (see "Plugin
  attribution").
- **Shell program names are sent from an allowlist.**

## Step 0 answers

### What exists today

The schema has seven tool event types, all with role `observed`:
`tool.file.read`, `tool.file.write`, `tool.file.edit`, `tool.shell.exec`,
`tool.web.fetch`, `tool.agent.spawn` and `tool.agent.complete`
(`@onlooker-community/schema` `event-types.ts:12-18`, `event-roles.ts:69-75`).

- **No tool name.** No MCP tool has an event type at all.
- **No error flag, error class or tool-use id.** Only `exit_code`,
  `status_code` and `blocked` exist, inside payloads.
- **Their payloads are the sensitive part:** `path`, `command`, `url`,
  `working_directory`.
- `summarizeSessions` never reads payloads, by design (`sessions.ts:6-14`).
- The local log held only 43 `tool.*` events when this was written.

### Source: the transcript

The CLI already reads Claude Code transcripts for token counts (ONL-343,
`apps/cli/src/transcripts.ts`). It finds `<config>/projects/*/<id>.jsonl` and
the subagent files by session id. It reads them after the fold, behind its own
consent flag, and treats a file it can't read as no data.

This reader reuses that discovery. From each line it reads only these fields:

| Line | Fields read |
|---|---|
| `assistant` | `tool_use` blocks: `id`, `name`, `input` (`input` is fingerprinted locally and never kept) |
| `user` | `tool_result` blocks: `tool_use_id`, `is_error` |
| `user` line carrying a result | top-level `timestamp` and `permissionDecision.decision` |

Only lines whose `type` is `user` or `assistant` count. Claude Code's
`api-request-blob` lines carry copies of the same blocks (see the compass fix in
ONL-345).

### Pairing

A call and its result are paired by `tool_use.id` = `tool_result.tool_use_id`.
Measured over transcripts from 2026-12-10 on: 7,662 calls and 7,661 results,
with no repeated ids. The one call with no result was a Bash call.

- **Duplicate ids:** the first call and the first result win.
- **A call with no result** (an interrupt, a killed session, a call still
  running): it isn't counted as a call, a failure or a pass. An interrupted call
  leaves only a user text line, "[Request interrupted by user for tool use]",
  and no result.
- **A result with no call:** ignored.

### What counts as a failure

A **failure** is a result whose `is_error` is `true` and whose line's
`permissionDecision.decision` isn't `reject`. A **denied** call is one whose
line has `permissionDecision.decision == "reject"`. That covers:

- hook blocks (`source: "hook"`, `reasonCode: "hook:PreToolUse"`);
- config rules and safety checks (`source: "config"`);
- the person rejecting at the prompt (`source: "user_reject"`).

These are about 40% of error results (116 of 285). A denied call isn't a
failure of the tool, and it isn't a call either, because the tool never ran. It
is left out of both counts.

A result with no `permissionDecision` (input validation, MCP errors, "string to
replace not found") is judged by `is_error` alone. An interrupted call has no
result (see "Pairing"). No text is read to decide any of this.

### Plugin attribution

Onlooker's plugins expose hooks, not tools. None of the roughly 9,600 calls
since 2026-12-01 belongs to one. A hook block records only
`reasonCode: "hook:PreToolUse"`, not which hook, so it can't be attributed
without reading the error text.

MCP tool names are `mcp__<server>__<tool>`. A plugin's server is named
`plugin_<plugin>_<server>`, and that split is ambiguous when either part
contains `_`.

So no call is attributed to a plugin, and the Plugin page is unchanged. Session
detail shows an MCP tool as `<server> · <tool>`, split on the first and last
`__` of its name. That is display only.

### Fingerprint

`HMAC-SHA256(key = machineSecret || sessionId, message = canonical(input))`,
truncated to 16 hex characters.

- **`canonical`:** JSON with object keys sorted at every depth. String values
  are kept as they are (whitespace inside a command can change its meaning).
  Arrays keep their order.
- **Excluded:** each input's `description` key, at the top level only. It is
  the agent's commentary, and a retry often rewords it.
- **`machineSecret`:** 32 random bytes, made on first use and stored with the
  CLI config (mode 0600). It never leaves the machine.

Without a secret the key would only be the session id, which the server knows.
Then a common input such as `{"command":"git status"}` could be recovered by
hashing guesses. With the secret, the server can only see that two marks in one
session share an input. Including the session id in the key means the same
input hashes differently in every session.

### Program name (shell calls)

For a `Bash` call:

1. Take the command's first word, after any `NAME=value` assignments.
2. Strip any directory part (`/usr/bin/git` becomes `git`).
3. Send it only if it is on `PROGRAMS` in `tool-usage.ts`, a fixed list of
   common developer programs (`git`, `pnpm`, `npm`, `node`, `bun`, `python3`,
   `cargo`, `go`, `make`, `docker`, `gh`, `jq`, `curl` and others).

Anything else, a pipeline's later stages included, is sent as no program.

### Subagents and resumed sessions

- **Subagents:** a subagent's calls count in the parent session, as its tokens
  already do. Its transcript is in `<id>/subagents/*.jsonl` and has its own
  `tool_use` ids, so nothing is counted twice.
- **Resumed sessions:** a resumed session has its own session id and file. Ids
  are deduped within a session, so a resumed file that repeats history doesn't
  double-count inside that session.

### Storage and limits

| Table | Key | Columns |
|---|---|---|
| `session_tools` | `(machine_id, session_id, tool)` | `calls`, `failed` |
| `session_tool_marks` | `(machine_id, session_id, seq)` | `at`, `tool`, `program` (nullable), `fingerprint`, `failed` |

Both tables cascade from `session_summaries`, so `RETENTION_DAYS = 180` pruning
and account deletion need nothing of their own. Both are replaced whole on each
report, as `session_usage` is.

| Limit | Value |
|---|---|
| Tools per session | 64, most calls first. The rest are merged into one `(other)` row. |
| Marks per session | 100 (`MAX_MARKS`), in time order. A mark is every failure, plus each pass whose `(tool, fingerprint)`'s previous paired call failed (for "Recovered" and the teal mark). Once full, later marks are dropped. |
| Tool name | 1-128 characters of `[A-Za-z0-9_.:-]`. Anything else is dropped. |
| Program | 1-32 characters of `[a-z0-9_.+-]` |
| Fingerprint | exactly 16 lowercase hex characters |
| Counts | non-negative integers, at most 1e6 |
| Mark time | ISO 8601 in UTC, `YYYY-MM-DDTHH:MM:SS[.sss]Z`. The CLI ignores a record whose time isn't in this form, and the API refuses a mark whose time isn't. `Date.parse` alone accepts free text such as "x 1/2/2026", which would put arbitrary text in storage. |

The UI notes a cut. The total number of failures is the sum of `failed`, so
"Showing the first 50 failures of 212" needs nothing extra.

### Idempotency

Each sync recomputes the window from the transcripts and sends absolute values.
The server deletes and reinserts a session's rows, so a re-sync replaces and
never adds.

On the summary, `tools` follows the `usage` rule:

- **absent:** keep what is stored;
- **`null`:** clear it;
- **an object:** replace it.

`onlooker tool-usage off` clears through `DELETE /machine/session-tools`, like
`usage off`, because a null only reaches the sessions in the 7-day window. A
clear that fails is retried at the next sync (`toolUsagePending: "clear"`).

### Repeated failures

These are computed on read in the API, in one pass over a session's marks in
time order, grouped by `(tool, fingerprint)`:

- A **run** is 2 or more failures of one `(tool, fingerprint)` in a row, with
  no pass of the same `(tool, fingerprint)` between them.
- A **retry loop** is a run of 3 or more.
- A run is **Recovered** if the same `(tool, fingerprint)` later passes in
  that session. Otherwise it **did not recover**.
- A pass of the same `(tool, fingerprint)` ends the run. A different tool or
  fingerprint doesn't join it or end it.
- The time a recovered run cost is the time from its first failure to its pass,
  measured from the marks.
- **The CLI keys a pass mark the same way (R3).** A pass is marked only when
  the previous paired call of the same `(tool, fingerprint)` failed, with the
  tool as sent, after the `(other)` merge. Keyed on the fingerprint alone, a
  pass by another tool on the same input would take a mark, and the pass that
  ended a run would not.
- **A cut run is not known (R7).** When the marks are full (100, so later ones
  may be dropped), the view sets `capped: true`. A run still open at the end
  of a capped list may have ended in a pass that was dropped, so it gets
  `cut: true` and `recovered_at: null`. Session detail badges it "Not known:
  the list was cut" in a neutral color, and leaves it out of the lead's loop
  clause and of Worth a look. The capped note shows whenever `capped` is true:
  "Showing the first {failure_marks} failures of {failed}." when failures were
  dropped, otherwise "Showing the first {marks} marks; later ones were not
  kept."

### Session detail without tool data (R8)

A session with no tool rows shows one line: "No tool calls are on record for
this session. They're sent only by syncs run with `onlooker tool-usage on`."
It says what is missing for this session rather than telling the reader to turn
on a setting: the setting may already be on, and the session simply predates
it or came from another machine.

## Changes from the task brief

- **The request contract lives in three places, not `packages/api-contract`.**
  `api-contract` holds only the HTTP response contract. The ingest shape is the
  CLI's `SessionSummary` type, the API's validators and the DB layer's type.
  Shared constants are kept equal by `scripts/source-guards.test.sh`.
  `api-contract` is unchanged: its table has no 200 case for the
  single-session read, so there is nowhere to add the `tools` field, as was
  the case for ONL-343's `usage`.
- **Turning it off calls a DELETE**, as described in "Idempotency".
- **Consent has no first-run prompt.** No feature has one. The disclosure is
  printed by `onlooker tool-usage on`, as for `usage on`.
- **Mockup details left out, because the data doesn't support them:**
  - "after an edit": nothing records why a call passed;
  - "The same tool failed in 2 other sessions this month": a cross-session
    aggregate, which belonged to the Plugin page work;
  - `curator · save_note`: plugin attribution.
