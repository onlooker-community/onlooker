# Lesson Triggers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a person attach file and command triggers to their own pool
lessons, store them on their account, sync them to every machine, and give
the delivery plugin (project 2) a compiled view of the lessons that are armed
in this repository.

**Architecture:** A private workspace package, `@onlooker/lesson-triggers`,
holds the schema, the limits and the two pattern compilers, so the CLI and
the API can't disagree. The API stores triggers in a new `lesson_triggers`
table behind owner-scoped `/machine/lesson-triggers` routes. The CLI adds
`onlooker trigger`, writes `~/.onlooker/triggers/triggers.json` on every write
and on every sync, and adds `playbook --json --armed`.

**Tech Stack:** TypeScript, zod, Cloudflare Workers + D1 + Drizzle, vitest
(workers pool for the API), esbuild-bundled CLI, biome.

**Spec:** `docs/superpowers/specs/2026-12-13-lesson-triggers-design.md`
(section "1. Triggers", plus the Decisions it relies on).

## Global Constraints

- A trigger may only point at a lesson the owner wrote (`lessons.user_id`). Any
  other lesson answers 404 `lesson_not_found`, the same as a missing one.
- `kind` is `file` or `command`. `timing` is `"after"`, its only value.
  `status` is `active` or `retired`. `author` is `person` or `librarian`.
- `pattern` is 1 to 200 characters after trimming. At most 20 **active**
  triggers per lesson.
- `revision` starts at 1 and goes up only when `pattern` changes. A status
  change does not bump it.
- File patterns use the existing glob grammar (`*`, `**`, `**/`, `?`, and
  everything else literal), matched against a path relative to the
  repository root.
- Command pattern: words separated by whitespace. A word may contain `*`. A
  segment matches when its leading words, after any `NAME=value`
  assignments, equal the pattern's words.
- No pattern, file path or command appears in an error message, a log line or
  Sentry.
- No `packages/api-contract` cases: machine routes aren't part of that
  contract.
- Repo rules: edit tracked files with Edit/Write, never a shell formatter
  (run `pnpm lint`, not `lint:fix`). Generators (`drizzle-kit generate`,
  `generate:expected-schema`) are the exception. Run one test file with
  `pnpm --filter <pkg> test <name>`, with no `--`. Don't commit unless the user
  asks. The "Checkpoint" steps below are places to pause, not commands to run.

## Review Focus

1. **A file pattern full of regex metacharacters**, such as
   `app/(auth)/[id]/page.tsx` or `a+b.ts`, must match only that literal path.
   Pinned in Task 1.
2. **A pattern written as an absolute or `./` path** (`/Users/…/schema.ts`,
   `./packages/db/src/schema.ts`) would never match a repository-relative
   path, and the person wouldn't know why. It is refused at validation with
   `invalid_pattern`. Pinned in Task 1 and Task 4.
3. **Two requests racing for the 20th active slot** must not leave 21. The
   insert is one conditional statement. Pinned in Task 3.
4. **A trigger on a lesson that is retracted or superseded** is allowed to
   exist (the lesson might be re-activated, and the person decides). It just
   never arms. Pinned in Task 3 (create succeeds) and Task 7 (not armed).
5. **A missing or corrupt `triggers.json` when `--armed` runs.** Missing means
   no triggers: output with an empty `lessons`, exit 0. Corrupt throws a
   `CliError` naming the path, and the delivery hook fails open on the
   non-zero exit. Pinned in Task 7.

---

### Task 1: `@onlooker/lesson-triggers` package

**Files:**
- Create: `packages/lesson-triggers/package.json`, `tsconfig.json`,
  `biome.json`, `vitest.config.ts` (copy `packages/plugin-health`'s, with the
  name `@onlooker/lesson-triggers`, a description, and `zod` as the only
  dependency, at the version `packages/types` uses).
- Create: `packages/lesson-triggers/src/index.ts`, `src/schema.ts`,
  `src/compile.ts`
- Test: `packages/lesson-triggers/src/schema.test.ts`, `src/compile.test.ts`
- Modify: `apps/cli/package.json` and `apps/api/package.json` (add the
  `workspace:*` dependency), `apps/cli/src/worktree.ts:45-70`

**Interfaces:**
- Produces, from `@onlooker/lesson-triggers`:
  - `MAX_PATTERN_LENGTH = 200`, `MAX_ACTIVE_PER_LESSON = 20`
  - `ZTriggerKind = z.enum(["file","command"])`,
    `ZTriggerStatus = z.enum(["active","retired"])`,
    `ZTriggerAuthor = z.enum(["person","librarian"])`,
    `ZTiming = z.literal("after")`
  - `ZTrigger`: strict object `{ id, lesson_id, kind, pattern, timing,
    revision, status, author, created_at, updated_at }` (ids are
    ULID-shaped strings, `revision` is a positive integer, and times are
    ISO datetimes). Type `TTrigger`.
  - `validatePattern(kind: TTriggerKind, raw: string): { ok: true; pattern:
    string } | { ok: false; reason: string }`. Trims the pattern. The `reason`
    never contains the pattern.
  - `globToRegexSource(pattern: string): string`, anchored `^…$`
  - `commandToRegexSource(pattern: string): string`, anchored at the start of
    a segment

- [ ] **Step 1: Write the failing tests**

`compile.test.ts`:
- `glob: "**/schema.ts" matches "schema.ts" and "packages/db/src/schema.ts", not "schema.tsx"`
- `glob: "*" stays inside one segment`: `"src/*.ts"` matches
  `src/a.ts`, not `src/a/b.ts`
- `glob: metacharacters are literal`: `"app/(auth)/[id]/page.tsx"` matches
  exactly that path and not `app/auth/i/page.tsx`. `"a+b.ts"` doesn't
  match `aab.ts`.
- `command: "pnpm generate:migrations" matches "pnpm generate:migrations"
  and "pnpm generate:migrations --name x"`
- `command: leading assignments are skipped`:
  `"FOO=1 BAR=x pnpm generate:migrations"` matches
- `command: a word must match whole`: `"pnpm gen"` doesn't match
  `"pnpm generate:migrations"`. `"pnpm gen*"` does.
- `command: extra whitespace in the segment is fine`:
  `"pnpm   generate:migrations"` matches
- `command: does not match mid-segment`: `"echo pnpm generate:migrations"`
  doesn't match

Each test compiles the source with `new RegExp(src)` and calls `.test()`.
The command tests run against one already-split, trimmed segment.

`schema.test.ts`:
- `validatePattern trims and accepts a 200-character pattern, refuses 201`
- `validatePattern refuses empty and whitespace-only`
- `validatePattern("file", …) refuses a leading "/" or "./"`
- `validatePattern("command", …) refuses quotes, ; & | < > $ and backticks, and more than 8 words`
- `no reason string contains the pattern it refused`: loop over every
  refusal above, and assert `!reason.includes(raw.trim())`
- `ZTrigger refuses an unknown key, a revision of 0, and status "deleted"`

- [ ] **Step 2: Run them and see them fail**

Run: `pnpm --filter @onlooker/lesson-triggers test`
Expected: FAIL, modules not found

- [ ] **Step 3: Implement**

`globToRegexSource` is the body of today's `matchesPattern` in
`apps/cli/src/worktree.ts:55-69`, moved, returning the `^…$` source. Then
change `matchesPattern` to `new RegExp(globToRegexSource(pattern)).test(file)`,
keeping its doc comment.

`commandToRegexSource`: split the trimmed pattern on whitespace. Escape each
word like the glob does, with `*` becoming `\S*`. Join the words with `\s+`.
Return `^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*` + words + `(?:\s|$)`.

Use JavaScript regex syntax that jq's Oniguruma also accepts (no lookbehind,
no named groups). Project 2 runs these sources in `jq test()`.

- [ ] **Step 4: Run the tests and the CLI's existing matcher tests**

Run: `pnpm --filter @onlooker/lesson-triggers test`, then
`pnpm --filter @onlooker/cli test worktree playbook`
Expected: all PASS. The CLI's suites prove the move changed no behavior.

- [ ] **Step 5: Lint and typecheck the package, then checkpoint**

Run: `pnpm --filter @onlooker/lesson-triggers lint` and `typecheck`. Expected: clean.

---

### Task 2: `lesson_triggers` table and migration

**Files:**
- Modify: `packages/db/src/schema.ts` (add the table after `lesson_feed`)
- Generated: `packages/db/migrations/00NN_*.sql`,
  `migrations/meta/00NN_snapshot.json`, `_journal.json` (via drizzle-kit),
  and `packages/db/src/expected-schema.ts` (via `generate:expected-schema`)
- Test: `packages/db/src/__tests__/schema.test.ts`

If main has gained migration 0027 by then (#376 adds
`0027_reflective_metal_master`), rebase first and let drizzle-kit number
this one 0028. Never edit an existing migration.

**Interfaces:**
- Produces: `lesson_triggers` (Drizzle table export), with columns `id` (text
  pk), `user_id` (text, not null, references `users.id`, cascade), `lesson_id`
  (text, not null, references `lessons.id`, cascade), `kind`, `pattern`,
  `timing`, `status`, `author` (text, not null), `revision` (integer, not
  null), `created_at`, `updated_at` (text, not null). Indexes:
  `lesson_triggers_user_idx (user_id)` and
  `lesson_triggers_lesson_status_idx (lesson_id, status)`.

- [ ] **Step 1: Write the failing tests**

In `schema.test.ts`:
- change `"declares only the sixteen tables in use"` to seventeen
  (`toHaveLength(17)`), and add a line to the comment above it for this
  table
- add a `describe("lesson_triggers")` that asserts both foreign keys
  cascade, and that every column is `notNull`

- [ ] **Step 2: Run it and see it fail**

Run: `pnpm --filter @onlooker/db test schema`. Expected: FAIL (16, and a missing table).

- [ ] **Step 3: Add the table, then generate**

Run `pnpm --filter @onlooker/db generate:migrations`, then
`pnpm --filter @onlooker/db generate:expected-schema`. Read the generated SQL:
it must be a `CREATE TABLE` and two `CREATE INDEX` statements, and nothing
that touches another table.

- [ ] **Step 4: Run the db and API schema checks**

Run: `pnpm --filter @onlooker/db test`, then `pnpm --filter @onlooker/api test schema-drift`.
Expected: PASS

- [ ] **Step 5: Checkpoint**

---

### Task 3: Trigger store in the API

**Files:**
- Create: `apps/api/src/db/lesson-triggers.ts`
- Test: `apps/api/src/db/lesson-triggers.test.ts`

**Interfaces:**
- Consumes: `lesson_triggers` (Task 2). `TTrigger`, `MAX_ACTIVE_PER_LESSON`
  (Task 1).
- Produces:
  - `listTriggers(db: D1Database, userId: string): Promise<TTrigger[]>`,
    ordered by `lesson_id, created_at`
  - `createTrigger(db, userId, input: { lesson_id; kind; pattern; author },
    now: Date): Promise<{ kind: "created"; trigger: TTrigger } | { kind:
    "lesson_not_found" } | { kind: "limit" }>`
  - `updateTrigger(db, userId, id, patch: { pattern?: string; status?:
    TTriggerStatus }, now: Date): Promise<{ kind: "updated"; trigger } |
    { kind: "not_found" } | { kind: "limit" }>`

The create is **one** statement: `INSERT … SELECT … WHERE EXISTS (lesson
owned by user) AND (SELECT COUNT(*) active for lesson) < 20`. Then tell
`lesson_not_found` from `limit` with a follow-up read only when no row was
inserted. Re-activating a retired trigger uses the same conditional
`UPDATE … WHERE (count) < 20`. IDs are ULIDs (use the generator the API
already has; find it with `grep -rn -i ulid apps/api/src`).

- [ ] **Step 1: Write the failing tests**

Using `mintMachine` and `push` from `apps/api/src/test-support/lessons.ts` to
own a lesson:
- `creates a trigger on your own lesson at revision 1, active, timing after`
- `refuses another account's lesson as lesson_not_found` (the second account
  pushes a lesson, and the first targets it)
- `refuses a lesson id that does not exist as lesson_not_found`
- `allows a trigger on your retracted lesson` (push with `status:
  "retracted"`)
- `the 21st active trigger on one lesson is refused as limit; a retired one doesn't count`
- `racing creates cannot exceed 20`: with 19 active,
  `Promise.all` three creates. Exactly one succeeds, and the count is 20.
- `a pattern change bumps revision; a status change does not`
- `re-activating a retired trigger at the limit is refused as limit`
- `update of another account's trigger is not_found`
- `deleting the user removes their triggers` (cascade)

- [ ] **Step 2: Run them and see them fail**

Run: `pnpm --filter @onlooker/api test lesson-triggers`. Expected: FAIL

- [ ] **Step 3: Implement the three functions**

- [ ] **Step 4: Run and pass**

Run: `pnpm --filter @onlooker/api test lesson-triggers`. Expected: PASS

- [ ] **Step 5: Checkpoint**

---

### Task 4: `/machine/lesson-triggers` routes

**Files:**
- Create: `apps/api/src/routes/machine-lesson-triggers.ts`
- Modify: `apps/api/src/routes/index.ts` (export),
  `apps/api/src/router.ts` (three entries beside `/machine/project-labels`,
  `auth: "machine"`, `cors: "app"`)
- Test: `apps/api/src/routes/machine-lesson-triggers.test.ts`

**Interfaces:**
- Consumes: Task 3's functions. `validatePattern`, `ZTriggerKind`,
  `ZTriggerAuthor`, `ZTriggerStatus` (Task 1). `requireMachineToken`.
- Produces (the HTTP shapes the CLI uses in Task 5):
  - `GET /machine/lesson-triggers` → `200 { triggers: TTrigger[] }`
  - `POST /machine/lesson-triggers` with body
    `{ lesson_id, kind, pattern, author }` → `201 { trigger }`
  - `PATCH /machine/lesson-triggers/:id` with body `{ pattern?, status? }`
    (at least one) → `200 { trigger }`
  - Errors are `ApiError`s: 400 `invalid_trigger` (bad JSON, unknown kind,
    author or status, empty patch), 400 `invalid_pattern` (the
    `validatePattern` reason as message), 404 `lesson_not_found`, 404
    `trigger_not_found`, 409 `trigger_limit`, 413 `trigger_too_large` (body
    over 4 KB, measured in bytes before parsing, like
    `machine-project-labels.ts`)

- [ ] **Step 1: Write the failing tests**

- `POST then GET returns the trigger, owner-scoped` (a second account's GET
  is empty)
- `POST refuses: unknown kind, unknown author, missing lesson_id,
  "./schema.ts", 201 characters, a command with ";"`: each with its code
- `POST on another account's lesson answers 404 lesson_not_found`
- `the 21st active POST answers 409 trigger_limit`
- `PATCH pattern bumps revision; PATCH status retires; PATCH {} is invalid_trigger`
- `PATCH another account's trigger answers 404 trigger_not_found`
- `a body over 4 KB answers 413 before parsing`
- `no refusal echoes the pattern`: spy on `console.log`, `console.warn` and
  `console.error`, send a pattern containing a marker string through each
  refusal, and assert the marker appears in no response body and no
  console call
- `every route needs a machine token`: a browser access token answers 401

- [ ] **Step 2: Run them and see them fail**

Run: `pnpm --filter @onlooker/api test machine-lesson-triggers`. Expected: FAIL

- [ ] **Step 3: Implement the handlers and register the routes**

- [ ] **Step 4: Run, then run the router test**

Run: `pnpm --filter @onlooker/api test machine-lesson-triggers router`. Expected: PASS

- [ ] **Step 5: Checkpoint**

---

### Task 5: CLI client and the local trigger file

**Files:**
- Modify: `apps/cli/src/api.ts` (interface `ApiClient` and `createClient`)
- Create: `apps/cli/src/triggers.ts`
- Test: `apps/cli/src/__tests__/triggers.test.ts`

**Interfaces:**
- Consumes: the HTTP shapes in Task 4. `atomicWrite` from `./pool`.
  `onlookerDir` from `./config`. `ZTrigger` (Task 1).
- Produces:
  - `ApiClient.listTriggers(): Promise<{ triggers: TTrigger[] }>`,
    `createTrigger(input): Promise<{ trigger: TTrigger }>`,
    `updateTrigger(id, patch): Promise<{ trigger: TTrigger }>`
  - `triggersPath(env?): string` → `<onlookerDir>/triggers/triggers.json`
  - `interface TriggerFile { pulled_at: string; triggers: TTrigger[] }`
  - `readTriggers(env?): TriggerFile | null`. Missing file returns `null`.
    Unparseable JSON, or any entry `ZTrigger` refuses, throws `CliError`
    naming the path and nothing from inside the file.
  - `writeTriggers(file: TriggerFile, env?): void`. Creates the directory,
    then writes atomically.
  - `mergeTrigger(trigger: TTrigger, env?): void`. Write-through: it replaces
    the entry with the same id, or appends, and keeps `pulled_at`. With no
    file, it writes one whose `pulled_at` is `""`.
  - `pullTriggers(client, env?, now?): Promise<{ kind: "pulled"; count:
    number } | { kind: "failed"; message: string }>`. On failure it leaves
    the file untouched.

- [ ] **Step 1: Write the failing tests**

Use a temp onlooker directory, as the other CLI suites do, and a fake client
(the network guard forbids real fetches):
- `pullTriggers writes every trigger and the pull time`
- `a failed pull leaves the previous file byte-identical and reports failed`
- `mergeTrigger replaces by id and appends new ids`
- `readTriggers returns null for a missing file`
- `readTriggers throws a CliError naming the path for bad JSON and for an entry ZTrigger refuses, without echoing the entry`

- [ ] **Step 2: Run them and see them fail**

Run: `pnpm --filter @onlooker/cli test triggers`. Expected: FAIL

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run and pass**

Run: `pnpm --filter @onlooker/cli test triggers`. Expected: PASS

- [ ] **Step 5: Checkpoint**

---

### Task 6: `onlooker trigger` and sync

**Files:**
- Create: `apps/cli/src/commands/trigger.ts`
- Modify: `apps/cli/src/cli.ts` (import, a `COMMANDS` row `["trigger",
  "add, list, edit or retire when a lesson is shown"]`, dispatch passing
  `argv.slice(3)`), `apps/cli/src/commands/sync.ts` (inside `withNote`, after
  `pull`)
- Test: `apps/cli/src/__tests__/trigger-command.test.ts`,
  `apps/cli/src/__tests__/sync.test.ts`

**Interfaces:**
- Consumes: Task 5. `validatePattern`, `globToRegexSource` (Task 1).
  `readConfig`/`createClient` as `commands/session-titles.ts` uses them. The
  mirror files via `mirrorDir` (to show a claim).
- Produces: `trigger(args: string[], deps: { env?; fetchImpl?; cwd?; theme?
  }): Promise<string>`

Behavior:
- `add <lesson-id> --file <p> | --command <p>`. Exactly one of the two flags.
  Validate locally with `validatePattern` first, so a bad pattern never
  reaches the network. Then POST with `author: "person"`, then
  `mergeTrigger`. For `--file`, show a dry run: run `git ls-files` in `cwd`
  and say "matches N tracked files here", listing up to 5. If N is 0, add a
  line saying it matches nothing here yet. For `--command`, print the
  pattern's words, so the person can see what must lead the command.
- `list [lesson-id]` reads the local file. For each trigger it shows id, kind,
  pattern, revision and status, and the first line of the lesson's claim
  from the mirror (or "lesson not mirrored on this machine"). It ends with
  "Pulled <relative time>", or "Never pulled; run onlooker sync".
- `edit <trigger-id> <pattern>` validates, PATCHes `{pattern}`, then merges.
- `retire <trigger-id>` PATCHes `{status:"retired"}`, then merges.
- An API error from a refusal maps to one sentence each (`lesson_not_found`
  → "No lesson of yours has that id. Triggers can only point at lessons you
  wrote."). An unlinked machine gets the same `CliError` sync gives.
- sync: call `pullTriggers` after `pull`. A failure adds one notice line,
  "Triggers not pulled: <message>". Success adds nothing.

- [ ] **Step 1: Write the failing tests**

`trigger-command.test.ts` (fake fetch, temp dirs, a temp git repo for the
dry run):
- `add --file posts, writes through, and reports the dry-run count`
- `add with both or neither flag is a CliError, and nothing is sent`
- `add with "./x" is refused locally and nothing is sent`
- `add on someone else's lesson prints the lesson_not_found sentence`
- `edit and retire PATCH and update the local file`
- `list shows the claim's first line and the pull time; an unmirrored lesson says so`
- `an unlinked machine gets the link message`

`sync.test.ts`, extending its routed fake:
- `sync pulls triggers into triggers.json`
- `a failed trigger pull is one notice line and the rest of sync still reports`

- [ ] **Step 2: Run them and see them fail**

Run: `pnpm --filter @onlooker/cli test trigger-command sync`. Expected: FAIL

- [ ] **Step 3: Implement the command and wire it into cli.ts and sync**

- [ ] **Step 4: Run the CLI suite and pass. A test that counts help rows is updated, not worked around.**

Run: `pnpm --filter @onlooker/cli test`. Expected: PASS

- [ ] **Step 5: Checkpoint**

---

### Task 7: `playbook --json --armed`

**Files:**
- Modify: `apps/cli/src/commands/playbook.ts`, `apps/cli/src/cli.ts`
  (pass `armed: argv.includes("--armed")`, which only works with `--json`; on
  its own, `--armed` is a `CliError`)
- Test: `apps/cli/src/__tests__/playbook-armed.test.ts`

**Interfaces:**
- Consumes: `judge` (unchanged), `readTriggers` (Task 5),
  `globToRegexSource` and `commandToRegexSource` (Task 1).
- Produces (what project 2's hook reads; keep it exactly this shape):

```json
{
  "armed_version": 1,
  "repo_root": "/abs/path/from/git rev-parse --show-toplevel",
  "lessons": [
    {
      "id": "01…",
      "claim": "full claim text",
      "triggers": [
        { "id": "01…", "revision": 2, "kind": "file", "regex": "^(?:.*/)?schema\\.ts$" }
      ]
    }
  ]
}
```

A lesson is armed when its verdict is **not** `excluded` (spec: "Delivery
gates on not excluded") and it has at least one `active` trigger. Only active
triggers are listed. `repo_root` is `null` outside a git repository, and
`lessons` is then empty.

- [ ] **Step 1: Write the failing tests**

- `arms an active lesson whose stack cannot be told here` (a mirrored lesson
  with `stack: ["database"]` and an active file trigger appears)
- `does not arm an excluded lesson`: a retracted lesson with an active
  trigger is absent
- `does not arm a lesson with only retired triggers`
- `lists only active triggers, with compiled regexes that match the pattern's paths`
- `no triggers.json → lessons is empty, exit 0`
- `corrupt triggers.json → CliError naming the path`
- `--armed without --json is a CliError`

- [ ] **Step 2: Run them and see them fail**

Run: `pnpm --filter @onlooker/cli test playbook-armed`. Expected: FAIL

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run the playbook suites and pass**

Run: `pnpm --filter @onlooker/cli test playbook`. Expected: PASS, including
the existing `playbook` tests unchanged.

- [ ] **Step 5: Checkpoint**

---

### Task 8: Version and the full gate

**Files:**
- Modify: `apps/cli/package.json`. Bump to the next minor above main's
  version at the time (2.23.0 is taken by #376; if that has merged, this is
  2.24.0).
- Modify: the spec's "Decided while building" section (add one if it isn't
  there), with any decision made during Tasks 1 to 7 that the spec doesn't
  record.

- [ ] **Step 1: Run every gate**

Run: `pnpm lint`, `pnpm typecheck`, `pnpm test`
Expected: every task successful. The existing biome warnings stay untouched.

- [ ] **Step 2: Smoke-test against the local API**

Run `pnpm --filter @onlooker/api dev` with migrations applied locally. With
a linked dev machine:
- `onlooker trigger add <one of your lesson ids> --file '**/schema.ts'`
- `onlooker trigger list`
- `onlooker sync`
- `onlooker playbook --json --armed`

Expected: the trigger shows in `list`, survives the sync, and the lesson
appears in `--armed` with a regex.

- [ ] **Step 3: Checkpoint, and report to the user. Do not commit.**
