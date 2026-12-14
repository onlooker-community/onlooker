# Showing lessons at the moment they apply

Pool lessons reach no agent today. `onlooker sync` mirrors them to
`~/.onlooker/mirror/`, and the only reader is `onlooker playbook`, which a person
runs. This design shows a lesson to the agent at the moment its trigger
matches. One example is editing a schema file, right before a migration gets
generated. Each showing is recorded as a plain event, and measuring
effectiveness later depends on that record.

It spans two repositories and three projects, built in this order:

1. **Triggers** (this repo): the record, the API, `onlooker trigger`, and sync
   to the machine.
2. **Delivery** (`ecosystem`): a new plugin that adds the lesson to the agent's
   context when a trigger matches, and logs each showing.
3. **Librarian proposes triggers** (`ecosystem`) when it mines a lesson.

The effectiveness work (lesson showings, the effectiveness page) comes after
these, from its own brief, and reads the showing event this design defines.

## Why

The motivating case: an agent ran a migration that added a column to a table
that already held rows. The pool already held the lesson for it: "When adding a
column to a table that already holds history, don't use a non-null default to
fill existing rows unless that value is actually true of them." Nothing
showed it. The lesson came from this repository's own spawned-session work.

So the goal is timing, not volume. A lesson is worth most just after the agent
starts the work it is about, while a correction is still cheap.

## Goals

- A lesson reaches the agent when one of its triggers matches what the agent
  just did, at most once per session.
- Every showing is a local event with ids and the time, and nothing else.
- Triggers can be added to any lesson already in the pool, without changing the
  lesson.
- A lesson can have several triggers, and each one can be revised or retired on
  its own.

## Non-goals

- **Showing lessons at session start**, or showing a lesson that has no
  trigger. A lesson stays silent until it has one.
- **Blocking a tool to show a lesson.** Room is left for a "before" trigger
  later (see Delivery), but none is built.
- **Sharing triggers.** Triggers are personal: yours fire only on your
  machines. The record is shaped so sharing can be added later, under its own
  design, because a shared trigger decides what lands in other people's agents.
- **Matching on prompt text or on similarity.** Triggers match file paths and
  commands exactly, by pattern.
- **Editing triggers in the web app.** The CLI is the only writer for now.

## Anti-goals

These would make the work a failure even if it ran:

- **A note that crowds the agent.** It must be short, capped, and shown once
  per session per lesson.
- **A showing record that leaks work.** No file path, command text, prompt or
  reply is recorded or sent. The event holds the lesson id, the trigger id and
  revision, the tool name, the session id and the time.
- **A delivery hook that slows every edit,** or one that can fail a tool call.
  It must fail open and stay fast.
- **Advice that looks like a gate.** Ecosystem PreToolUse hooks (warden,
  customs, compass) block for safety. A lesson must never share that
  mechanism or how it looks.

## Decisions

### Timing comes from triggers, written by people and librarian *(decided)*

A trigger is a pattern over what the agent does: a file it edits or a command
it runs.

Approaches considered:
- **Librarian writes triggers when it mines a lesson** *(chosen)*. They are
  checked before use, and a person can add or fix them. A showing caused by a
  matched pattern is something the effectiveness work can trust.
- **The delivery hook infers relevance** by comparing tool input with the
  lesson's claim using embeddings. Rejected: it is fuzzy, needs a threshold
  that hasn't been measured, and runs an embedding on every tool call.
- **Only a person writes triggers.** Accurate but slow. It survives as the way
  existing lessons get triggers.

### Delivery adds a note after the tool runs *(decided)*

The Claude Code hooks reference (code.claude.com/docs/en/hooks) says context a
PreToolUse hook adds arrives "alongside the tool result". Nothing it returns
reaches the model before the call. That leaves two real mechanisms:

- **After** *(chosen)*: a PostToolUse hook adds the lesson, which the agent
  reads on its next step. Nothing is blocked. In the motivating case, the note
  lands after the `schema.ts` edit, before `pnpm generate:migrations` writes
  any SQL.
- **Before:** deny the first matching call, with the lesson as the reason.
  Rejected for now. It wastes a call, the docs don't guarantee the agent
  retries, and it borrows the safety gates' mechanism.
- **Per-trigger choice** (after or before): left room for, not built. A trigger
  carries `timing: "after"`, the field's only value for now, so adding
  `"before"` later is a new value rather than a new shape.

Known limit: "after" is too late for a lesson where one command does the harm,
such as a deploy. Those lessons should get no trigger until "before" exists.

### Triggers are separate records, not part of the lesson *(decided)*

A lesson's content can't change once it's in the pool. The ingest route treats
a rewrite as a `conflict`, and only status moves afterward.

Approaches considered:
- **A separate trigger record for every lesson** *(chosen)*. The lesson stays
  fixed with one id and one history, and triggers are revised on their own.
  Each showing names the trigger and the revision that fired.
- **Supersede the lesson** with a copy that has triggers. Rejected: every
  pattern fix would mint a new id and split the lesson's history, and a public
  copy would go back through the jury.
- **A local file only.** Rejected: other machines would see no triggers, and
  showings would cover one machine.

As a result, triggers do **not** go in `applies_to`. The contract's existing
`file_patterns` stays what it is: playbook's relevance annotation.

### A lesson may have many triggers *(decided)*

The migration lesson already needs four: edits to `**/schema.ts`,
`**/schema.prisma` and `**/migrations/*.sql`, plus the command
`pnpm generate:migrations`. Each trigger has its own id, author, revision and
status, so a noisy one can be retired without touching the others. The first
match in a session shows the lesson and records which trigger fired. Later
matches in that session are skipped.

### Triggers are personal, on your own lessons *(decided)*

A trigger belongs to an account and fires only on that account's machines. The
record carries its owner, so sharing can be added later without reshaping it.

For v1, a trigger may only point at a lesson the account wrote, and the API
refuses any other. The reason is that the mirror holds only the account's own
lessons: `readLessonDelta` filters `lesson_feed` on `user_id`. Delivery can
only show a lesson whose claim and status are on the machine. Because you
can't lose access to a lesson you wrote, nothing has to handle access ending.

Separately, sync should pull every lesson the account can read, not only its
own (decided). That widens the mirror. `lesson_feed` is dense per user, so org
and public lessons need a different way to reach the machine, and to leave it
when access ends. It also changes what `playbook` lists. It is its own design,
and once it ships, the own-lessons limit on triggers can be lifted.

### Delivery gates on "not excluded", not on "applies" *(my call)*

`onlooker playbook` judges each lesson: applies, cannot-tell or excluded. In
this repository on 2026-12-13, it said 4 apply, 13 cannot-tell and 1 excluded.
The 13 are almost all lessons whose stack names something that isn't an npm
package (`database, api, schema-migration`, `Sentry`, `CSS`, `bash, grep`), and
the migration lesson is among them. Gating on "applies" would keep most
lessons silent forever.

So delivery shows a lesson that is **not excluded**. A matching personal
trigger is the relevance evidence. "Excluded" still holds a lesson back,
because it means something is known: the lesson is retracted, refuted or
superseded, or an installed version is outside its range.

## 1. Triggers (this repo)

### The record

| Field | Meaning |
|---|---|
| `id` | ULID. Stays the same across revisions. |
| `lesson_id` | The lesson it fires. For v1 it must be one the owner wrote. |
| `kind` | `file` or `command`. |
| `pattern` | See Matching. 1 to 200 characters. |
| `timing` | `"after"`, the field's only value for now. |
| `revision` | Starts at 1 and goes up on every change to `pattern`. |
| `status` | `active` or `retired`. Retired triggers are kept, so old showings still resolve. |
| `author` | `person` or `librarian`. |
| `created_at`, `updated_at` | Server time. |

The owner is the account. A server-side check allows at most 20 active
triggers per lesson. The trigger's schema, limits and pattern compilers live
in one private package both the CLI and the API import,
`packages/lesson-triggers`, built like `packages/plugin-health`. They don't go
in `packages/lesson-contract`: that package is published to npm, and personal
triggers are internal to this app.

### Matching

- **`file`**: matched with the CLI's existing glob grammar (`matchesPattern` in
  `apps/cli/src/worktree.ts`: `*` within a segment, `**` across segments, `?`
  for one character, and everything else literal). The input is the edited
  file's path relative to the repository root. A file outside the repository
  never matches.
- **`command`**: the pattern is one or more words. The command is split into
  segments on `&&`, `||`, `;` and `|`. A segment matches when its leading words,
  after any `NAME=value` assignments, equal the pattern's words. A word in the
  pattern may contain `*` for "any characters within this word". So `pnpm
  generate:migrations` matches `cd packages/db && pnpm generate:migrations`,
  and does not match `echo "pnpm generate:migrations"`.
  Quoted strings (`"…"` and `'…'`) are removed before splitting *(my call)*,
  so `git commit -m "x; pnpm generate:migrations"` doesn't match either.
  A heredoc body and a comment are dropped too: everything after a `<<` up to
  the end of the command, and a `#` that starts a word through the end of its
  line. So the body of `cat <<'EOF'` never matches, and neither does `echo hi
  # ; pnpm test`. The rule ignores `$(…)` and doesn't handle ANSI-C `$'…'`
  quoting. A trigger can miss inside those, and after a heredoc in the same
  call, but quoted text never causes a false match.
- **Which repository** *(my call)*: the one the session started in, whose
  root is recorded when the plugin arms. Playbook's verdicts are computed for
  that directory too. A file in another repository edited during the same
  session never matches, so the hook never has to run `git` per call.

The person writes a pattern as the command is actually run. `pnpm
generate:migrations` never mentions `drizzle-kit`, so a `drizzle-kit generate`
trigger would not see it.

The glob grammar has one implementation, in the CLI. The delivery plugin
consumes regular expressions the CLI compiles from the patterns (see 2), so
it never re-implements globbing. Splitting a command into segments has to
happen in the hook, because the command is only known there (see 2).

### API

All routes are owner-scoped, following the existing `/machine/...` routes, and
use a machine token:

- `GET /machine/lesson-triggers`: every trigger the owner has, active and
  retired, with revisions.
- `POST /machine/lesson-triggers`: create. Returns the record.
- `PATCH /machine/lesson-triggers/:id`: change `pattern` (bumps `revision`) or
  `status`.

Validation is repeated server-side: the pattern grammar, the lengths, the
active limit, and that the lesson exists and the owner wrote it. Errors
never echo the pattern back in logs or Sentry, as with other user-written
values. Add a Drizzle migration. There are no `packages/api-contract` cases:
that package describes the browser API the web mock also serves, and it holds
no `/machine/...` routes. The route tests are the contract.

### CLI

- `onlooker trigger add <lesson-id> --file <pattern>` or
  `--command <pattern>`.
- `onlooker trigger list [lesson-id]`: shows the claim's first line beside each
  trigger, so a person can see what they're attaching to.
- `onlooker trigger edit <trigger-id> <pattern>`.
- `onlooker trigger retire <trigger-id>`.
- `add` and `edit` validate locally first, then show a dry run against the
  current repository: which tracked files the pattern matches now. A pattern
  that matches 300 files gets noticed before it ships.

`onlooker sync` pulls the full trigger set and writes
`~/.onlooker/triggers/triggers.json` atomically, replacing it whole. A failed
pull leaves the previous file in place and says so.

**Keeping the file current** *(my call)*. `add`, `edit` and `retire` also
rewrite the local file from the server's reply, so a trigger fires in the next
session on the machine where it was written, with no sync needed. Other
machines pick it up on their next `onlooker sync`. Nothing syncs on a schedule
for v1. The cue plugin stays offline, and a trigger written elsewhere lagging
until the next sync is accepted. `onlooker trigger list` prints when the file
was last pulled, so staleness can be seen.

## 2. Delivery (`ecosystem`, new plugin)

The plugin is called `cue` (my call; easy to rename before it ships). It is
laid out like the other plugins: `hooks/hooks.json`, `scripts/hooks/`,
`scripts/lib/`, `config.json`, and bats tests. It reuses the shared libraries
(`event-append.sh`, `hook-health.sh`, `config-loader.sh`).

### SessionStart: arm

1. Run `onlooker playbook --json --armed` (a new flag). It outputs every lesson
   that is not excluded and has at least one active trigger, with its id, a
   short claim, and each trigger's id, revision, kind, and compiled regex
   (command triggers compile to a per-segment regex).
2. Write that to `~/.onlooker/cue/<session_id>/armed.json`.
3. Emit no context. Arming is silent.

If the CLI is missing, or anything fails, there is no armed file, and the
session shows nothing. A hook-health record notes the failure. The hook never
blocks the session.

### The armed contract

What `--armed` promises the plugin, and what the plugin must do with it:

- `claim` is the claim's first line, cut to 200 characters with "…" appended
  when it is longer. The note can quote it as is.
- A trigger of a kind or timing the installed CLI doesn't know is left out,
  never armed as something it isn't. An older CLI arms the triggers it
  understands and skips the rest.
- A command regex is tested against one segment with leading and trailing
  whitespace removed. The hook trims each segment before matching.
- The hook cuts a path or a segment to 512 characters before matching. The
  wildcard limit bounds a pattern, not its input: a valid 3-wildcard pattern
  against a 2,000-character path took 2.9 s in `jq`.
- The hook resolves both `repo_root` and the edited file's path with
  `realpath` before making the path relative, so a symlinked checkout or
  `/tmp` against `/private/tmp` doesn't put a repository file outside it.

Splitting is small and has no grammar, and it is pinned by one shared vector
file of commands and expected segments. It lands with this project, since the
plugin is the splitter's second consumer: the CLI's tests and the plugin's bats
tests both read it, so the two can't drift.

### PostToolUse: match and show

- Matcher: `Edit|Write|MultiEdit|NotebookEdit|Bash`.
- Read the tool input: the file path, made relative to the repository root, or
  the command, split into segments. Test it against the armed regexes with
  `jq`, skipping lessons already in `~/.onlooker/cue/<session_id>/shown`.
- Show at most 2 lessons per tool call, as `additionalContext`. A matching
  lesson beyond the 2 waits for the next match.
- For each lesson shown, append its id to `shown` and append one event:

```
cue.lesson.shown  { lesson_id, trigger_id, trigger_revision, tool }
```

The envelope carries the session id and time as usual. No path or command
goes into the payload.

The note reads as advice, not a gate. It names the lesson and why it appeared,
and stays well under the hook output cap:

```
A lesson from your pool applies to what you just did (lesson 01KD…; trigger: file **/schema.ts):
When adding a column to a table that already holds history, don't use a
non-null default to fill existing rows unless that value is actually true of them. …
```

Budget: the hook does no network calls and runs no Node. It reads two small
files and runs one `jq` call. It must fail open: any error means no note, exit
0, and a hook-health record.

Known limit: a lesson shown before a compaction may drop out of the agent's
context. It is not shown again in that session. That is accepted for now, and
the showing record makes the case measurable later.

## 3. Librarian proposes triggers (`ecosystem`)

When librarian mines a lesson candidate, it also proposes triggers taken from
the session the lesson came from: the files that session edited and the
commands it ran around the evidence. Proposals appear in `/librarian lessons`
review beside the lesson. Accepting one calls `onlooker trigger add` with
`author: librarian`. Librarian never writes a trigger without that acceptance,
matching its propose-don't-write rule.

This gets its own plan once 1 and 2 are running. Open questions for that plan:

- A commit-mined lesson has no session (`session_ids` may be empty). Does it
  propose from the commit's changed paths?
- How broad can a proposed pattern be before it isn't offered?

## The effectiveness work

Its brief (lesson showings and the effectiveness page) carries over with one
change: the showing it collects is the `cue.lesson.shown` event, read through
a separate callback as the brief describes. Adding `trigger_id` and
`trigger_revision` to that work lets it say which trigger brings a lesson up.

## Left to the builder

- Whether the trigger schema lives in `packages/lesson-contract` or in a
  sibling package.
- Table and index design, retention (triggers are config, not history, so
  there's no expiry), and the migration name.
- The exact wording of CLI output, and the note's wording within the shape
  above.
- How `--armed` is shaped internally, as long as the plugin gets compiled
  regexes and never re-implements the glob grammar.

## Decided while building

- **A pattern has at most 3 wildcards.** A wildcard is a run of `*`, so `**`
  and `**/` count once. A file pattern refuses a run of 3 or more stars. The
  regexes run in a Worker and in a hook on every tool call, and each wildcard
  can backtrack: measured against a 200-character miss, 3 wildcards took 5 ms
  (glob) and 14 ms (command), 4 took 267 ms and 653 ms. A pattern that needs
  4 can't be written. The hook should still cut a path or command segment to
  512 characters before matching, because backtracking grows with the input
  too.
- **A run of stars in a command word compiles to one `\S*`.** `\S*\S*`
  backtracks polynomially and means the same thing.
- **A `*` command word requires a word.** `git push *` does not match a bare
  `git push`. A person who wants both writes `git push`.
- **Trigger ids come from a small ULID helper** in
  `apps/api/src/utils/ulid.ts`: 48 bits of milliseconds and 80 random bits,
  Crockford base32. The API had no ULID generator; the ids the API mints for
  everything else use `crypto.randomUUID`.
- **`PATCH` refuses a patch with neither `pattern` nor `status`.** Without the
  refusal it would reach the store as a write that changes only `updated_at`.
  An unchanged pattern doesn't bump `revision`.
- **The migration is `0028`.** Estimated spend (ONL-343) took `0027` while
  this was being built.
- **`edit` without a local record checks the pattern against both kinds.** The
  local file says which kind a trigger is. When it lacks the trigger, a
  pattern neither kind accepts is refused locally with both kinds' reasons,
  and the API checks the rest against its own copy. A pattern given as
  several words is the exception: it may be a file glob the shell expanded,
  so `edit` first asks the API's list for the kind.
- **A file pattern is one argument; a command pattern is every argument
  after `--command`.** An unquoted glob the shell expanded arrives as several
  paths, and keeping the first would save a different trigger than the one
  typed, so `add --file` and `edit` of a file trigger refuse it and say to
  quote the pattern. `edit` shows the same dry run `add` does.
- **The CLI reads triggers leniently, the API writes them strictly.**
  `ZTrigger` stays strict for what the API stores and sends. The CLI reads
  with `ZTriggerRecord`, which drops keys it doesn't know, and skips an entry
  whose `kind` or `timing` it doesn't know, in a pull, in the local file and
  in a write-through reply. So a "before" timing or an owner field, once the
  API sends them, leaves an older CLI arming what it understands instead of
  refusing the whole list. A write-through reply it can't read drops that
  id's local copy, so a stale pattern or a retired trigger isn't left armed,
  and the next sync settles it.
- **`POST` answers 404 `lesson_not_found` for a `lesson_id` that isn't a
  ULID**, before the store, the same as a missing lesson.
- **The dry run matches root-relative paths**, from `git ls-files
  --full-name` at the repository root. A file pattern is relative to the
  repository, so running `add` from a subdirectory lists the same files.
- **A trigger file that can't be read is a warning after a server write.**
  `add`, `edit` and `retire` succeed once the API has the change. A corrupt
  local file is left alone and named in a warning, and the next sync replaces
  it.
- **`repo_root` in `playbook --armed` is the worktree's own path** in a linked
  worktree, not the main checkout's. The session's files live there. This
  differs from `project-key.ts`, which names the shared repository.
- **A miss runs no Node and no network.** A show emits through ecosystem's
  `onlooker-event.mjs`, which is ecosystem's emitter rule, at most once per
  lesson per session. The spec's "runs no Node" now applies to the miss path.
- **The hook makes two `jq` calls, not one.** The first reads the hook
  payload, then `realpath` runs in bash, then the second does the match.
- **Arming runs detached at SessionStart**, like counsel and cartographer, so
  SessionStart doesn't wait on the Node CLI.
- **`shown` is a directory of per-lesson markers.** Claiming one with `mkdir`
  is atomic, so parallel tool calls can't show a lesson twice. The spec said
  "append its id to `shown`".
- **The note names the edited file, or "a command you just ran"**, rather than
  the trigger's pattern, because `--armed` carries no pattern.
- **Splitting also treats a newline as a separator, and an unmatched quote
  removes everything from it to the end.** Newline separates commands in bash
  and multi-line Bash calls are common. Without the second rule an
  unterminated quote hides nothing, and the text after it can match. A
  double-quoted span honors backslash escapes, as bash does: it ends at the
  first `"` not preceded by a backslash, so `echo "a\" b; pnpm test"` hides
  `pnpm test`. A single-quoted span takes no escapes and ends at the next `'`.
- **A heredoc body and a comment are not commands.** After quote removal and
  before splitting, a `<<` drops everything from the next newline to the end of
  the string, and a `#` at the start of a word (the start of the string, or
  after whitespace) drops everything up to, not including, the end of its
  line. Without them, `cat > notes.md <<'EOF'` followed by a line that reads
  `pnpm generate:migrations creates the files` matched, and so did `echo hi #
  ; pnpm test`. The cost is a documented miss: a command after a heredoc in
  the same Bash call is never seen. ANSI-C `$'…'` quoting is not handled.
- **The hook matches the first 16 KB of a command.** jq's global regex is
  quadratic, so splitting a 128 KB heredoc took 5 seconds on every Bash call
  of an armed session. The hook cuts the command to 16,384 characters in bash
  before the second `jq`, and the match builds no segments at all unless some
  lesson has a command trigger.
- **The trigger-match vector file pins splitting and matching.**
  `packages/lesson-triggers/vectors/trigger-match.json` holds the cases.
  Onlooker's tests run it in JS, and the plugin's bats tests run the same file
  in `jq`.
