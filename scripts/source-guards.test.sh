#!/usr/bin/env bash
# Assertions about source TEXT that the app's own suite cannot make.
#
# apps/api's vitest runs in the Cloudflare Workers pool, where node:fs throws.
# A guard that needs to know which FILES contain something therefore cannot
# live there. (A guard that only needs one function's body can - see
# Function.prototype.toString() in apps/api/src/utils/crypto.test.ts.)
set -uo pipefail

readonly ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

tests=0
failures=0

pass() {
	tests=$((tests + 1))
	echo "  ok    $1"
}

fail() {
	tests=$((tests + 1))
	failures=$((failures + 1))
	echo "  FAIL  $1 -> $2"
}

# The contract spec designates the visibility filter as the security boundary:
# "A bug there leaks private lessons, so it belongs in exactly one place rather
# than spread across every query site."
#
# That is only true while it stays in one place, and the natural way to break it
# is not to write a bug - it is to add a second query somewhere else that
# forgets the filter. No behavioral test notices that until it leaks, because
# the new query works fine for whoever wrote it.
# Which files may contain a lesson query: exactly one. Everything under
# apps/api/src is scanned, not a hand-listed set of directories - the realistic
# regression is someone adding a second query to a SIBLING of lessons.ts in
# db/, which a directory allowlist that omits db/ cannot see.
#
# The matcher squashes newlines before grepping. grep is line-oriented, so
# "FROM" on one line and the table name on the next slips past a naive pattern -
# and that is not a contrived evasion: every query in db/lessons.ts is already
# a multi-line template literal, so it is the file's own house style. Verified
# by probe: the line-broken form does NOT match a plain
# `grep -Eqi "FROM[[:space:]]+lesson_feed"`.
#
# TWO forms, because raw SQL is not how the next lesson query gets written.
# db/queries.ts and db/machine-tokens.ts - the two files sitting beside
# db/lessons.ts - are both drizzle builder style, so `.from(lessons)` is the
# MOST likely shape for a second query, and matching only `FROM lessons` walks
# straight past the thing this guard exists to catch. `.update`, `.insert` and
# `.delete` are here for the same reason: drizzle names the table as the
# builder's argument, not after a FROM. `.innerJoin`/`.leftJoin`/`.rightJoin`/
# `.fullJoin` join the same alternation for the same reason again -
# `.innerJoin(users, ...)` is already house style (db/queries.ts), so
# `.innerJoin(lessons, ...)` is exactly as plausible a second query as
# `.from(lessons)` is, and was walking past the builder pattern below just
# as `FROM` alone once walked past `.from`.
#
# The raw-SQL side gets the same expansion, and in the opposite direction:
# `FROM` already catches `SELECT ... FROM lessons` and, incidentally,
# `DELETE FROM lessons` (DELETE's own FROM keyword satisfies it). What it
# never caught is `INSERT INTO` and bare `UPDATE` - and those are not a
# hypothetical shape, they are db/lessons.ts's OWN idiom (its INSERT INTO
# lessons/lesson_feed and UPDATE lessons statements). A guard that catches
# drizzle writes but not the protected file's own raw-SQL writes is backwards:
# copying that file's idiom into a sibling is the most likely way this
# boundary breaks, and it was the one shape walking straight past.
#
# All forms end on a delimiter so a name that merely starts with a table name
# is not flagged. `FROM lessons_archive`, `.from(lessonsArchive)`,
# `UPDATE lesson_feedback`, and `.innerJoin(lessonsArchive, ...)` are legal
# code that has nothing to do with this boundary, and a guard that over-flags
# gets disabled by the first person it inconveniences. The appended space
# guarantees the raw-SQL form has a delimiter at end of file.
has_lesson_query() {
	{ tr '\n' ' ' < "$1"; printf ' '; } |
		grep -Eqi "FROM[[:space:]]+(lessons|lesson_feed)[^_a-zA-Z0-9]|(INSERT[[:space:]]+INTO|UPDATE)[[:space:]]+(lessons|lesson_feed)[^_a-zA-Z0-9]|\.(from|update|insert|delete|innerJoin|leftJoin|rightJoin|fullJoin)\([[:space:]]*(lessons|lesson_feed)[[:space:]]*[,)]"
}

# The matcher is itself tested, because a matcher that quietly stops matching
# looks exactly like a boundary that is being respected. The previous version
# recognized only `FROM lessons`, so every drizzle-style query walked past it -
# and nothing here would have said so.
probe_dir="$(mktemp -d)"
trap 'rm -rf "${probe_dir}"' EXIT

probe() {
	local expected="$1" name="$2" content="$3" actual
	printf '%s' "${content}" > "${probe_dir}/probe.ts"

	if has_lesson_query "${probe_dir}/probe.ts"; then
		actual="catches"
	else
		actual="ignores"
	fi

	if [[ "${actual}" == "${expected}" ]]; then
		pass "${expected}: ${name}"
	else
		fail "${expected}: ${name}" "the matcher ${actual} it"
	fi
}

echo
echo "source-guards: what the matcher sees"

probe catches "single-line FROM lessons" \
	'const rows = await db.prepare("SELECT * FROM lessons WHERE id = ?").all();'
probe catches "FROM on its own line, table on the next" \
	'const rows = await db.prepare(`SELECT f.seq
		 FROM lesson_feed
		 WHERE f.user_id = ?`).all();'
probe catches "drizzle .from(lesson_feed)" \
	'client(db).select().from(lesson_feed).where(eq(lesson_feed.user_id, id));'
probe catches "drizzle .from(lessons)" \
	'client(db).select().from(lessons).limit(1);'
probe catches "drizzle .update(lessons)" \
	'client(db).update(lessons).set({ status: "retracted" });'
probe catches "drizzle .insert(lesson_feed)" \
	'client(db).insert(lesson_feed).values(row);'
probe catches "drizzle .delete(lessons)" \
	'client(db).delete(lessons).where(eq(lessons.id, id));'
probe catches "drizzle builder broken across lines" \
	'client(db)
		.select()
		.from(
			lessons,
		)
		.limit(1);'
probe catches "drizzle .innerJoin(lessons)" \
	'client(db).select().from(users).innerJoin(lessons, eq(lessons.user_id, users.id));'
probe catches "drizzle .leftJoin(lesson_feed)" \
	'client(db).select().from(users).leftJoin(lesson_feed, eq(lesson_feed.user_id, users.id));'
probe catches "drizzle .rightJoin(lessons)" \
	'client(db).select().from(users).rightJoin(lessons, eq(lessons.user_id, users.id));'
probe catches "drizzle .fullJoin(lesson_feed)" \
	'client(db).select().from(users).fullJoin(lesson_feed, eq(lesson_feed.user_id, users.id));'
probe catches "raw SQL INSERT INTO lessons" \
	'db.prepare("INSERT INTO lessons (id, user_id) VALUES (?, ?)").bind(id, userId);'
probe catches "raw SQL INSERT INTO lesson_feed" \
	'db.prepare("INSERT INTO lesson_feed (seq, user_id) VALUES (?, ?)").bind(seq, userId);'
probe catches "raw SQL UPDATE lessons" \
	'db.prepare("UPDATE lessons SET status = ? WHERE id = ?").bind(status, id);'
probe catches "raw SQL DELETE FROM lessons" \
	'db.prepare("DELETE FROM lessons WHERE id = ?").bind(id);'

# Over-flagging is not the safe direction. A guard that fires on code with
# nothing to do with this boundary gets disabled by the first person it
# inconveniences, and then it guards nothing.
probe ignores "a differently named table in raw SQL" \
	'const rows = await db.prepare("SELECT * FROM lessons_archive").all();'
probe ignores "a differently named table in drizzle" \
	'client(db).select().from(lessonsArchive).limit(1);'
probe ignores "importing from the module that owns the queries" \
	'import { getLessonById } from "../db/lessons.js";'
probe ignores "prose that mentions the tables" \
	'// Every query touching lessons or lesson_feed belongs in db/lessons.ts.'
probe ignores "innerJoin on an unrelated table (real house style)" \
	'client(db).select().from(verification_tokens).innerJoin(users, eq(users.id, verification_tokens.user_id));'
probe ignores "innerJoin on a differently named table" \
	'client(db).select().from(users).innerJoin(lessonsArchive, eq(lessonsArchive.id, users.id));'
probe ignores "raw SQL UPDATE on an unrelated table" \
	'db.prepare("UPDATE machine_tokens SET revoked_at = ? WHERE id = ?").bind(now, id);'
probe ignores "raw SQL UPDATE on another unrelated table" \
	'db.prepare("UPDATE sessions SET expires_at = ? WHERE id = ?").bind(exp, id);'
probe ignores "raw SQL UPDATE on a differently named table" \
	'db.prepare("UPDATE lesson_feedback SET rating = ? WHERE id = ?").bind(rating, id);'
probe ignores "raw SQL INSERT INTO a differently named table" \
	'db.prepare("INSERT INTO lessons_archive (id) VALUES (?)").bind(id);'

echo
echo "source-guards: the lesson visibility boundary"

# Two files may query the lesson tables, and the split is the point rather than
# a concession to one. db/pool.ts owns every read that returns lesson content to
# a caller, and is the only place a visibility predicate is constructed - which
# is what makes "a read cannot be written without one" true rather than
# aspirational. db/lessons.ts owns the rest: the single writer, the id probe that
# push needs and that is deliberately unauthorized, and the feed reads, which are
# authorized by lesson_feed's own (user_id, seq) key rather than by visibility.
#
# A third file querying these tables is still a defect, and the same one this
# guard was written for: a read or write that nothing has decided the visibility
# question for.
offenders=""
while IFS= read -r file; do
	case "${file}" in
		*/db/lessons.ts) continue ;;
		*/db/pool.ts) continue ;;
		*.test.ts) continue ;;
	esac

	if has_lesson_query "${file}"; then
		offenders="${offenders} ${file#"${ROOT}/"}"
	fi
done < <(find "${ROOT}/apps/api/src" -name '*.ts' -type f)

if [[ -n "${offenders}" ]]; then
	fail "no lesson query outside db/lessons.ts and db/pool.ts" "found in:${offenders}"
else
	pass "no lesson query outside db/lessons.ts and db/pool.ts"
fi

# The second check, and it is not padding. Without it the guard passes trivially
# once every lesson query is deleted - a check that holds when the thing it
# guards is gone. Both owners are asserted separately, so emptying one is not
# covered by the other still having queries.
for owner in db/lessons.ts db/pool.ts; do
	if has_lesson_query "${ROOT}/apps/api/src/${owner}"; then
		pass "${owner} is where its lesson queries live"
	else
		fail "${owner} is where its lesson queries live" "no lesson query found there"
	fi
done

echo
echo "source-guards: every binding the API reads is documented"

# ENVIRONMENT_VARIABLES.md drifted badly enough to be worth a guard rather than
# a habit (onlooker-6av). It documented DATABASE_PASSWORD, ENCRYPTION_KEY,
# OAUTH_CLIENT_SECRET, DB_HOST, DB_NAME and a TOKEN_CACHE binding - six entries
# nothing read, complete with commands for generating and setting them - while
# omitting the three the mail path depends on. RESEND_API_KEY was the expensive
# one: unset, the API logs mail instead of sending it, so its absence presents
# as password resets never arriving rather than as any error.
#
# The direction checked here is the one that hurts. A variable added to
# WorkerEnv and left undocumented is invisible: nothing fails, and the next
# person deploying an environment has no way to learn it exists. The reverse -
# a documented entry with no reader - needs a human to notice that a name is
# fiction, which is exactly the judgment a script does not have.
readonly ENV_DOC="${ROOT}/ENVIRONMENT_VARIABLES.md"
readonly WORKER_ENV="${ROOT}/apps/api/src/types/index.ts"

# Field names between `export interface WorkerEnv {` and its closing brace.
worker_env_fields() {
	sed -n '/export interface WorkerEnv/,/^}/p' "${WORKER_ENV}" |
		grep -oE '^	[A-Z_]+' | tr -d '\t'
}

undocumented=""
field_count=0
while IFS= read -r field; do
	[[ -z "${field}" ]] && continue
	field_count=$((field_count + 1))
	grep -qF "\`${field}\`" "${ENV_DOC}" || undocumented="${undocumented} ${field}"
done < <(worker_env_fields)

if [[ -n "${undocumented}" ]]; then
	fail "every WorkerEnv field appears in ENVIRONMENT_VARIABLES.md" \
		"undocumented:${undocumented}"
else
	pass "every WorkerEnv field appears in ENVIRONMENT_VARIABLES.md"
fi

# Same trap as the lesson-query guard below it: with zero fields parsed, the
# loop above never runs and the check passes while asserting nothing. That is
# not hypothetical - the extraction is a sed range over a type declaration, and
# renaming the interface or reformatting its fields breaks it silently.
if (( field_count >= 8 )); then
	pass "WorkerEnv fields are actually being parsed (${field_count} found)"
else
	fail "WorkerEnv fields are actually being parsed" \
		"parsed ${field_count}, expected at least 8 - the extraction is broken"
fi

echo
echo "source-guards: only an app's monitoring.ts reaches the monitoring provider"

# @onlooker/monitoring exists so that changing provider is one adapter package
# plus one file per app (onlooker-0tnr). That claim holds only while nothing
# else in an app imports the provider: a single stray `import * as Sentry`
# in a component makes the swap an edit everywhere again, and nothing would
# say so. Checked here rather than in each app's vitest because apps/api's
# tests run inside workerd, which has no filesystem to scan.
#
# monitoring.provider.ts is the same door, split off so a browser app can load
# the provider's SDK as its own chunk instead of in the main bundle.
# monitoring.worker.ts is the same split for apps/website, whose browser and
# worker halves use different SDKs: one file importing both would ship the
# Workers SDK to every visitor.
#
# apps/website's sentry.*.config.ts are scanned too. @sentry/astro finds them
# by name at the app root, outside src/, so a src-only scan would let either
# one call the SDK directly and pass.
readonly PROVIDER_IMPORT="from ['\"](@sentry/|@onlooker/monitoring-sentry)"

for app in api web website; do
	app_src="${ROOT}/apps/${app}/src"
	strays="$(grep -rlE "${PROVIDER_IMPORT}" "${app_src}" \
		"${ROOT}/apps/${app}"/sentry.*.config.ts 2>/dev/null |
		grep -vE "/src/monitoring(\.provider|\.worker)?\.ts$" || true)"

	if [[ -n "${strays}" ]]; then
		fail "apps/${app} reaches the provider only through src/monitoring(.provider|.worker).ts" \
			"also imported by: ${strays//${ROOT}\//}"
	else
		pass "apps/${app} reaches the provider only through src/monitoring(.provider|.worker).ts"
	fi

	# The pattern above finds nothing if it is wrong, which reads as a pass.
	# Where the door exists, it must be what the pattern matches.
	if [[ -f "${app_src}/monitoring.ts" ]]; then
		if grep -qE "${PROVIDER_IMPORT}" "${app_src}"/monitoring*.ts; then
			pass "apps/${app}'s monitoring door is what the provider pattern matches"
		else
			fail "apps/${app}'s monitoring door is what the provider pattern matches" \
				"no provider import found there - the pattern is broken"
		fi
	fi
done

echo
echo "source-guards: one loading state, not six"

# Matches a JSX text node beginning with "Loading" - either `<p>Loading …` on
# one line, or a line whose first non-space token is `Loading <word>`, which is
# the wrapped form LessonDetail used.
#
# Heuristic by construction: it cannot see a label built at runtime, and it is
# not trying to. It catches the shape that actually recurred six times, so the
# seventh page cannot quietly add a seventh spelling.
offenders="$(grep -rnE '(>[[:space:]]*Loading|^[[:space:]]+Loading [a-z])' \
	"${ROOT}/apps/web/src" --include='*.tsx' 2>/dev/null |
	grep -v 'components/ui.tsx' || true)"

if [[ -n "${offenders}" ]]; then
	fail "no page renders its own loading paragraph" "found in:${offenders}"
else
	pass "no page renders its own loading paragraph"
fi

# The second check, following the pattern the lesson-query guard above
# establishes: without it this passes trivially the day the primitive is
# deleted and every call site with it.
if grep -q 'export function Loading' "${ROOT}/apps/web/src/components/ui.tsx"; then
	pass "ui.tsx is where the loading state lives"
else
	fail "ui.tsx is where the loading state lives" "no Loading export found there"
fi

echo
echo "source-guards: every route App declares has a title"

# Extracts the leading segment of every path= in App.tsx, skips the catch-all
# and the root redirect - neither renders a page of its own - and asserts each
# is named in sections.ts or titles.ts.
#
# This is what makes the not-found FALLBACK safe. Without it, adding a route
# and forgetting to name it would title a real page "Page not found", which
# claims something false rather than merely unhelpful.
missing=""
while read -r route; do
	case "${route}" in
		'*' | '/' | '' | :*) continue ;;
	esac
	segment="${route%%/*}"
	if ! grep -q "\"/${segment}\"" "${ROOT}/apps/web/src/components/sections.ts" &&
		! grep -q "\"/${segment}\"" "${ROOT}/apps/web/src/titles.ts"; then
		missing="${missing} /${segment}"
	fi
done < <(grep -oE 'path="[^"]*"' "${ROOT}/apps/web/src/App.tsx" |
	sed -E 's/path="\/?([^"]*)"/\1/')

if [[ -n "${missing}" ]]; then
	fail "no route in App.tsx is missing a title" "unnamed:${missing}"
else
	pass "no route in App.tsx is missing a title"
fi

echo
echo "source-guards: the operator ids stay out of a public repository"

# OPERATOR_USER_IDS names a real account that may retract anybody's lesson.
# This repository is public, so writing the value into wrangler.toml would
# publish which account to compromise for moderation authority - and the first
# attempt at onlooker-wi9ftq.1.11 did exactly that before it was caught. The
# deploy injects it from a repository secret instead.
#
# Only development may declare the var in the file, and only empty: a local
# database is whatever you last seeded, so there is no stable id to commit.
readonly WRANGLER="${ROOT}/apps/api/wrangler.toml"
readonly DEPLOY_WORKFLOW="${ROOT}/.github/workflows/deploy.yml"

# Any assignment with something between the quotes, in any environment block.
populated_operator_ids="$(grep -nE '^OPERATOR_USER_IDS[[:space:]]*=[[:space:]]*"[^"]+"' "${WRANGLER}" || true)"
if [[ -n "${populated_operator_ids}" ]]; then
	fail "no operator id is committed to wrangler.toml" \
		"found ${populated_operator_ids//$'\n'/; } - inject it from a secret instead"
else
	pass "no operator id is committed to wrangler.toml"
fi

# The paired positive check. The grep above passes trivially if the var stops
# being mentioned in wrangler.toml at all, or if the file moves - so assert the
# development declaration is still there and still empty.
if grep -qE '^OPERATOR_USER_IDS[[:space:]]*=[[:space:]]*""' "${WRANGLER}"; then
	pass "development still declares OPERATOR_USER_IDS, empty"
else
	fail "development still declares OPERATOR_USER_IDS, empty" \
		"the empty declaration is gone from ${WRANGLER}, so the check above guards nothing"
fi

# Both deploys must actually pass the var, or the designation silently does not
# reach the worker. These routes answer 404 to a non-operator by design, so an
# operator who was never granted and an operator who is denied look identical
# from outside - the gap would surface the day somebody needed to pull a lesson.
operator_var_misses=""
for script in "deploy:api:staging" "deploy:api:prod"; do
	grep -qF "pnpm ${script} --var MONITORING_RELEASE:\${{ github.sha }} --var OPERATOR_USER_IDS:" "${DEPLOY_WORKFLOW}" ||
		operator_var_misses="${operator_var_misses} ${script}"
done

if [[ -n "${operator_var_misses}" ]]; then
	fail "both API deploys pass OPERATOR_USER_IDS" \
		"missing from:${operator_var_misses}"
else
	pass "both API deploys pass OPERATOR_USER_IDS"
fi

# And both must refuse an empty one. Without this the deploy succeeds, the
# worker comes up with no operator, and every downstream signal is green.
empty_guard_misses=""
for secret in "OPERATOR_USER_IDS_STAGING" "OPERATOR_USER_IDS_PRODUCTION"; do
	grep -qF "${secret} is unset" "${DEPLOY_WORKFLOW}" ||
		empty_guard_misses="${empty_guard_misses} ${secret}"
done

if [[ -n "${empty_guard_misses}" ]]; then
	fail "both API deploys fail closed on an unset operator secret" \
		"no emptiness check naming:${empty_guard_misses}"
else
	pass "both API deploys fail closed on an unset operator secret"
fi

echo
echo "source-guards: the login gate runs before bcrypt"

# A refused sign-in must cost no password hash. verifyPassword is bcrypt at
# cost 10 - roughly 100ms of worker CPU - so a gate below it would leave the
# half of a credential-stuffing run that costs us rather than the attacker
# entirely intact. onlooker-9s0m, design decision D2.
#
# Checked here rather than in a test because the Workers pool cannot see it.
# @cloudflare/vitest-pool-workers does not apply vi.mock, so a test cannot
# count bcrypt calls: two attempts came back zero, once through SELF.fetch
# (the worker's own module graph) and once on a direct handler call. And
# bcrypt.compare answers `false` for a non-hash rather than throwing, so
# corrupting the stored hash cannot distinguish "never called" from "called
# and declined" either. Line order is what is left, and it is the thing that
# actually matters.
auth_route="${ROOT}/apps/api/src/routes/auth.ts"
gate_line="$(grep -n 'activeCooldownMs(' "${auth_route}" | head -1 | cut -d: -f1)"
bcrypt_line="$(grep -n 'verifyPassword(' "${auth_route}" | head -1 | cut -d: -f1)"

# Paired with a positive check, the house style here: a guard that silently
# stops guarding once the thing it names is deleted is worse than no guard.
if [[ -z "${gate_line}" || -z "${bcrypt_line}" ]]; then
	fail "handleLogin still has both a cooldown gate and a password check" \
		"activeCooldownMs at '${gate_line:-none}', verifyPassword at '${bcrypt_line:-none}'"
elif (( gate_line < bcrypt_line )); then
	pass "the cooldown gate precedes verifyPassword in handleLogin"
else
	fail "the cooldown gate precedes verifyPassword in handleLogin" \
		"gate at line ${gate_line}, verifyPassword at line ${bcrypt_line}"
fi

echo
echo "source-guards: the account limit runs between the principal and the handler"

# ONL-222. dispatch counts a signed-in request against its account after
# resolvePrincipal - so the key is a verified user id, not a claimed one - and
# before the handler, which is where the cost is. A limit moved above the
# principal would key on nothing; one moved below the handler would refuse
# work already done. The route tests can see a 429, but not which side of the
# handler it came from, so line order is pinned here, like the login gate.
router_file="${ROOT}/apps/api/src/router.ts"
principal_line="$(grep -n 'await resolvePrincipal(' "${router_file}" | head -1 | cut -d: -f1)"
limit_line="$(grep -n 'await enforceAccountLimit(' "${router_file}" | head -1 | cut -d: -f1)"
handler_line="$(grep -n 'await matched.route.handler(' "${router_file}" | head -1 | cut -d: -f1)"

if [[ -z "${principal_line}" || -z "${limit_line}" || -z "${handler_line}" ]]; then
	fail "dispatch still resolves a principal, enforces the account limit and calls the handler" \
		"resolvePrincipal at '${principal_line:-none}', enforceAccountLimit at '${limit_line:-none}', handler at '${handler_line:-none}'"
elif (( principal_line < limit_line && limit_line < handler_line )); then
	pass "dispatch enforces the account limit after resolvePrincipal and before the handler"
else
	fail "dispatch enforces the account limit after resolvePrincipal and before the handler" \
		"resolvePrincipal at ${principal_line}, enforceAccountLimit at ${limit_line}, handler at ${handler_line}"
fi

echo
echo "source-guards: every mail sender claims a slot before it sends"

# ONL-222. The mail cap is checked in each handler rather than inside
# sendEmail, because each handler retires the recipient's previous link or
# invite before sending a new one - and a refusal after that point would
# invalidate the link they hold and send nothing. So the claim has to come
# first in every function that sends, and a fourth sender added later without
# one would mail uncapped with no failing test anywhere: the Workers pool
# cannot observe call order (no vi.mock), which is why the login gate above is
# pinned this way too.
#
# Per exported function: if it calls sendEmail, its first claimMailSend must
# precede its first token retirement and its first send.
mail_files="$(grep -rl 'sendEmail(' "${ROOT}/apps/api/src" --include='*.ts' |
	grep -v '\.test\.ts$' | grep -v '/email/index\.ts$' || true)"

mail_result="$(
	# shellcheck disable=SC2086
	awk '
		function finish() {
			if (fn != "" && send) {
				senders++
				if (!claim || send < claim || (del && del < claim)) bad = bad " " fn
			}
		}
		FNR == 1 { finish(); fn = "" }
		/^export async function / {
			finish()
			name = $4
			sub(/\(.*/, "", name)
			fn = name
			claim = 0; del = 0; send = 0
		}
		/claimMailSend\(/ && !claim { claim = FNR }
		/(deleteVerificationTokens|deletePendingInvitesFor)\(/ && !del { del = FNR }
		/sendEmail\(/ && !send { send = FNR }
		END { finish(); printf "%d|%s\n", senders, bad }
	' ${mail_files} </dev/null
)"
IFS='|' read -r mail_senders mail_bad <<<"${mail_result}"

# The paired positive check. Without it a renamed sendEmail, or a moved
# directory, would leave the check below passing over nothing. The
# </dev/null above makes an empty file list count 0 rather than read stdin.
if [[ "${mail_senders}" == "3" ]]; then
	pass "found the three mail-sending handlers"
else
	fail "found the three mail-sending handlers" \
		"found ${mail_senders:-0} exported async functions that call sendEmail"
fi

# The awk above sees only `export async function`. A fourth sender written
# any other way - not exported, an arrow, a method - would be invisible to it,
# so count the call sites themselves, in any form.
# shellcheck disable=SC2086
mail_calls="$(cat ${mail_files} </dev/null | grep -c 'sendEmail(' || true)"
if [[ "${mail_calls}" == "3" ]]; then
	pass "found exactly three sendEmail call sites"
else
	fail "found exactly three sendEmail call sites" \
		"found ${mail_calls:-0} - if a sender was added or removed, update this count and claim in the new one"
fi

if [[ -z "${mail_bad// /}" ]]; then
	pass "each mail sender claims before it retires a token or sends"
else
	fail "each mail sender claims before it retires a token or sends" \
		"no claim first in:${mail_bad}"
fi

echo
echo "source-guards: the CLI's session chunks fit the API's cap"

# ONL-188. The CLI splits its session report so that no body exceeds the
# API's MAX_SESSIONS_BYTES, and a single over-cap body is refused outright -
# no session reported at all. The two numbers live in different workspaces,
# and neither app's suite can see the other's, so this is the only place a
# raised CLI budget or a lowered API cap gets caught before production does.
#
# Each constant is read as the arithmetic it is written as (`128 * 1024`).
# Anything that is not plain integer arithmetic fails the extraction rather
# than reaching $(( )).
const_expr() {
	sed -nE "s/^(export )?const $1 = ([0-9 *]+);\$/\\2/p" "$2" | head -1
}
cli_budget="$(const_expr MAX_SESSION_REPORT_BYTES "${ROOT}/apps/cli/src/api.ts")"
api_cap="$(const_expr MAX_SESSIONS_BYTES "${ROOT}/apps/api/src/routes/sessions.ts")"

if [[ -z "${cli_budget}" || -z "${api_cap}" ]]; then
	fail "both session byte limits are still plain integer constants" \
		"CLI '${cli_budget:-none}', API '${api_cap:-none}'"
elif (( cli_budget < api_cap )); then
	pass "the CLI's session chunk budget ($(( cli_budget ))) is under the API's cap ($(( api_cap )))"
else
	fail "the CLI's session chunk budget is under the API's cap" \
		"CLI $(( cli_budget )) >= API $(( api_cap ))"
fi

echo
echo "source-guards: the CLI and API agree on how long a session title is"

# ONL-340. The CLI cuts a title to TITLE_MAX and the API refuses a summary
# whose title is longer, which refuses the whole chunk of sessions with it.
# `on` also promises the person "at most 80 characters". A CLI limit above
# the API's breaks the report; one below it breaks no code but makes that
# promise wrong. So the two stay equal.
cli_title="$(const_expr TITLE_MAX "${ROOT}/apps/cli/src/title.ts")"
api_title="$(const_expr TITLE_MAX "${ROOT}/apps/api/src/routes/sessions.ts")"

if [[ -z "${cli_title}" || -z "${api_title}" ]]; then
	fail "both session title limits are still plain integer constants" \
		"CLI '${cli_title:-none}', API '${api_title:-none}'"
elif (( cli_title == api_title )); then
	pass "the CLI and API both cut session titles at $(( cli_title )) characters"
else
	fail "the CLI and API cut session titles at the same length" \
		"CLI $(( cli_title )), API $(( api_title ))"
fi

echo
echo "source-guards: the CLI and API agree on what an event type looks like"

# ONL-128. The CLI keys a session's counts by event type only for types that
# match EVENT_TYPE_PATTERN, and the API refuses a body holding any other key.
# If the API's pattern is ever narrower than the CLI's, a type the CLI keys
# gets a whole chunk of sessions refused; if it is wider, the API stops being
# a check at all. Same for the per-session cap. So both must stay identical.
#
# The literal may sit on the declaration's own line or, once biome wraps a
# long one, alone on the next, so the line after the declaration is joined on.
regex_literal() {
	grep -A1 -E "^(export )?const $1 =" "$2" | head -2 | tr -d '\n\t' |
		sed -nE "s/^(export )?const $1 = ?(\\/.*\\/);\$/\\2/p"
}
cli_sessions="${ROOT}/apps/cli/src/sessions.ts"
api_sessions="${ROOT}/apps/api/src/routes/sessions.ts"
cli_pattern="$(regex_literal EVENT_TYPE_PATTERN "${cli_sessions}")"
api_pattern="$(regex_literal EVENT_TYPE_PATTERN "${api_sessions}")"
cli_types="$(const_expr MAX_TYPES_PER_SESSION "${cli_sessions}")"
api_types="$(const_expr MAX_TYPES_PER_SESSION "${api_sessions}")"

if [[ -z "${cli_pattern}" || -z "${api_pattern}" ]]; then
	fail "both EVENT_TYPE_PATTERNs are still one-line regex literals" \
		"CLI '${cli_pattern:-none}', API '${api_pattern:-none}'"
elif [[ "${cli_pattern}" == "${api_pattern}" ]]; then
	pass "the CLI and API hold event types to the same pattern"
else
	fail "the CLI and API hold event types to the same pattern" \
		"CLI ${cli_pattern}, API ${api_pattern}"
fi

if [[ -z "${cli_types}" || -z "${api_types}" ]]; then
	fail "both MAX_TYPES_PER_SESSION are still plain integer constants" \
		"CLI '${cli_types:-none}', API '${api_types:-none}'"
elif (( cli_types == api_types )); then
	pass "the CLI and API cap a session at the same $(( cli_types )) types"
else
	fail "the CLI and API cap a session at the same number of types" \
		"CLI $(( cli_types )), API $(( api_types ))"
fi

echo
echo "source-guards: the CLI and API agree on what a plugin version looks like"

# ONL-331. The CLI keeps a session's versions only for names and versions that
# match these patterns, within these caps, and the API refuses a body holding
# anything else. If the API's copy (packages/plugin-health, which the CLI
# can't depend on) is ever narrower, whole chunks of a machine's sessions are
# refused; if wider, it stops being a check. So both must stay identical.
plugin_versions_ts="${ROOT}/packages/plugin-health/src/versions.ts"
for name in PLUGIN_NAME_PATTERN PLUGIN_VERSION_PATTERN; do
	cli="$(regex_literal "${name}" "${cli_sessions}")"
	api="$(regex_literal "${name}" "${plugin_versions_ts}")"
	if [[ -z "${cli}" || -z "${api}" ]]; then
		fail "both ${name}s are still one-line regex literals" \
			"CLI '${cli:-none}', plugin-health '${api:-none}'"
	elif [[ "${cli}" == "${api}" ]]; then
		pass "the CLI and API hold ${name} to the same literal"
	else
		fail "the CLI and API hold ${name} to the same literal" \
			"CLI ${cli}, plugin-health ${api}"
	fi
done
for name in MAX_VERSIONED_PLUGINS MAX_VERSIONS_PER_PLUGIN; do
	cli="$(const_expr "${name}" "${cli_sessions}")"
	api="$(const_expr "${name}" "${plugin_versions_ts}")"
	if [[ -z "${cli}" || -z "${api}" ]]; then
		fail "both ${name}s are still plain integer constants" \
			"CLI '${cli:-none}', plugin-health '${api:-none}'"
	elif (( cli == api )); then
		pass "the CLI and API cap ${name} at the same $(( cli ))"
	else
		fail "the CLI and API cap ${name} at the same number" \
			"CLI $(( cli )), plugin-health $(( api ))"
	fi
done

echo
echo "source-guards: the CLI and API agree on what a tool's record looks like"

# ONL-355. The CLI keeps a session's tools only within these limits and the API
# refuses a summary holding anything else, which refuses the whole chunk of
# sessions with it. If the API's copy is narrower, a report the CLI thinks is
# fine is thrown away; if wider, it stops being a check. So each pair stays
# equal. The counts may be written with `_` separators, which are dropped.
cli_tools="${ROOT}/apps/cli/src/tool-usage.ts"
api_tools="${ROOT}/apps/api/src/db/session-tools.ts"
tool_int() {
	sed -nE "s/^(export )?const $1 = ([0-9_]+);\$/\\2/p" "$2" | head -1 | tr -d '_'
}
for name in MAX_TOOLS_PER_SESSION MAX_TOOL_MARKS MAX_TOOL_COUNT; do
	cli="$(tool_int "${name}" "${cli_tools}")"
	api="$(tool_int "${name}" "${api_tools}")"
	if [[ -z "${cli}" || -z "${api}" ]]; then
		fail "both ${name}s are still plain integer constants" \
			"CLI '${cli:-none}', API '${api:-none}'"
	elif (( cli == api )); then
		pass "the CLI and API hold ${name} at the same $(( cli ))"
	else
		fail "the CLI and API hold ${name} at the same number" \
			"CLI $(( cli )), API $(( api ))"
	fi
done
for name in TOOL_NAME_PATTERN TOOL_PROGRAM_PATTERN TOOL_FINGERPRINT_PATTERN TOOL_AT_PATTERN; do
	cli="$(regex_literal "${name}" "${cli_tools}")"
	api="$(regex_literal "${name}" "${api_tools}")"
	if [[ -z "${cli}" || -z "${api}" ]]; then
		fail "both ${name}s are still one-line regex literals" \
			"CLI '${cli:-none}', API '${api:-none}'"
	elif [[ "${cli}" == "${api}" ]]; then
		pass "the CLI and API hold ${name} to the same literal"
	else
		fail "the CLI and API hold ${name} to the same literal" \
			"CLI ${cli}, API ${api}"
	fi
done

# ONL-377. The loop trend counts a session as looped by the API's runsOf, and
# Session detail calls a run a loop by the web's LOOP. A different number on
# each side would chart sessions the page itself doesn't call a loop.
web_loop="$(tool_int LOOP "${ROOT}/apps/web/src/lib/sessionTools.ts")"
api_loop="$(tool_int LOOP_FAILURES "${api_tools}")"
if [[ -z "${web_loop}" || -z "${api_loop}" ]]; then
	fail "the web's LOOP and the API's LOOP_FAILURES are plain integer constants" \
		"web '${web_loop:-none}', API '${api_loop:-none}'"
elif (( web_loop == api_loop )); then
	pass "the session page and the loop trend call a loop the same $(( web_loop )) failures"
else
	fail "the session page and the loop trend call a loop the same length" \
		"web $(( web_loop )), API $(( api_loop ))"
fi
string_literal() {
	sed -nE "s/^(export )?const $1 = (\"[^\"]*\");\$/\\2/p" "$2" | head -1
}
cli="$(string_literal OTHER_TOOL "${cli_tools}")"
api="$(string_literal OTHER_TOOL "${api_tools}")"
if [[ -z "${cli}" || -z "${api}" ]]; then
	fail "both OTHER_TOOLs are still string literals" \
		"CLI '${cli:-none}', API '${api:-none}'"
elif [[ "${cli}" == "${api}" ]]; then
	pass "the CLI and API name the overflow tool the same, ${cli}"
else
	fail "the CLI and API name the overflow tool the same" \
		"CLI ${cli}, API ${api}"
fi

echo
echo "source-guards: the CLI and API agree on how plugin run times are counted"

# ONL-368. The CLI counts each run into a bucket by BUCKET_UPPER_MS and drops
# any run over MAX_DURATION_MS; the API refuses a body whose buckets or bounds
# don't match its own copy (in @onlooker/plugin-health), which refuses the
# whole chunk. Bucket edges that drift apart would put a run in one bucket on
# the machine and read it back from another. The kind and count caps are the
# same kind of pair as the tool-usage caps above.
cli_timing="${ROOT}/apps/cli/src/plugin-timing.ts"
shared_timing="${ROOT}/packages/plugin-health/src/timing.ts"
api_timing="${ROOT}/apps/api/src/db/session-timing.ts"
# The array literal's numbers, comma-joined, wherever biome wrapped it. The
# `_` separators go with the whitespace, so the name is matched without its own.
array_literal() {
	sed -n "/^export const $1 = \\[/,/\\]/p" "$2" | tr -d ' \t\n_' |
		sed -nE "s/^exportconst${1//_/}=\\[([0-9,]*[0-9]),?\\]asconst;\$/\\1/p"
}
cli="$(array_literal BUCKET_UPPER_MS "${cli_timing}")"
shared="$(array_literal BUCKET_UPPER_MS "${shared_timing}")"
if [[ -z "${cli}" || -z "${shared}" ]]; then
	fail "both BUCKET_UPPER_MSs are still number array literals" \
		"CLI '${cli:-none}', shared '${shared:-none}'"
elif [[ "${cli}" == "${shared}" ]]; then
	pass "the CLI and plugin-health hold BUCKET_UPPER_MS at the same ${cli}"
else
	fail "the CLI and plugin-health hold BUCKET_UPPER_MS at the same edges" \
		"CLI ${cli}, shared ${shared}"
fi
cli="$(tool_int MAX_DURATION_MS "${cli_timing}")"
shared="$(tool_int MAX_DURATION_MS "${shared_timing}")"
if [[ -z "${cli}" || -z "${shared}" ]]; then
	fail "both MAX_DURATION_MSs are still plain integer constants" \
		"CLI '${cli:-none}', shared '${shared:-none}'"
elif (( cli == shared )); then
	pass "the CLI and plugin-health hold MAX_DURATION_MS at the same $(( cli ))"
else
	fail "the CLI and plugin-health hold MAX_DURATION_MS at the same number" \
		"CLI $(( cli )), shared $(( shared ))"
fi
# The pages call a plugin outside TIMED_PLUGINS one that reports no durations,
# so it has to be exactly the plugins RUN_EVENTS reads.
run_plugins="$(sed -n '/^export const RUN_EVENTS/,/^\]);/p' "${cli_timing}" |
	sed -nE 's/^[[:space:]]*"([a-z0-9_-]+)\.[^"]*",$/\1/p' | sort -u | tr '\n' ' ')"
timed_plugins="$(sed -n '/^export const TIMED_PLUGINS/,/^\]);/p' "${shared_timing}" |
	sed -nE 's/^[[:space:]]*"([a-z0-9_-]+)",$/\1/p' | sort -u | tr '\n' ' ')"
if [[ -z "${run_plugins}" || -z "${timed_plugins}" ]]; then
	fail "RUN_EVENTS and TIMED_PLUGINS are still one string per line" \
		"CLI '${run_plugins:-none}', shared '${timed_plugins:-none}'"
elif [[ "${run_plugins}" == "${timed_plugins}" ]]; then
	pass "TIMED_PLUGINS is exactly the plugins RUN_EVENTS reads"
else
	fail "TIMED_PLUGINS is exactly the plugins RUN_EVENTS reads" \
		"CLI ${run_plugins}, shared ${timed_plugins}"
fi
for name in MAX_TIMING_KINDS MAX_TIMING_COUNT; do
	cli="$(tool_int "${name}" "${cli_timing}")"
	api="$(tool_int "${name}" "${api_timing}")"
	if [[ -z "${cli}" || -z "${api}" ]]; then
		fail "both ${name}s are still plain integer constants" \
			"CLI '${cli:-none}', API '${api:-none}'"
	elif (( cli == api )); then
		pass "the CLI and API hold ${name} at the same $(( cli ))"
	else
		fail "the CLI and API hold ${name} at the same number" \
			"CLI $(( cli )), API $(( api ))"
	fi
done

echo
echo "source-guards: the CLI sends only the quality metrics the API stores"

# ONL-374. The CLI names each quality count from its own QUALITY_METRICS; the
# API refuses any name outside @onlooker/plugin-health's copy, which refuses
# the whole chunk. A name added on one side alone would either never ship or
# break every sync, so the two lists stay the same text, in the same order.
cli_quality="${ROOT}/apps/cli/src/quality.ts"
shared_quality="${ROOT}/packages/plugin-health/src/quality.ts"
# One metric per line, as each file writes them.
metric_list() {
	sed -n '/^export const QUALITY_METRICS = \[/,/^\] as const;/p' "$1" |
		sed -nE 's/^[[:space:]]*"([a-z_.0-9]+)",$/\1/p' | tr '\n' ' '
}
cli="$(metric_list "${cli_quality}")"
shared="$(metric_list "${shared_quality}")"
if [[ -z "${cli}" || -z "${shared}" ]]; then
	fail "both QUALITY_METRICS are still one string per line" \
		"CLI '${cli:-none}', shared '${shared:-none}'"
elif [[ "${cli}" == "${shared}" ]]; then
	pass "the CLI and plugin-health hold the same $(wc -w <<<"${cli}" | tr -d ' ') quality metrics"
else
	fail "the CLI and plugin-health hold the same quality metrics" \
		"CLI ${cli}, shared ${shared}"
fi
cli="$(tool_int MAX_QUALITY_COUNT "${cli_quality}")"
shared="$(tool_int MAX_QUALITY_COUNT "${shared_quality}")"
if [[ -z "${cli}" || -z "${shared}" ]]; then
	fail "both MAX_QUALITY_COUNTs are still plain integer constants" \
		"CLI '${cli:-none}', shared '${shared:-none}'"
elif (( cli == shared )); then
	pass "the CLI and plugin-health hold MAX_QUALITY_COUNT at the same $(( cli ))"
else
	fail "the CLI and plugin-health hold MAX_QUALITY_COUNT at the same number" \
		"CLI $(( cli )), shared $(( shared ))"
fi
# The pages offer the quality section to exactly the plugins whose events the
# CLI reads.
event_plugins="$(sed -n '/^export const QUALITY_EVENTS/,/^\]);/p' "${cli_quality}" |
	sed -nE 's/^[[:space:]]*"([a-z0-9_-]+)\.[^"]*",$/\1/p' | sort -u | tr '\n' ' ')"
quality_plugins="$(sed -n '/^export const QUALITY_PLUGINS/,/^\]);/p' "${shared_quality}" |
	sed -nE 's/^[[:space:]]*"([a-z0-9_-]+)",$/\1/p' | sort -u | tr '\n' ' ')"
if [[ -z "${event_plugins}" || -z "${quality_plugins}" ]]; then
	fail "QUALITY_EVENTS and QUALITY_PLUGINS are still one string per line" \
		"CLI '${event_plugins:-none}', shared '${quality_plugins:-none}'"
elif [[ "${event_plugins}" == "${quality_plugins}" ]]; then
	pass "QUALITY_PLUGINS is exactly the plugins QUALITY_EVENTS reads"
else
	fail "QUALITY_PLUGINS is exactly the plugins QUALITY_EVENTS reads" \
		"CLI ${event_plugins}, shared ${quality_plugins}"
fi
# The category carries numbers and fixed names only. qualityOf is the one
# place a payload is opened, so every field it reads must be one of these:
# task_id for the threshold join alone, and never failed_criterion, claim
# text or anything else free.
allowed_fields="claim_count contradicted corroborated final_score iterations_used outcome reason score_threshold task_id unverified verdict"
read_fields="$(sed -n '/^export function qualityOf(/,/^}/p' "${cli_quality}" |
	grep -oE '\bp\.[a-z_]+' | sed 's/^p\.//' | sort -u | tr '\n' ' ' | sed 's/ $//')"
if [[ -z "${read_fields}" ]]; then
	fail "qualityOf still reads its payload as p.<field>" "found none"
elif [[ "${read_fields}" == "${allowed_fields}" ]]; then
	pass "qualityOf reads only the eleven fields the quality category allows"
else
	fail "qualityOf reads only the fields the quality category allows" \
		"reads '${read_fields}', allowed '${allowed_fields}'"
fi

echo
echo "source-guards: the CLI sends only the plugin overhead the API stores"

# ONL-376. The CLI names a call's plugin and purpose from its own lists and
# counts anything else as (other); the API refuses any name outside
# @onlooker/plugin-health's copies, which refuses the whole chunk. So the
# lists stay the same text, in the same order, as for quality above. The
# plugin-health copy of the purposes is held to the schema's enum by
# overhead.test.ts there.
cli_overhead="${ROOT}/apps/cli/src/overhead.ts"
shared_overhead="${ROOT}/packages/plugin-health/src/overhead.ts"
# One name per line, as each file writes them.
name_list() {
	sed -n "/^export const $1 = \\[/,/^\\] as const;/p" "$2" |
		sed -nE 's/^[[:space:]]*"([a-z_0-9-]+)",$/\1/p' | tr '\n' ' '
}
for name in OVERHEAD_PLUGINS OVERHEAD_PURPOSES; do
	cli="$(name_list "${name}" "${cli_overhead}")"
	shared="$(name_list "${name}" "${shared_overhead}")"
	if [[ -z "${cli}" || -z "${shared}" ]]; then
		fail "both ${name}s are still one string per line" \
			"CLI '${cli:-none}', shared '${shared:-none}'"
	elif [[ "${cli}" == "${shared}" ]]; then
		pass "the CLI and plugin-health hold the same $(wc -w <<<"${cli}" | tr -d ' ') ${name}"
	else
		fail "the CLI and plugin-health hold the same ${name}" \
			"CLI ${cli}, shared ${shared}"
	fi
done
for name in MAX_OVERHEAD_ROWS MAX_OVERHEAD_CALLS; do
	cli="$(tool_int "${name}" "${cli_overhead}")"
	shared="$(tool_int "${name}" "${shared_overhead}")"
	if [[ -z "${cli}" || -z "${shared}" ]]; then
		fail "both ${name}s are still plain integer constants" \
			"CLI '${cli:-none}', shared '${shared:-none}'"
	elif (( cli == shared )); then
		pass "the CLI and plugin-health hold ${name} at the same $(( cli ))"
	else
		fail "the CLI and plugin-health hold ${name} at the same number" \
			"CLI $(( cli )), shared $(( shared ))"
	fi
done
llm_events="$(sed -n '/^export const LLM_EVENTS/,/^\]);/p' "${cli_overhead}" |
	sed -nE 's/^[[:space:]]*"([a-z._]+)",$/\1/p' | sort | tr '\n' ' ')"
if [[ "${llm_events}" == "onlooker.llm.completed onlooker.llm.failed onlooker.llm.skipped " ]]; then
	pass "LLM_EVENTS is exactly the three onlooker.llm.* types"
else
	fail "LLM_EVENTS is exactly the three onlooker.llm.* types" \
		"found '${llm_events:-none}'"
fi
# Numbers and fixed names only. overheadOf opens the payload as p.<field>
# and tokensOf reads the five token counts by usage.ts's USAGE_CATEGORIES,
# so those are the only reads; and duration_ms, which the payload carries,
# is named nowhere outside a comment.
allowed_fields="model outcome purpose turns"
read_fields="$(sed -n '/^export function overheadOf(/,/^}/p' "${cli_overhead}" |
	grep -oE '\bp\.[a-z_]+' | sed 's/^p\.//' | sort -u | tr '\n' ' ' | sed 's/ $//')"
token_reads="$(sed -n '/^function tokensOf(/,/^}/p' "${cli_overhead}" |
	grep -cE 'for \(const category of USAGE_CATEGORIES\)')"
durations="$(grep -vE '^[[:space:]]*(\*|//|/\*)' "${cli_overhead}" | grep -c 'duration' || true)"
if [[ -z "${read_fields}" ]]; then
	fail "overheadOf still reads its payload as p.<field>" "found none"
elif [[ "${read_fields}" != "${allowed_fields}" ]]; then
	fail "overheadOf reads only the fields the overhead category allows" \
		"reads '${read_fields}', allowed '${allowed_fields}'"
elif [[ "${token_reads}" != "1" ]]; then
	fail "tokensOf reads the token counts by USAGE_CATEGORIES alone" \
		"found ${token_reads} such loops"
elif [[ "${durations}" != "0" ]]; then
	fail "overhead.ts reads no duration" "${durations} non-comment lines name one"
else
	pass "overheadOf reads only purpose, outcome, model, turns and the five token counts"
fi

echo
echo "source-guards: the CLI sends only the context the API stores"

# ONL-380. The CLI buckets each request by CONTEXT_BUCKET_UPPER and caps
# every count and size; the API refuses a context whose buckets or caps
# disagree with @onlooker/plugin-health's, which refuses the whole chunk. So
# the edges are the same text and the caps the same numbers.
cli_context="${ROOT}/apps/cli/src/context.ts"
shared_context="${ROOT}/packages/plugin-health/src/context.ts"
edges() {
	sed -n '/^export const CONTEXT_BUCKET_UPPER = \[/,/^\] as const;/p' "$1" |
		grep -oE '[0-9_]+' | tr -d '_' | tr '\n' ' '
}
cli="$(edges "${cli_context}")"
shared="$(edges "${shared_context}")"
if [[ -z "${cli}" || -z "${shared}" ]]; then
	fail "both CONTEXT_BUCKET_UPPERs are still a literal list of numbers" \
		"CLI '${cli:-none}', shared '${shared:-none}'"
elif [[ "${cli}" == "${shared}" ]]; then
	pass "the CLI and plugin-health hold the same $(wc -w <<<"${cli}" | tr -d ' ') context bucket edges"
else
	fail "the CLI and plugin-health hold the same context bucket edges" \
		"CLI ${cli}, shared ${shared}"
fi
for name in MAX_CONTEXT_TOKENS MAX_COMPACTIONS MAX_CONTEXT_COUNT MAX_COMPACTION_MS; do
	cli="$(tool_int "${name}" "${cli_context}")"
	shared="$(tool_int "${name}" "${shared_context}")"
	if [[ -z "${cli}" || -z "${shared}" ]]; then
		fail "both ${name}s are still plain integer constants" \
			"CLI '${cli:-none}', shared '${shared:-none}'"
	elif (( cli == shared )); then
		pass "the CLI and plugin-health hold ${name} at the same $(( cli ))"
	else
		fail "the CLI and plugin-health hold ${name} at the same number" \
			"CLI $(( cli )), shared $(( shared ))"
	fi
done
# Numbers, a trigger and record kinds only. contextRecordOf opens a line as
# r.<field>, the usage as usage.<field> and the compaction as meta.<field>,
# so those are its only reads; isPrompt reads a block's type and its text,
# which it only compares with the two interruption markers.
allowed_fields="meta.durationMs meta.postTokens meta.preTokens meta.trigger r.compactMetadata r.isCompactSummary r.isMeta r.message r.message.content r.message.id r.message.usage r.subtype r.type usage.cache_creation_input_tokens usage.cache_read_input_tokens usage.input_tokens"
read_fields="$(sed -n '/^export function contextRecordOf(/,/^}/p' "${cli_context}" |
	grep -vE '^[[:space:]]*(\*|//|/\*)' |
	grep -oE '\b(r|usage|meta)\.[A-Za-z_]+(\.[A-Za-z_]+)?' | sort -u | tr '\n' ' ' | sed 's/ $//')"
block_fields="$(sed -n '/^function isPrompt(/,/^}/p' "${cli_context}" |
	grep -vE '^[[:space:]]*(\*|//|/\*)' |
	grep -oE '\bblock\.[A-Za-z_]+' | sort -u | tr '\n' ' ' | sed 's/ $//')"
text_uses="$(sed -n '/^function isPrompt(/,/^}/p' "${cli_context}" |
	grep -vE '^[[:space:]]*(\*|//|/\*)' | grep -E 'block\.text|content\b' |
	grep -vcE 'INTERRUPTED\.has\((block\.text as string|content)\)|Array\.isArray\(content\)|typeof content|for \(const block of content\)|^function isPrompt' || true)"
if [[ -z "${read_fields}" ]]; then
	fail "contextRecordOf still reads a line as r.<field>" "found none"
elif [[ "${read_fields}" != "${allowed_fields}" ]]; then
	fail "contextRecordOf reads only the fields the context category allows" \
		"reads '${read_fields}', allowed '${allowed_fields}'"
elif [[ "${block_fields}" != "block.text block.type" ]]; then
	fail "isPrompt reads only a block's type and text" "reads '${block_fields}'"
elif [[ "${text_uses}" != "0" ]]; then
	fail "isPrompt uses a prompt's text only to compare it with the markers" \
		"${text_uses} other lines touch it"
else
	pass "contextRecordOf reads only usage counts, compaction sizes and record kinds"
fi

echo
echo "source-guards: the CLI sends only the subagent counts the API stores"

# ONL-382. The CLI names an agent from SUBAGENT_AGENTS or OTHER_AGENT and
# caps its runs, usage keys and run times; the API refuses a session whose
# names or caps disagree with @onlooker/plugin-health's, which refuses the
# whole chunk. So the list is the same text, in the same order, and the caps
# the same numbers.
cli_subagents="${ROOT}/apps/cli/src/subagents.ts"
shared_subagents="${ROOT}/packages/plugin-health/src/subagents.ts"
# One name per line; built-in agent types have capitals, plugin ones a colon.
agent_list() {
	sed -n "/^export const SUBAGENT_AGENTS = \\[/,/^\\] as const;/p" "$1" |
		sed -nE 's/^[[:space:]]*"([A-Za-z0-9:_-]+)",$/\1/p' | tr '\n' ' '
}
cli="$(agent_list "${cli_subagents}")"
shared="$(agent_list "${shared_subagents}")"
if [[ -z "${cli}" || -z "${shared}" ]]; then
	fail "both SUBAGENT_AGENTS are still one string per line" \
		"CLI '${cli:-none}', shared '${shared:-none}'"
elif [[ "${cli}" == "${shared}" ]]; then
	pass "the CLI and plugin-health hold the same $(wc -w <<<"${cli}" | tr -d ' ') SUBAGENT_AGENTS"
else
	fail "the CLI and plugin-health hold the same SUBAGENT_AGENTS" \
		"CLI ${cli}, shared ${shared}"
fi
cli="$(string_literal OTHER_AGENT "${cli_subagents}")"
shared="$(string_literal OTHER_AGENT "${shared_subagents}")"
if [[ -z "${cli}" || -z "${shared}" ]]; then
	fail "both OTHER_AGENTs are still string literals" \
		"CLI '${cli:-none}', shared '${shared:-none}'"
elif [[ "${cli}" == "${shared}" ]]; then
	pass "the CLI and plugin-health name the other agents the same, ${cli}"
else
	fail "the CLI and plugin-health name the other agents the same" \
		"CLI ${cli}, shared ${shared}"
fi
for name in MAX_SUBAGENT_KEYS MAX_SUBAGENT_RUNS MAX_SUBAGENT_MS; do
	cli="$(tool_int "${name}" "${cli_subagents}")"
	shared="$(tool_int "${name}" "${shared_subagents}")"
	if [[ -z "${cli}" || -z "${shared}" ]]; then
		fail "both ${name}s are still plain integer constants" \
			"CLI '${cli:-none}', shared '${shared:-none}'"
	elif (( cli == shared )); then
		pass "the CLI and plugin-health hold ${name} at the same $(( cli ))"
	else
		fail "the CLI and plugin-health hold ${name} at the same number" \
			"CLI $(( cli )), shared $(( shared ))"
	fi
done
# Names, a flag and times only. metaOf opens the meta file as parsed.<field>
# and agentLineOf a transcript line the same way, so those are their only
# reads; a run's description is in the meta file and must stay there. A
# line's usage goes through transcripts.ts's narrow, guarded with usage.
meta_fields="$(sed -n '/^export function metaOf(/,/^}/p' "${cli_subagents}" |
	grep -vE '^[[:space:]]*(\*|//|/\*)' |
	grep -oE '\bparsed\.[A-Za-z_]+' | sort -u | tr '\n' ' ' | sed 's/ $//')"
line_fields="$(sed -n '/^export function agentLineOf(/,/^}/p' "${cli_subagents}" |
	grep -vE '^[[:space:]]*(\*|//|/\*)' |
	grep -oE '\bparsed\.[A-Za-z_]+' | sort -u | tr '\n' ' ' | sed 's/ $//')"
descriptions="$(grep -vE '^[[:space:]]*(\*|//|/\*)' "${cli_subagents}" |
	grep -c 'description' || true)"
if [[ "${meta_fields}" != "parsed.agentType parsed.finished" ]]; then
	fail "metaOf reads only a meta file's agentType and finished" \
		"reads '${meta_fields:-none}'"
elif [[ "${line_fields}" != "parsed.timestamp" ]]; then
	fail "agentLineOf reads only a line's timestamp, and its usage by narrow" \
		"reads '${line_fields:-none}'"
elif [[ "${descriptions}" != "0" ]]; then
	fail "subagents.ts reads no description" \
		"${descriptions} non-comment lines name one"
else
	pass "metaOf and agentLineOf read only an agent's type, whether it finished, and times"
fi

echo
echo "source-guards: the CLI and API agree on what a session's git context looks like"

# ONL-360. The CLI sends a branch only when it matches BRANCH_PATTERN, and the
# API refuses a summary whose branch doesn't, which refuses its whole chunk.
# The same goes for the count cap and the statuses sent per request.
cli_git="${ROOT}/apps/cli/src/git-context.ts"
api_git="${ROOT}/apps/api/src/db/session-git.ts"
cli_sync="${ROOT}/apps/cli/src/commands/sync.ts"
cli="$(regex_literal BRANCH_PATTERN "${cli_git}")"
api="$(regex_literal BRANCH_PATTERN "${api_git}")"
if [[ -z "${cli}" || -z "${api}" ]]; then
	fail "both BRANCH_PATTERNs are still one-line regex literals" \
		"CLI '${cli:-none}', API '${api:-none}'"
elif [[ "${cli}" == "${api}" ]]; then
	pass "the CLI and API hold BRANCH_PATTERN to the same literal"
else
	fail "the CLI and API hold BRANCH_PATTERN to the same literal" \
		"CLI ${cli}, API ${api}"
fi
for pair in "MAX_GIT_COUNT ${cli_git}" "MAX_BRANCH_STATUSES ${cli_sync}"; do
	name="${pair%% *}"
	cli="$(tool_int "${name}" "${pair#* }")"
	api="$(tool_int "${name}" "${api_git}")"
	if [[ -z "${cli}" || -z "${api}" ]]; then
		fail "both ${name}s are still plain integer constants" \
			"CLI '${cli:-none}', API '${api:-none}'"
	elif (( cli == api )); then
		pass "the CLI and API hold ${name} at the same $(( cli ))"
	else
		fail "the CLI and API hold ${name} at the same number" \
			"CLI $(( cli )), API $(( api ))"
	fi
done

echo
echo "source-guards: browser and Worker code imports the event schema's light entries"

# @onlooker-community/schema's root import reads its JSON files with node:fs
# and compiles them with ajv at import time, so it throws in a browser and in
# the Workers runtime. apps/web, apps/api and plugin-health (bundled into
# both) may import only ./event-roles and ./event-types, which import nothing
# outside the package. packages/schema/src/browser-entries.test.ts keeps those
# two entries light; this keeps the bundles on them, which the package's own
# suite can't see.
imports_schema_root() {
	{ tr '\n' ' ' < "$1"; printf ' '; } |
		grep -Eq "(from|import\(?)[[:space:]]*[\"']@onlooker-community/schema[\"']"
}

printf '%s' 'import { validateEvent } from "@onlooker-community/schema";' > "${probe_dir}/probe.ts"
if imports_schema_root "${probe_dir}/probe.ts"; then
	pass "catches: a root import"
else
	fail "catches: a root import" "the matcher ignores it"
fi
printf '%s' 'const s = await import(
	"@onlooker-community/schema");' > "${probe_dir}/probe.ts"
if imports_schema_root "${probe_dir}/probe.ts"; then
	pass "catches: a dynamic root import across lines"
else
	fail "catches: a dynamic root import across lines" "the matcher ignores it"
fi
printf '%s' 'import { roleOf } from "@onlooker-community/schema/event-roles";' > "${probe_dir}/probe.ts"
if imports_schema_root "${probe_dir}/probe.ts"; then
	fail "ignores: a subpath import" "the matcher catches it"
else
	pass "ignores: a subpath import"
fi

root_importers=""
while IFS= read -r -d '' file; do
	imports_schema_root "${file}" && root_importers="${root_importers} ${file#"${ROOT}/"}"
done < <(find "${ROOT}/apps/web/src" "${ROOT}/apps/api/src" "${ROOT}/packages/plugin-health/src" \
	-type f \( -name '*.ts' -o -name '*.tsx' \) -print0)

if [[ -n "${root_importers}" ]]; then
	fail "nothing bundled for a browser or Worker imports the schema's root" \
		"imported by:${root_importers}"
else
	pass "nothing bundled for a browser or Worker imports the schema's root"
fi

for entry in ./event-roles ./event-types; do
	if jq -e --arg e "${entry}" '.exports[$e].import' \
		"${ROOT}/packages/schema/package.json" >/dev/null; then
		pass "the schema package exports ${entry}"
	else
		fail "the schema package exports ${entry}" \
			"missing from packages/schema/package.json exports"
	fi
done

echo
echo "source-guards: every TypeScript workspace is typechecked"

# ONL-100. CI's `pnpm typecheck` is `turbo run typecheck`, which runs only in
# workspaces that declare the script. deploy.yml dropped its hand-listed matrix
# so coverage would follow the workspace list, but a workspace that declares
# no script is still invisible to it. That is how apps/website, a deployed
# app, went untypechecked while every other check stayed green.
#
# A tsconfig.json is what makes a workspace TypeScript, so it is the test. The
# two config packages ship tsconfigs for others to extend and have none of
# their own, which is why they need no exemption.
untypechecked=""
ts_workspaces=0
for tsconfig in "${ROOT}"/apps/*/tsconfig.json "${ROOT}"/packages/*/tsconfig.json; do
	[[ -f "${tsconfig}" ]] || continue
	workspace="$(dirname "${tsconfig}")"
	ts_workspaces=$((ts_workspaces + 1))
	grep -qE '"typecheck"[[:space:]]*:' "${workspace}/package.json" ||
		untypechecked="${untypechecked} ${workspace#"${ROOT}/"}"
done

if [[ -n "${untypechecked}" ]]; then
	fail "every workspace with a tsconfig.json declares a typecheck script" \
		"missing from:${untypechecked}"
else
	pass "every workspace with a tsconfig.json declares a typecheck script"
fi

# With no tsconfig found, the loop never runs and the check above passes while
# asserting nothing.
if (( ts_workspaces >= 14 )); then
	pass "TypeScript workspaces are actually being found (${ts_workspaces})"
else
	fail "TypeScript workspaces are actually being found" \
		"found ${ts_workspaces}, expected at least 14 - the glob is broken"
fi

echo
if (( failures > 0 )); then
	echo "source-guards.test.sh: ${failures} of ${tests} tests failed"
	exit 1
fi

echo "source-guards.test.sh: all ${tests} tests passed"
