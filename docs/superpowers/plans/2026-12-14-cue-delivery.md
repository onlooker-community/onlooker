# Cue: Showing a Lesson When Its Trigger Matches — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A new ecosystem plugin, `cue`, arms the session's triggered lessons at SessionStart and, after a tool call that matches one, adds that lesson to the agent's context once per session and logs a `cue.lesson.shown` event.

**Architecture:** SessionStart detaches a worker that runs `onlooker playbook --json --armed` (shipped in CLI 2.24.0) and writes `$ONLOOKER_DIR/cue/<session_id>/armed.json`. PostToolUse reads that file, splits a Bash command into segments or makes an edited path repo-relative, matches against the precompiled regexes in one `jq` program, and prints `additionalContext`. Command splitting and regex matching are pinned by one vector file owned by onlooker and vendored into ecosystem, so the JS compiler and the `jq` matcher can't drift.

**Tech Stack:** bash, jq (Oniguruma), bats; TypeScript + vitest (onlooker `packages/lesson-triggers`); JSON Schema + TypeScript (schema repo).

**Spec:** `docs/superpowers/specs/2026-12-13-lesson-triggers-design.md` (onlooker), section "2. Delivery", plus "The armed contract" and "Decided while building". Linear: ONL-353. Bead: `onlooker-an2v1r`.

**Three repositories, three PRs, in this order:**

| PR | Repo | Tasks | Must land before |
|---|---|---|---|
| A | `onlooker-community/schema` | 1 | C merges (released, not just merged) |
| B | `onlooker-community/onlooker` | 2 | C merges (C's drift test reads B's file from `main`) |
| C | `onlooker-community/ecosystem` | 3, 4, 5 | — |

Task 6 verifies the whole path in a real session.

## Global Constraints

- The event payload is exactly `{ lesson_id, trigger_id, trigger_revision, tool }`, with `additionalProperties: false`. No path, command, prompt or reply, ever.
- At most **2** lessons per tool call. Each lesson at most **once per session**.
- Paths and command segments are cut to **512** characters before matching.
- PostToolUse matcher: `Edit|Write|MultiEdit|NotebookEdit|Bash`.
- Both `repo_root` and the edited file's path go through `realpath` before the path is made relative. A file outside the repository never matches.
- An `armed_version` other than `1` arms nothing.
- The note reads as advice. It never sets `permissionDecision`, `decision`, or `continue`, and never says "blocked" or "denied".
- Every failure fails open: no note, exit 0, and a hook-health record.
- **A miss runs no Node and no network.** A show emits through `onlooker-event.mjs` (ecosystem CLAUDE.md, "Adding a new plugin" rule 2). That's at most one Node start per lesson per session. *(Decided while planning: the spec's "runs no Node" conflicts with the emitter rule, and the miss path is the one on every edit.)*
- **Two `jq` calls, not one:** one to read the hook payload, then `realpath` in bash, then one to match. *(Decided while planning: `realpath` has to happen between them.)*
- Runtime files live under `${ONLOOKER_DIR:-$HOME/.onlooker}/cue/`. Never hardcode `~/.onlooker`.
- No shell formatters in any step (`biome check --write`, `lint:fix`). Fix formatting with the editor tools so lineage records it.
- Commits go through `/git-workflow:commit`. Each repo's PR goes through `/git-workflow:pr`.

## Review Focus

1. **Two tool calls running in parallel both match the same lesson.** It must be shown once. The claim is `mkdir "$dir/shown/<lesson_id>"`, which is atomic, and only the call that creates it shows the lesson (Task 5 test: `a lesson already claimed is not shown again`).
2. **A symlinked checkout, or `/tmp` against `/private/tmp`.** A repository file must still match. A path with a newline in it must never match, because Oniguruma's `^`/`$` are line anchors and JS's aren't (Task 5 tests: `a file reached through a symlinked root matches`, `a path with a newline never matches`).
3. **`armed.json` corrupt, empty, missing, or from a newer CLI (`armed_version: 2`).** No note, exit 0. A newer version is refused at arm time, and a corrupt file at show time (Task 3 test `a newer armed_version arms nothing`, Task 5 test `a corrupt armed file shows nothing`).
4. **An unterminated quote.** `echo "oops; pnpm generate:migrations` must not match `pnpm generate:migrations`. Quoted text never causes a false match, even when the quote never closes (vector case `unterminated-double-quote`).
5. **Hostile ids.** A `session_id` like `../x`, or a lesson id in `armed.json` like `../../etc`, must not be used as a path. Session ids must match `^[A-Za-z0-9_-]{1,128}$`. Lesson and trigger ids must be ULIDs (`^[0-9A-HJKMNP-TV-Z]{26}$`) or the lesson is dropped (Task 3 test `a session id with a slash arms nothing`, Task 5 test `a lesson whose id is not a ULID is never shown`).

---

### Task 1: Register `cue.lesson.shown` (schema repo, PR A)

**Files** (follow commit `61fe3e2`, "register the outbound gate's three events", file for file):
- Modify: `schemas/event.v1.json` (event type enum)
- Modify: `schemas/payload/plugins-memory.json` (the payload, beside `librarian.lesson.*`)
- Modify: `src/event-types.ts` (`CUE_LESSON_SHOWN` constant + `ALL_EVENT_TYPES`)
- Modify: `src/event-roles.ts` (`"cue.lesson.shown": "output"`)
- Modify: `src/types.ts` (`CueLessonShownPayload`, `PayloadMap` entry)
- Test: `src/validate.test.ts`

**Interfaces:**
- Produces: event type `cue.lesson.shown`, payload
  `{ lesson_id: string /* ULID */, trigger_id: string /* ULID */, trigger_revision: integer >= 1, tool: "Edit" | "Write" | "MultiEdit" | "NotebookEdit" | "Bash" }`,
  all required, `additionalProperties: false`. ULID pattern: `^[0-9A-HJKMNP-TV-Z]{26}$`.

- [ ] **Step 1: Start from a fresh `main`.** The local checkout is on the merged branch `meagan/onl-336-document-schema-deploys`. Run `git switch main && git pull --ff-only`, then `git switch -c meagan/onl-353-cue-lesson-shown`.
- [ ] **Step 2: Write failing tests in `src/validate.test.ts`**, modeled on the customs block:
  - `accepts a cue.lesson.shown event`: the full valid payload validates.
  - `refuses a cue.lesson.shown payload carrying a path`: adding `file_path: "src/a.ts"` fails.
  - `refuses a cue.lesson.shown trigger_revision of 0`.
  - `refuses a cue.lesson.shown tool outside the five`: `tool: "Read"` fails.
  - `refuses a lesson_id that is not a ULID`: `"lesson-1"` fails.
- [ ] **Step 3: Run `npm test`.** Expected: the five new tests fail and the rest pass.
- [ ] **Step 4: Make the five file changes listed above.** The comment in `event-roles.ts` says what a showing means: the plugin did its job, so `output`.
- [ ] **Step 5: Run `npm test` and the repo's typecheck and lint.** Expected: all pass.
- [ ] **Step 6: Commit with `/git-workflow:commit`** (`feat(cue): register the lesson-showing event`, body `Refs ONL-353`). Open PR A with `/git-workflow:pr`.
- [ ] **Step 7: After merge, merge the release-please PR**, then verify by fetching, not by looking at the deploy (ONL-336): `curl -s https://schema.onlooker.dev/schemas/payload/plugins-memory.json | jq '.. | objects | select(has("cue.lesson.shown")) | length'` prints `1`. Also confirm that only the CI deploy ran: no "Workers Builds" check run on the release commit.

---

### Task 2: The trigger-match vector file (onlooker, PR B)

**Files:**
- Create: `packages/lesson-triggers/vectors/trigger-match.json`
- Create: `packages/lesson-triggers/src/vectors.test.ts`
- Modify: `docs/superpowers/specs/2026-12-13-lesson-triggers-design.md`. Add the "Decided while planning" items from Global Constraints, plus the newline-separator and unterminated-quote rules below, to "Decided while building".
- Add: this plan file.

**Interfaces:**
- Produces (Task 4 vendors it byte for byte; keep the shape):

```json
{
  "version": 1,
  "about": "One sentence: what this pins and who reads it.",
  "cases": [
    { "name": "…", "kind": "file", "pattern": "…", "regex": "…", "path": "…", "matches": true },
    { "name": "…", "kind": "command", "pattern": "…", "regex": "…", "command": "…", "segments": ["…"], "matches": false }
  ]
}
```

A `command` case matches when **any** of its `segments` matches `regex`. `segments` is what the splitter must produce from `command`.

**Splitting rules the vectors pin** (the CLI has no splitter. These are the rules ecosystem's splitter implements in Task 4):
1. Remove every `"…"` and `'…'` span. A double-quoted span honors backslash escapes, as in bash (`"(?:[^"\\]|\\.)*"`). A single-quoted span ends at the next `'`. *(Ruled during Task 2 review: ignoring escapes let `echo "a\" b; pnpm test"` match `pnpm test`.)*
2. An unmatched `"` or `'` removes everything from it to the end. *(Decided while planning: otherwise an unterminated quote hides nothing, and the text after it can match.)*
3. Split on `&&`, `||`, `;`, `|`, and newline. *(Decided while planning: newline separates commands in bash, and multi-line Bash calls are common.)*
4. Trim each segment, drop empty ones, then cut each to 512 characters.
5. After quote removal and before splitting, a `<<` (a heredoc) drops everything from the next newline to the end. *(Ruled at final review: a heredoc body is text, and newline splitting made each body line a segment.)*
6. After quote removal, a `#` at the start of a word (start of string or after whitespace) drops everything to the end of its line. *(Same ruling: a comment is text.)* ANSI-C `$'…'` quoting is not handled and stays a known limit.

The hook cuts the raw command to 16,384 characters before matching, and `cue_pick` builds no subjects unless a trigger of `$kind` exists. *(Ruled at final review: the splitter's global regexes are quadratic, and a 128 KB heredoc took 5.3 s. A cut can only cause misses, by rule 2.)*

- [ ] **Step 1: Write `trigger-match.json` with at least these cases.** Fill in every `regex` from `globToRegexSource`/`commandToRegexSource`, not by hand.

| name | kind | pattern | input | segments | matches |
|---|---|---|---|---|---|
| `glob-doublestar-deep` | file | `**/schema.ts` | `packages/db/src/schema.ts` | — | true |
| `glob-doublestar-root` | file | `**/schema.ts` | `schema.ts` | — | true |
| `glob-suffix-differs` | file | `**/schema.ts` | `src/schema.tsx` | — | false |
| `glob-star-stays-in-segment` | file | `src/*.ts` | `src/a/b.ts` | — | false |
| `glob-dot-is-literal` | file | `src.worker.ts` | `srcXworker.ts` | — | false |
| `command-after-and` | command | `pnpm generate:migrations` | `cd packages/db && pnpm generate:migrations` | `["cd packages/db","pnpm generate:migrations"]` | true |
| `command-in-double-quotes` | command | `pnpm generate:migrations` | `echo "pnpm generate:migrations"` | `["echo"]` | false |
| `command-in-quoted-message` | command | `pnpm generate:migrations` | `git commit -m "x; pnpm generate:migrations"` | `["git commit -m"]` | false |
| `command-in-single-quotes` | command | `pnpm generate:migrations` | `echo 'a && pnpm generate:migrations'` | `["echo"]` | false |
| `unterminated-double-quote` | command | `pnpm generate:migrations` | `echo "oops; pnpm generate:migrations` | `["echo"]` | false |
| `assignment-prefix` | command | `pnpm generate:migrations` | `FOO=1 pnpm generate:migrations` | `["FOO=1 pnpm generate:migrations"]` | true |
| `star-word-needs-a-word` | command | `git push *` | `git push` | `["git push"]` | false |
| `star-word-takes-a-word` | command | `git push *` | `git push origin main` | `["git push origin main"]` | true |
| `separators-or-semicolon-pipe` | command | `pnpm test` | `a \|\| b; c \| pnpm test` | `["a","b","c","pnpm test"]` | true |
| `newline-separates` | command | `pnpm generate:migrations` | `cd x` + `\n` + `pnpm generate:migrations` | `["cd x","pnpm generate:migrations"]` | true |
| `empty-segments-dropped` | command | `b` | `a ;; b` | `["a","b"]` | true |
| `mid-segment-no-match` | command | `pnpm generate:migrations` | `echo pnpm generate:migrations` | `["echo pnpm generate:migrations"]` | false |
| `escaped-double-quote` | command | `pnpm test` | `echo "a\" b; pnpm test"` | `["echo"]` | false |
| `unterminated-single-quote` | command | `pnpm generate:migrations` | `echo 'oops; pnpm generate:migrations` | `["echo"]` | false |

- [ ] **Step 2: Write `vectors.test.ts`.** Read the JSON with `readFileSync` relative to the test file. For every case:
  - `regex is what the compiler produces`: `expect(c.regex).toBe(c.kind === "file" ? globToRegexSource(c.pattern) : commandToRegexSource(c.pattern))`.
  - `JS agrees with the expected match`: for a file case, `new RegExp(c.regex).test(c.path) === c.matches`. For a command case, `c.segments.some(s => new RegExp(c.regex).test(s)) === c.matches`.
  - `every regex stays in the jq-compatible subset`: no `(?<`, no `(?<=`, no `(?<!`. This also covers the Task 7 note deferred from ONL-352.
  - `case names are unique`.
- [ ] **Step 3: Run `pnpm --filter @onlooker/lesson-triggers test vectors`.** Expected: PASS. A failure means a wrong hand-entered value in Step 1: fix the vector, not the compiler.
- [ ] **Step 4: Ablate the guard** (prove-a-guard-test-by-ablation): flip one `matches` and confirm the JS-agreement test fails, then restore it.
- [ ] **Step 5: Update the design spec** as listed under Files. Run `pnpm lint` and `pnpm typecheck`.
- [ ] **Step 6: Commit with `/git-workflow:commit` on branch `meagan/onl-353-trigger-match-vectors`** and open PR B with `/git-workflow:pr`.

---

### Task 3: Scaffold `cue` and arm at SessionStart (ecosystem, PR C)

**Files** (mirror commit `7cb89b55`, which added customs):
- Create: `plugins/cue/.claude-plugin/plugin.json` (version `0.1.0`), `CHANGELOG.md` (`# Changelog`), `README.md`, `config.json`, `hooks/hooks.json`
- Create: `plugins/cue/scripts/hooks/cue-session-start.sh`
- Create: `plugins/cue/scripts/lib/cue-arm.sh` (the detached worker), `cue-config.sh`, `cue-paths.sh`
- Vendor: run `scripts/sync-shared-libs.sh` so `config-loader.sh`, `hook-health.sh`, `substrate-resolve.sh` and `event-append.sh` land in `plugins/cue/scripts/lib/`
- Modify: `.claude-plugin/marketplace.json`, `release-please-config.json`, `.release-please-manifest.json` (`"plugins/cue": "0.1.0"`), `docs/plugin-catalog.md` (a **cue** entry, category `memory`), `CLAUDE.md` (plugin map row), `plugins/counsel/scripts/lib/counsel-reader.sh` (`"cue": "memory"`)
- Test: `test/bats/cue-session-start.bats`

**Interfaces:**
- `config.json`: `{ "plugin_name": "cue", "storage_path": "~/.onlooker", "cue": { "arm_timeout_seconds": 10, "retention_days": 7 } }`
- `cue-paths.sh` produces:
  - `cue_valid_session_id <id>`: returns 0 if the id matches `^[A-Za-z0-9_-]{1,128}$`.
  - `cue_session_dir <id>`: prints `${ONLOOKER_DIR:-$HOME/.onlooker}/cue/<id>`.
- The worker `cue-arm.sh <session_id> <cwd>` writes `<session_dir>/armed.json` atomically (a temp file in the same directory, then `mv`), shaped exactly like the CLI's output, except that `repo_root` has been replaced by its `realpath`. It removes `armed.json` when there's nothing to arm or on any failure.
- Test seam: `CUE_ARM_FOREGROUND=1` makes the hook run the worker in the foreground instead of detaching it.

- [ ] **Step 1: Write the failing bats tests.** Source `test/helpers/setup.bash`, then `setup_test_env`. Put a stub `onlooker` on `PATH` that prints `$STUB_ARMED` and exits `${STUB_STATUS:-0}`. Set `CUE_ARM_FOREGROUND=1`. Fixture: `armed_version: 1`, `repo_root` set to a temp git repo, and one lesson with a ULID id and one `file` trigger.
  - `arms the session: armed.json holds the CLI's lessons` (`jq '.lessons|length'` is `1`).
  - `prints nothing at SessionStart` (`[ -z "$output" ]`).
  - `repo_root is stored resolved` (with the repo created under a symlinked dir, the stored root equals `realpath` of it).
  - `no onlooker on PATH arms nothing and exits 0` (no `armed.json`, and `hook-health.jsonl` has a `failure` record for `cue-session-start`).
  - `a failing CLI arms nothing` (`STUB_STATUS=1`, and a stale `armed.json` is removed).
  - `a newer armed_version arms nothing` (`armed_version: 2`).
  - `an empty lesson list leaves no armed file`.
  - `a session id with a slash arms nothing` (`../x`, and nothing is created outside `$ONLOOKER_DIR/cue/`).
  - `old session directories are pruned` (a sibling directory with mtime 8 days ago is gone; one from today survives).
- [ ] **Step 2: Run `npx bats test/bats/cue-session-start.bats`.** Expected: all fail (no hook).
- [ ] **Step 3: Write the scaffold and the hook.** The hook follows the register/context/`hook_health_exit` rules (CLAUDE.md rules 8–10). It validates the session id, `mkdir -p`s the session dir, and prunes siblings older than `retention_days` with `find -mindepth 1 -maxdepth 1 -type d -mtime +N`. It checks `command -v onlooker` (on a miss: `hook_health_failure "onlooker CLI not found"`, then `hook_health_exit 0`). Then it detaches the worker the way `counsel-session-start.sh:96-105` does (`nohup setsid`, falling back to `nohup`, then `disown`).
- [ ] **Step 4: Write `cue-arm.sh`.** It registers hook-health as `cue-arm`. It runs the CLI from `<cwd>` under `timeout`/`gtimeout` when either exists, the way `librarian-lesson-auto.sh:87-90` does, with no limit otherwise. It validates `.armed_version == 1 and (.lessons|type) == "array" and (.repo_root|type) == "string"`, and records each failure with `hook_health_failure "<stage>"`.
- [ ] **Step 5: Run the bats file, then `npm run test:ci`.** Expected: all pass, including `hook-health.bats`, `shared-lib-vendoring.bats` and `config-lib-self-locating.bats`.
- [ ] **Step 6: Commit with `/git-workflow:commit`** on branch `feat/onl-353-cue`.

---

### Task 4: Split, relativize and match in jq, against the vendored vectors (ecosystem, PR C)

**Files:**
- Create: `plugins/cue/scripts/lib/cue-match.jq`
- Create: `plugins/cue/vectors/trigger-match.json` (byte copy of onlooker's file) and `plugins/cue/vectors/PROVENANCE.json` (`source_repo`, `source_path: "packages/lesson-triggers/vectors/trigger-match.json"`, `source_commit`, and a `note` naming the drift test)
- Test: `test/bats/cue-match.bats`, `test/node/cue-vectors-drift.test.mjs`

**Interfaces:**
- `cue-match.jq` defines:
  - `cue_segments`: string → array of strings (the four splitting rules in Task 2).
  - `cue_relative($root)`: string → string or `null`. The absolute, resolved path made relative to `$root`. `null` when it is outside `$root`, equals `$root`, or contains a newline. Cut to 512 characters.
  - `cue_pick($kind; $input; $shown)`: the main program over `armed.json`. `$kind` is `"file"` or `"command"`, `$input` is the resolved absolute path or the raw command, and `$shown` is an array of lesson ids. It emits at most 2 objects `{ lesson_id, claim, trigger_id, trigger_revision, path }`, in `armed.json` lesson order. `path` is the repo-relative path for a file match and `null` for a command match; Task 5's note reads it. For each lesson it takes the first active trigger of `$kind` that matches. It skips lessons in `$shown`, and drops any lesson or trigger whose id isn't a ULID.
- Oniguruma notes for the implementer: `$` matches before a newline, so `cue_relative` rejects newlines rather than trusting the anchors. For "to the end of the string", use `[\s\S]*\z`, not `.*$`. `splits/1` takes the separator as a regex: `"&&|\\|\\||;|\\||\n"`, longest alternatives first.

- [ ] **Step 1: Vendor the vector file and write `PROVENANCE.json`.**
- [ ] **Step 2: Write failing tests in `cue-match.bats`.** Each test loops over the vector cases with `jq -c '.cases[]'`:
  - `splits every command vector into its expected segments`: `jq -L plugins/cue/scripts/lib 'include "cue-match"; .command | cue_segments'` equals `.segments`.
  - `jq agrees with every vector's match`: file cases test `.path`; command cases test any of `.segments` with `test($regex)`.
  - `a segment longer than 512 characters is cut before matching`.
  - `cue_relative rejects a path outside the root, the root itself, and a path with a newline`.
  - `cue_pick returns at most two lessons` (3 matching lessons in the fixture).
  - `cue_pick skips a shown lesson and takes the next`.
  - `cue_pick drops a lesson whose id is not a ULID`.
  - `cue_pick ignores triggers of the other kind`.
- [ ] **Step 3: Write the drift test `cue-vectors-drift.test.mjs`.** It fetches `https://raw.githubusercontent.com/onlooker-community/onlooker/main/<source_path>` and compares the bytes with the vendored copy. It **skips** only when the host can't be reached and **fails** on an HTTP error, which is the rule ecosystem#664 set for `schema-published.test.mjs` (copy its reachability helper). When `CUE_VECTORS_DRIFT_SOURCE` is set to a local file path, the test compares against that file instead of fetching, so the pass path can be proven before PR B is on `main`. CI never sets it. A second test checks that every case has a unique `name`.
- [ ] **Step 4: Run both test files.** Expected: the bats tests fail (no `cue-match.jq` yet). The drift test passes only once PR B is on onlooker `main`.
- [ ] **Step 5: Write `cue-match.jq`.**
- [ ] **Step 6: Run both again.** Expected: PASS. Then ablate: change one vendored `segments` value, confirm the split test fails, and restore it.
- [ ] **Step 7: Commit with `/git-workflow:commit`.**

---

### Task 5: Show at PostToolUse and record the showing (ecosystem, PR C)

**Files:**
- Create: `plugins/cue/scripts/hooks/cue-post-tool-use.sh`, `plugins/cue/scripts/lib/cue-events.sh` (modeled on `customs-events.sh`, with `cue_emit_event <type> <payload-json>`)
- Modify: `plugins/cue/hooks/hooks.json` (a PostToolUse entry per tool: `Edit`, `Write`, `MultiEdit`, `NotebookEdit`, `Bash`, the way inspector lists them), `package.json` and `package-lock.json` (`@onlooker-community/schema` to the Task 1 release), `test/bus-coverage.json` (`cue.lesson.shown` under `expected`)
- Test: `test/bats/cue-post-tool-use.bats`

**Interfaces:**
- Consumes: `cue_valid_session_id`, `cue_session_dir` (Task 3), and `cue_pick` and `cue_relative` (Task 4).
- Hook flow:
  1. One `jq -j` pass, NUL-separated (as in `inspector-post-write.sh:42-51`), reads `session_id`, `tool_name`, `.tool_input.file_path // .tool_input.notebook_path`, and `.tool_input.command`.
  2. With no `armed.json` for the session, exit at once. This is the common path.
  3. File tools resolve the path with `realpath`. A failure means no note.
  4. Shown ids are the names under `<session_dir>/shown/`.
  5. The second `jq` runs `cue_pick`.
  6. For each pick, claim it with `mkdir "<session_dir>/shown/<lesson_id>"`. Skip the pick if that fails.
  7. Print one JSON object, then emit one event per claimed lesson.
- **Note copy** (exact). One block per lesson, with blocks joined by a blank line:
  - file: `A lesson from your pool applies to what you just did (lesson <lesson_id>; trigger: your edit to <relative path>):` + newline + `<claim>`
  - command: `A lesson from your pool applies to what you just did (lesson <lesson_id>; trigger: a command you just ran):` + newline + `<claim>`
- Output: `{"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":"<note>"}}`
- Event: `cue_emit_event "cue.lesson.shown" '{"lesson_id":…,"trigger_id":…,"trigger_revision":…,"tool":…}'`

- [ ] **Step 1: Write the failing bats tests.** Setup as in `customs-pre-tool-use.bats` (`ONLOOKER_VALIDATE=1`, `_ONLOOKER_EVENT_JS`, `ONLOOKER_EVENTS_LOG`), with a hand-written `armed.json` in the session dir:
  - `an edit matching a file trigger adds the lesson as context`: `.hookSpecificOutput.additionalContext` contains the claim and `your edit to packages/db/src/schema.ts`.
  - `the showing is one event with ids only`: `payload | keys` equals `["lesson_id","tool","trigger_id","trigger_revision"]`, and the log line doesn't contain the path.
  - `a second matching edit in the session shows nothing` (empty output, still one event).
  - `a lesson already claimed is not shown again` (pre-create `shown/<id>`).
  - `a matching command segment shows the command note`.
  - `a quoted command shows nothing` (`echo "pnpm generate:migrations"`).
  - `no armed file: exit 0, no output, no event`.
  - `a corrupt armed file shows nothing` (exit 0, and a `failure` record in hook-health).
  - `a file outside the repository shows nothing`.
  - `a file reached through a symlinked root matches`.
  - `a path with a newline never matches`.
  - `a lesson whose id is not a ULID is never shown`.
  - `the note never carries a gate decision`: the output has no `permissionDecision`, `decision` or `continue` keys.
  - `three matching lessons: two shown now, the third on the next match`.
- [ ] **Step 2: Run them.** Expected: all fail.
- [ ] **Step 3: Bump `@onlooker-community/schema`** to Task 1's release with `npm install @onlooker-community/schema@^<version>`. That updates both `package.json` and the lockfile. Do it only after the release is on npm. Until then, verify locally with `npm run build` in the schema worktree and `npm install --no-save <schema worktree>` here, which changes neither file; the bump lands as its own commit after the release.
- [ ] **Step 4: Write `cue-events.sh` and `cue-post-tool-use.sh`, and add the PostToolUse entries to `hooks.json`.**
- [ ] **Step 5: Run the bats file, then `npm run test:ci`.** Expected: all pass, including `test:bus` with the new `expected` entry.
- [ ] **Step 6: Ablate the once-per-session guard.** Remove the `mkdir` claim, confirm `a second matching edit in the session shows nothing` fails, and restore it.
- [ ] **Step 7: Write `plugins/cue/README.md`.** Cover what cue shows and when, what the event holds and leaves out, the at-most-2 and once-per-session limits, how to add a trigger (`onlooker trigger add`), and the known limits from the spec (shown after the tool runs, not before; not re-shown after a compaction).
- [ ] **Step 8: Commit with `/git-workflow:commit`, then open PR C with `/git-workflow:pr`** (`Refs ONL-353`). Merge it only after PR A is released and PR B is merged.

---

### Task 6: Verify in a real session

Not a code task. It closes the issue's "Done when".

- [ ] **Step 1:** In onlooker, pick a lesson you wrote from `onlooker playbook --json`. Run `onlooker trigger add <id> --file '**/schema.ts'`, then check that `onlooker playbook --json --armed` lists it.
- [ ] **Step 2:** Start `claude --plugin-dir <ecosystem>/plugins/cue` in onlooker. Wait about 2 seconds, then check that `$HOME/.onlooker/cue/<session_id>/armed.json` exists.
- [ ] **Step 3:** Ask the agent to add a comment to `apps/api/src/db/schema.ts`. The agent's next step should show the lesson note, and `tail -1 ~/.onlooker/logs/onlooker-events.jsonl` should be a `cue.lesson.shown` event with no path in it.
- [ ] **Step 4:** Make a second edit to the same file. Check that no note appears and no new event is logged.
- [ ] **Step 5:** Get latencies from `hook-health.jsonl` for `cue-post-tool-use`. Report p50 and max for the miss path (no armed file, and armed with no match) and for the show path, with no assertion yet. Record them in the bead with `bd update onlooker-an2v1r --append-notes`.
- [ ] **Step 6:** Retire the test trigger (`onlooker trigger retire <trigger-id>`) unless you want to keep it. Then close the bead and move ONL-353 to Done.
