import { sql } from "drizzle-orm";
import {
	foreignKey,
	index,
	integer,
	primaryKey,
	sqliteTable,
	text,
	uniqueIndex,
} from "drizzle-orm/sqlite-core";

/**
 * Users.
 *
 * email_verified holds an ISO 8601 timestamp, or null when unverified. A
 * boolean would record only whether, never when, and the API's own response
 * type (apps/api/src/types/responses.ts) already declares string | null.
 */
export const users = sqliteTable(
	"users",
	{
		id: text("id").primaryKey(),
		// Uniqueness is declared once, as a named index below. Adding .unique()
		// here as well would make drizzle emit both a UNIQUE constraint and a
		// separate unique index for the same column.
		email: text("email").notNull(),
		password_hash: text("password_hash").notNull(),
		name: text("name"),
		email_verified: text("email_verified"),
		/**
		 * When this account was anonymized, or NULL for a live account.
		 *
		 * Account deletion keeps the row only when an org lesson needs it as an
		 * anchor - `lessons.user_id` is notNull, and `transitionLesson` writes
		 * to this user's own `lesson_feed`, so a lesson cannot outlive its
		 * author without one. Identity and credentials are stripped; this
		 * column is what says so.
		 *
		 * Two readers depend on it. Attribution distinguishes a departed author
		 * from a member who never set a name, which would otherwise render
		 * identically. And a second deletion attempt answers "already gone"
		 * from this rather than by matching an email against a pattern.
		 */
		anonymized_at: text("anonymized_at"),
		created_at: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
		updated_at: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
	},
	(table) => ({
		emailIdx: uniqueIndex("users_email_idx").on(table.email),
		createdAtIdx: index("users_created_at_idx").on(table.created_at),
	}),
);

/**
 * Sessions - refresh tokens, stored hashed.
 *
 * The column is token_hash rather than token because that is what it holds;
 * apps/api SHA-256s the raw token before writing. UNIQUE is deliberate: two
 * sessions sharing a token hash is a defect, and production had lost this
 * constraint.
 */
export const sessions = sqliteTable(
	"sessions",
	{
		id: text("id").primaryKey(),
		user_id: text("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		token_hash: text("token_hash").notNull(),
		expires_at: text("expires_at").notNull(),
		created_at: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
	},
	(table) => ({
		tokenHashIdx: uniqueIndex("sessions_token_hash_idx").on(table.token_hash),
		userIdIdx: index("sessions_user_id_idx").on(table.user_id),
		expiresAtIdx: index("sessions_expires_at_idx").on(table.expires_at),
	}),
);

/**
 * Verification tokens for email verification and password reset.
 *
 * One table with a type discriminator rather than two tables, because the two
 * flows have identical shapes. email_change_tokens will be its own table when
 * that feature lands, since it carries a new_email column these do not.
 *
 * The column holds a SHA-256 of the token, never the token itself, which is why
 * it is named token_hash and matches sessions. A password-reset token is a
 * bearer credential: whoever holds one can take an account over without knowing
 * the password, so a database read should not hand out working reset links.
 * This was `token` in plaintext until the flows were built; nothing had ever
 * written to the table, so the rename cost nothing and the alternative was
 * storing a hash in a column that said otherwise.
 */
export const verification_tokens = sqliteTable(
	"verification_tokens",
	{
		id: text("id").primaryKey(),
		user_id: text("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		token_hash: text("token_hash").notNull(),
		type: text("type").notNull(),
		expires_at: text("expires_at").notNull(),
		created_at: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
	},
	(table) => ({
		tokenIdx: uniqueIndex("verification_tokens_token_idx").on(table.token_hash),
		userIdIdx: index("verification_tokens_user_id_idx").on(table.user_id),
		typeIdx: index("verification_tokens_type_idx").on(table.type),
		expiresAtIdx: index("verification_tokens_expires_at_idx").on(
			table.expires_at,
		),
	}),
);

/**
 * Machine tokens - long-lived bearer credentials for non-browser clients.
 *
 * Deliberately not a row in `sessions`. The two look similar and behave
 * differently: a session is a short-lived access token with a rotating refresh,
 * obtained by posting a password, while a machine token is long-lived, never
 * rotates, and never sees a password. Sharing a table would mean every query on
 * it first has to establish which kind of row it holds, and
 * revokeAllSessionsForUserExcept would silently start reaching credentials it
 * was never written for.
 *
 * token_hash holds a SHA-256, matching sessions and verification_tokens. The
 * raw value is returned once at creation and never stored.
 *
 * revoked_at is nullable rather than the row being deleted, so a revoked
 * machine stays visible in the web app until its owner deletes it - a
 * revocation control nobody can act on because they cannot tell which row is
 * the stolen laptop is a control in name only. last_used_at is what makes that
 * identification possible.
 */
export const machine_tokens = sqliteTable(
	"machine_tokens",
	{
		id: text("id").primaryKey(),
		user_id: text("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		name: text("name").notNull(),
		token_hash: text("token_hash").notNull(),
		created_at: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
		last_used_at: text("last_used_at"),
		revoked_at: text("revoked_at"),
		/**
		 * When its owner deleted it from the Machines page. Null means it shows.
		 *
		 * A mark rather than a delete: session_summaries.machine_id cascades, so
		 * deleting this row would erase the machine's session history. Set only on
		 * a revoked row, so it never hides a working credential.
		 */
		removed_at: text("removed_at"),
		/**
		 * The org this token pushes to, or null for a private-only token.
		 *
		 * Set when the token is minted and never afterward, which is what makes
		 * D3 true: the server reads the org from the credential rather than
		 * from the request, so a client cannot name an org its holder does not
		 * belong to and a stolen token cannot be retargeted. The cost is one
		 * token per org, deliberately.
		 */
		org_id: text("org_id").references(() => orgs.id, {
			onDelete: "set null",
		}),
		/**
		 * The machine's reported plugin inventory, as the CLI's own JSON.
		 *
		 * A document rather than a `machine_plugins` table, for the reason the
		 * `lessons` table gives below: only fields the server filters or orders
		 * on earn a column. The server never reads inside this one - it stores
		 * what the machine sent and hands it back, so a later schema_version
		 * needs no migration here.
		 *
		 * What would justify normalizing is querying across machines - "which
		 * machines still run librarian 0.6.1" - which is drift detection, and
		 * deliberately out of scope. A column does not block that later.
		 */
		inventory: text("inventory"),
		/** When `inventory` was last replaced. Null means never reported, which
		 * is a different claim from an empty inventory and renders differently. */
		inventory_at: text("inventory_at"),
	},
	(table) => ({
		tokenHashIdx: uniqueIndex("machine_tokens_token_hash_idx").on(
			table.token_hash,
		),
		userIdIdx: index("machine_tokens_user_id_idx").on(table.user_id),
	}),
);

/**
 * Failed sign-in attempts, keyed by a hash of the submitted address.
 *
 * Not by user id, deliberately. A row exists whether or not the address has an
 * account, so the 429 the API answers at the threshold says nothing about which
 * addresses are real. Login returns an identical 401 for an unknown address and
 * a wrong password on purpose, and keying this table on a user would hand back
 * the enumeration oracle that identical text exists to deny.
 *
 * Hashed, so the table is never a harvestable list of attempted addresses.
 *
 * There is no `locked_until`: the cooldown is a function of `fails` and
 * `last_fail_at` (cooldownFor, apps/api/src/db/login-attempts.ts), and a stored
 * deadline would be a second source of truth for the same fact - one that a
 * change to the curve would silently leave behind.
 */
export const login_attempts = sqliteTable(
	"login_attempts",
	{
		key: text("key").primaryKey(),
		fails: integer("fails").notNull(),
		last_fail_at: text("last_fail_at").notNull(),
	},
	(table) => ({
		lastFailAtIdx: index("login_attempts_last_fail_at_idx").on(
			table.last_fail_at,
		),
	}),
);

/**
 * Mail sent per recipient, in fixed windows, for the mail cap (ONL-222).
 *
 * `key` is one of:
 * - `<kind>:<sha256 of the trimmed, lowercased address>`, an address's
 *   counter in the kind's own window;
 * - `<kind>-day:<sha256 of the address>`, its 24-hour counter (reset and
 *   verify);
 * - `inviter:<user id>`, one inviter's invites. Unhashed: an opaque id, not an
 *   address, and it may outlive a deleted account by up to the 2-day retention;
 * - `global:<kind>:<UTC date>`, a kind's pool for the day.
 * Addresses are hashed for the reason login_attempts is: the table must not be
 * a list of addresses.
 *
 * No deadline column, for the reason login_attempts has none: the limit and
 * the window length live in apps/api/src/db/mail-sends.ts, and a stored
 * deadline would be a second copy of them.
 */
export const mail_sends = sqliteTable(
	"mail_sends",
	{
		key: text("key").primaryKey(),
		window_start: text("window_start").notNull(),
		count: integer("count").notNull(),
	},
	(table) => ({
		windowStartIdx: index("mail_sends_window_start_idx").on(table.window_start),
	}),
);

/**
 * The hosted lesson pool - current state, one row per lesson.
 *
 * Only the fields the server filters or orders on are lifted into columns.
 * Everything else stays in `body` as the contract's own JSON, which makes this
 * version-tolerant by construction: a future schema_version stores without a
 * migration, because the server never reads the fields that changed.
 *
 * The server never matches applies_to. scope.versions holds comparator strings
 * like ">=4 <6", and deciding whether one matches vite@5.2.1 is a semver
 * comparison that D1 cannot do. Matching happens on the client against its
 * mirror, which leaves visibility as the only server-side filter.
 *
 * Note what is absent: there is no seq column here. See lesson_feed.
 */
export const lessons = sqliteTable(
	"lessons",
	{
		id: text("id").primaryKey(),
		user_id: text("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		visibility: text("visibility").notNull(),
		status: text("status").notNull(),
		schema_version: integer("schema_version").notNull(),
		body: text("body").notNull(),
		// Lifted out of `body` so the pool can be ordered by it. Immutable:
		// written once at ingest, never updated, so it cannot disagree with
		// the copy inside the JSON.
		//
		// The default is not a fallback anyone should rely on. SQLite refuses
		// ADD COLUMN ... NOT NULL without a non-NULL default - true even for
		// an empty table - so a default is the only way this column can be
		// added to a table that already exists. Ingest always writes a real
		// value; an empty string means a row was written between migration
		// 0004 committing and the API deploy that followed it (deploy.yml
		// migrates before it ships code), which is unreachable today because
		// no machine token exists in production and only a machine-
		// authenticated push writes lessons.
		promoted_at: text("promoted_at").notNull().default(""),
		// Lifted out of `body` because the blocklist filters on it. Same
		// reasoning as promoted_at above, and the same SQLite constraint: a
		// NOT NULL column added to an existing table needs a default, so the
		// migration backfills from the JSON it was lifted from.
		//
		// This is what public blocking acts on. See ZAuthorKey in
		// packages/lesson-contract/src/primitives.ts for why it is 128 bits:
		// a collision would block an innocent author alongside a bad actor.
		author_key: text("author_key").notNull().default(""),
		/**
		 * The org this lesson was shared with, or null.
		 *
		 * Earns a column under this table's own stated rule - only the fields
		 * the server filters or orders on are lifted out of `body` - because
		 * the read predicate filters on it.
		 *
		 * Stamped by the server from the push credential, never carried in the
		 * lesson contract. Set only on a row whose visibility is 'org': a
		 * private row with an org_id would be invisible to the org but would
		 * make it reachable by the org-retract path, which authorizes on this
		 * column.
		 *
		 * NULL is the fail-closed value. `org_id IN (...)` is never true for
		 * NULL, so an 'org' row that somehow lacks an org matches nothing for
		 * every reader including its author's org-mates.
		 */
		org_id: text("org_id").references(() => orgs.id, {
			onDelete: "set null",
		}),
		// Lifted out of `body` because the project filter narrows on it (ONL-209).
		// Immutable, like promoted_at. Nullable because SQLite needs a default
		// to add a NOT NULL column, and an empty default would claim a project.
		// A row written between the migration and the API deploy stays NULL.
		project_key: text("project_key"),
		created_at: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
		updated_at: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
	},
	(table) => ({
		userIdIdx: index("lessons_user_id_idx").on(table.user_id),
		userPromotedAtIdx: index("lessons_user_promoted_at_idx").on(
			table.user_id,
			table.promoted_at,
			table.id,
		),
		authorKeyIdx: index("lessons_author_key_idx").on(table.author_key),
		/**
		 * What lets the pool read reach rows instead of scanning for them.
		 *
		 * The browse predicate leads with a disjunction - `visibility =
		 * 'public' OR user_id = ?` - and SQLite will only rewrite an OR into a
		 * union of index scans when BOTH sides are indexed. `user_id` already
		 * was; `visibility` was not, so the planner fell back to `SCAN
		 * lessons`: every row of every account's lessons, read to answer one
		 * person's first page, plus a sort on top.
		 *
		 * Column order is the point. Leading with `visibility` is what makes
		 * the equality seekable, and carrying `promoted_at, id` after it
		 * matches the ORDER BY so the anonymous read - whose predicate is a
		 * bare `visibility = 'public'` with no union to merge - gets its rows
		 * already ordered. The authenticated read still sorts, because a union
		 * of two index scans is not ordered by promoted_at and no single index
		 * can fix that.
		 *
		 * apps/api/src/db/pool-query-plan.test.ts explains the real statement
		 * and fails if this stops being used.
		 */
		visibilityPromotedAtIdx: index("lessons_visibility_promoted_at_idx").on(
			table.visibility,
			table.promoted_at,
			table.id,
		),
		visibilityOrgPromotedAtIdx: index(
			"lessons_visibility_org_promoted_at_idx",
		).on(table.visibility, table.org_id, table.promoted_at, table.id),
		projectKeyIdx: index("lessons_project_key_idx").on(
			table.project_key,
			table.promoted_at,
			table.id,
		),
	}),
);

/**
 * One row per distinct entry of a lesson's `applies_to.stack`, so the stack
 * filter can narrow in SQL (ONL-14).
 *
 * A table rather than a column because stack is a list, and the rule above
 * still holds: only what the server filters on is lifted out of `body`.
 * Derived, and written once - in the same batch as the lesson, by
 * createLessonsWithFeed - because `applies_to` never changes after ingest.
 *
 * The primary key leads with lesson_id because that is the direction the
 * filter's EXISTS seeks: the pool read walks lessons in promoted_at order and
 * asks of each whether it has one of these stacks. Distinct because the
 * contract allows `["vite", "vite"]` and the key does not.
 */
export const lesson_stacks = sqliteTable(
	"lesson_stacks",
	{
		lesson_id: text("lesson_id")
			.notNull()
			.references(() => lessons.id, { onDelete: "cascade" }),
		stack: text("stack").notNull(),
	},
	(table) => ({
		pk: primaryKey({ columns: [table.lesson_id, table.stack] }),
	}),
);

/**
 * The delta feed - append-only, never updated.
 *
 * This exists because a dense sequence and mutable row positions are
 * incompatible. Putting seq on `lessons` and bumping it so mirrors notice a
 * retraction vacates the lesson's old position, and the client's contiguity
 * check then sees a hole and correctly reports corruption - so the mechanism
 * that exists to catch lost lessons would fire on every legitimate status
 * change. Rows here never move, so the sequence has no holes.
 *
 * seq is dense PER USER, not globally. A global counter would leave each user's
 * own stream full of gaps wherever any other user wrote, which makes the
 * contiguity check fire constantly and mean nothing.
 *
 * UNIQUE(user_id, seq) is what makes the counter correct: two racing pushes
 * that both compute the same next value collide, and the loser retries.
 * Correctness therefore rests on a declared constraint rather than on D1
 * committing in seq order.
 *
 * This is NOT an event log. Current state is a plain row in `lessons`, read
 * directly; this table carries ordering only.
 */
export const lesson_feed = sqliteTable(
	"lesson_feed",
	{
		seq: integer("seq").notNull(),
		user_id: text("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		lesson_id: text("lesson_id")
			.notNull()
			.references(() => lessons.id, { onDelete: "cascade" }),
		kind: text("kind").notNull(),
		at: text("at").notNull().default(sql`CURRENT_TIMESTAMP`),
	},
	(table) => ({
		userSeqIdx: uniqueIndex("lesson_feed_user_seq_idx").on(
			table.user_id,
			table.seq,
		),
		lessonIdIdx: index("lesson_feed_lesson_id_idx").on(table.lesson_id),
	}),
);

/**
 * A user's own triggers on a pool lesson - when the lesson should surface for
 * them, in words they chose.
 *
 * Personal, so keyed to user_id as well as lesson_id. For now a user can put
 * triggers only on lessons they wrote; the user key is there so sharing can
 * come later without reshaping the table. Triggers live beside the lesson
 * rather than on it because a lesson's content is immutable once published,
 * and a trigger is something its reader edits.
 *
 * A retired trigger keeps its row (status), so a showing recorded against it
 * still resolves to the pattern that fired. `revision` counts edits to the
 * pattern for the same reason. `author` is who wrote it, the user or an agent
 * on their behalf.
 */
export const lesson_triggers = sqliteTable(
	"lesson_triggers",
	{
		id: text("id").primaryKey(),
		user_id: text("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		lesson_id: text("lesson_id")
			.notNull()
			.references(() => lessons.id, { onDelete: "cascade" }),
		kind: text("kind").notNull(),
		pattern: text("pattern").notNull(),
		timing: text("timing").notNull(),
		status: text("status").notNull(),
		author: text("author").notNull(),
		revision: integer("revision").notNull(),
		created_at: text("created_at").notNull(),
		updated_at: text("updated_at").notNull(),
	},
	(table) => ({
		userIdx: index("lesson_triggers_user_idx").on(table.user_id),
		lessonStatusIdx: index("lesson_triggers_lesson_status_idx").on(
			table.lesson_id,
			table.status,
		),
	}),
);

/**
 * Author keys whose lessons are served to nobody.
 *
 * Keyed on author_key rather than user_id because author_key is what the
 * contract says blocking acts on, and it is derived per visibility scope - so
 * blocking a public-scope key does not reach the same person's org-scope
 * lessons, which is the unlinkability the contract promises.
 */
export const lesson_author_blocks = sqliteTable("lesson_author_blocks", {
	author_key: text("author_key").primaryKey(),
	reason: text("reason").notNull(),
	// The operator who acted, so a block is attributable.
	blocked_by: text("blocked_by").notNull(),
	blocked_at: text("blocked_at").notNull().default(sql`CURRENT_TIMESTAMP`),
});

/**
 * One row per agent session worth showing, per machine.
 *
 * Keyed on (machine_id, session_id) rather than an id of its own, because the
 * CLI reports the same session again as it grows: a session still running gets
 * a null `ended_at` and is upserted on the next sync rather than duplicated.
 * That is what lets the client keep no high-water mark at all - there is no
 * local state to corrupt, and a wiped cli.json re-reports rather than orphaning
 * history.
 *
 * `counts_by_prefix`, `counts_by_type`, `counts_by_project` and `plugins` are
 * JSON text. D1 has no JSON column type, and the alternative - a row per
 * prefix per session - would multiply a feed that is already the largest thing
 * a machine reports.
 *
 * `counts_by_project` is a map for a measured reason, not for symmetry with
 * `counts_by_prefix`: 17.4% of sessions touch more than one repository, so a
 * scalar project column would be silently wrong for a sixth of them. A row per
 * (session, project) was the other candidate and was rejected because it
 * changes this table's primary key and leaves session-level fields like
 * `prompts` and `compactions` with no non-arbitrary way to split.
 *
 * Nothing here derives from an event's payload. See the design: the summarizer
 * never reads one.
 */
export const session_summaries = sqliteTable(
	"session_summaries",
	{
		user_id: text("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		machine_id: text("machine_id")
			.notNull()
			.references(() => machine_tokens.id, { onDelete: "cascade" }),
		session_id: text("session_id").notNull(),
		started_at: text("started_at").notNull(),
		/** Null while the session is still running. */
		ended_at: text("ended_at"),
		event_count: integer("event_count").notNull(),
		/** JSON object: prefix -> count. */
		counts_by_prefix: text("counts_by_prefix").notNull(),
		/**
		 * JSON object: full event type -> count (ONL-128).
		 *
		 * What `counts_by_prefix` cannot say: whether a plugin that ran did
		 * anything. Defaulted to an empty object for the reason
		 * `counts_by_project` is - rows from before the column read back as
		 * "no types recorded", and are not backfilled.
		 */
		counts_by_type: text("counts_by_type").notNull().default("{}"),
		/**
		 * JSON object: project key -> `{ basis, event_count }`.
		 *
		 * Defaulted to an empty object rather than left nullable, so the rows
		 * written before this column existed read back as "no project was
		 * attributable" - which is exactly what they mean - instead of forcing
		 * every consumer to handle a second kind of nothing. Those rows are
		 * never backfilled: the dimension did not exist when they were
		 * summarized, and the only local source that could approximate one
		 * covers a biased 9% of history.
		 */
		counts_by_project: text("counts_by_project").notNull().default("{}"),
		/** JSON array of plugin names. */
		plugins: text("plugins").notNull(),
		prompts: integer("prompts").notNull().default(0),
		compactions: integer("compactions").notNull().default(0),
		/**
		 * 1 when another session or a script started this one, 0 when a person
		 * did, null when nobody knows (ONL-221). Derived on the machine from
		 * session.start's parent_session_id and attended, which never leave it.
		 *
		 * Nullable rather than defaulted to 0: every row written before this
		 * column, and every session whose start the CLI did not read, is
		 * unknown, and 0 would claim a person sat down for each of them.
		 */
		subordinate: integer("subordinate"),
		/**
		 * JSON object: plugin -> the versions of it that sent events in this
		 * session, sorted (ONL-331). Usually one; two when it was upgraded
		 * mid-session.
		 *
		 * Nullable rather than defaulted to "{}", the same call as `subordinate`:
		 * a CLI older than this column recorded nothing, which is not "recorded,
		 * and there were none". The plugin pages count a null row's sessions as
		 * an unknown version.
		 */
		plugin_versions: text("plugin_versions"),
		/**
		 * A one-line title from the session's first prompt, at most 80
		 * characters (ONL-340). Derived and scrubbed on the machine, and only
		 * after `onlooker session-titles on`; the API checks it again.
		 *
		 * Null for every session without one: titles off, a CLI older than
		 * this column, or a first prompt with nothing left after scrubbing.
		 * Returned only to the account that owns the session.
		 */
		title: text("title"),
		reported_at: text("reported_at").notNull().default(sql`CURRENT_TIMESTAMP`),
	},
	(table) => ({
		pk: primaryKey({ columns: [table.machine_id, table.session_id] }),
		// The feed's only query: this user's sessions, newest first.
		userStartedIdx: index("session_summaries_user_started_idx").on(
			table.user_id,
			table.started_at,
		),
	}),
);

/**
 * One row per project a session touched, so a project can be found without
 * reading JSON.
 *
 * counts_by_project stays the session's own record; this is its index, written
 * in the same batch by putSessionSummaries and replaced whole on each sync,
 * because a session's keys and counts both change while it runs. Cascades from
 * the summary, so pruning and account deletion need nothing of their own.
 *
 * Rows that predate counts_by_project have no keys and so no rows here, which
 * is what "no project was attributable" already means.
 */
export const session_projects = sqliteTable(
	"session_projects",
	{
		user_id: text("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		machine_id: text("machine_id").notNull(),
		session_id: text("session_id").notNull(),
		/** The 12-hex key, as counts_by_project carries it. */
		project_key: text("project_key").notNull(),
		/** 'remote' or 'root'. See ProjectCount in apps/api. */
		basis: text("basis").notNull(),
		event_count: integer("event_count").notNull(),
	},
	(table) => ({
		// Declared in name order because that is the order drizzle-kit writes a
		// composite key into the migration, and the drift test compares the
		// position of each column.
		pk: primaryKey({
			columns: [table.machine_id, table.project_key, table.session_id],
		}),
		sessionFk: foreignKey({
			columns: [table.machine_id, table.session_id],
			foreignColumns: [
				session_summaries.machine_id,
				session_summaries.session_id,
			],
		}).onDelete("cascade"),
		// The primary key leads with machine_id and then project_key, so it
		// cannot serve a lookup by (machine_id, session_id). Both the sync's
		// DELETE in putSessionSummaries and the cascade from session_summaries
		// make that lookup, and without this each would scan every row the
		// machine has.
		sessionIdx: index("session_projects_session_idx").on(
			table.machine_id,
			table.session_id,
		),
		// /api/projects, and PR 2's filter: this user's rows for a key.
		userKeyIdx: index("session_projects_user_key_idx").on(
			table.user_id,
			table.project_key,
		),
	}),
);

/**
 * A session's token counts, one row per (model, variant) it used (ONL-343).
 *
 * Counts only, never dollars: cost is applied when read, from the price table
 * in apps/api/src/pricing.ts, so correcting a price corrects history. Sent
 * only after `onlooker usage on`, and read on the machine from Claude Code's
 * transcript; nothing of a prompt or a reply reaches this table.
 *
 * `variant` is what made one request cost differently from another of the same
 * model - fast mode, a prompt over 100,000 tokens, US-only inference - as a
 * `+`-joined set, or '' for none. See
 * docs/superpowers/specs/2026-12-12-estimated-spend-design.md.
 *
 * A table rather than a JSON column on the summary, because the Spend page
 * sums these by day, repository, model and session, and a table lets D1 do
 * that. Replaced whole on each report, like session_projects, and cascades
 * from the summary. A session with no rows has no usage on record, which is
 * not the same as zero, and is never shown as $0.
 */
export const session_usage = sqliteTable(
	"session_usage",
	{
		user_id: text("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		machine_id: text("machine_id").notNull(),
		session_id: text("session_id").notNull(),
		model: text("model").notNull(),
		variant: text("variant").notNull().default(""),
		input: integer("input").notNull().default(0),
		cache_write_5m: integer("cache_write_5m").notNull().default(0),
		cache_write_1h: integer("cache_write_1h").notNull().default(0),
		cache_read: integer("cache_read").notNull().default(0),
		output: integer("output").notNull().default(0),
	},
	(table) => ({
		// Name order, for the reason session_projects gives.
		pk: primaryKey({
			columns: [table.machine_id, table.model, table.session_id, table.variant],
		}),
		sessionFk: foreignKey({
			columns: [table.machine_id, table.session_id],
			foreignColumns: [
				session_summaries.machine_id,
				session_summaries.session_id,
			],
		}).onDelete("cascade"),
		// The primary key can't serve a lookup by (machine_id, session_id),
		// which the report's DELETE, the cascade and every read by session make.
		sessionIdx: index("session_usage_session_idx").on(
			table.machine_id,
			table.session_id,
		),
	}),
);

/**
 * How many times a session called each tool, and how many of those failed
 * (ONL-355). Names and counts only: never a tool's input, output, error text,
 * path or command line. Replaced whole on each report and cascades from the
 * summary, like session_usage. A session with no rows has no tool data on
 * record, which is not the same as no calls.
 */
export const session_tools = sqliteTable(
	"session_tools",
	{
		user_id: text("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		machine_id: text("machine_id").notNull(),
		session_id: text("session_id").notNull(),
		/** A tool's name, or "(other)" for the ones past the per-session cap. */
		tool: text("tool").notNull(),
		calls: integer("calls").notNull(),
		failed: integer("failed").notNull(),
	},
	(table) => ({
		// Name order, for the reason session_projects gives.
		pk: primaryKey({
			columns: [table.machine_id, table.session_id, table.tool],
		}),
		sessionFk: foreignKey({
			columns: [table.machine_id, table.session_id],
			foreignColumns: [
				session_summaries.machine_id,
				session_summaries.session_id,
			],
		}).onDelete("cascade"),
		// The primary key leads with machine_id and session_id, but the report's
		// DELETE and every read by session are served by this one explicitly, as
		// for session_usage.
		sessionIdx: index("session_tools_session_idx").on(
			table.machine_id,
			table.session_id,
		),
	}),
);

/**
 * The calls that follow a failure of the same tool and input (ONL-355): a
 * failing call, or the first pass after a failing run, with when it happened.
 * `fingerprint` is a keyed hash of the call's input made on the machine, so two
 * marks can be compared and the input cannot be read back. `program` is a Bash
 * command's first word, from an allowlist, and null for every other tool.
 * `seq` is the mark's place in the report. Replaced whole, cascades.
 */
export const session_tool_marks = sqliteTable(
	"session_tool_marks",
	{
		user_id: text("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		machine_id: text("machine_id").notNull(),
		session_id: text("session_id").notNull(),
		seq: integer("seq").notNull(),
		at: text("at").notNull(),
		tool: text("tool").notNull(),
		program: text("program"),
		fingerprint: text("fingerprint").notNull(),
		/** 1 for a failing call, 0 for a pass. */
		failed: integer("failed").notNull(),
	},
	(table) => ({
		// Name order, for the reason session_projects gives.
		pk: primaryKey({
			columns: [table.machine_id, table.seq, table.session_id],
		}),
		sessionFk: foreignKey({
			columns: [table.machine_id, table.session_id],
			foreignColumns: [
				session_summaries.machine_id,
				session_summaries.session_id,
			],
		}).onDelete("cascade"),
		sessionIdx: index("session_tool_marks_session_idx").on(
			table.machine_id,
			table.session_id,
		),
	}),
);

/** One bucket's count of runs; see BUCKET_UPPER_MS in @onlooker/plugin-health. */
const bucket = (name: string) => integer(name).notNull().default(0);

/**
 * How long a session's plugin runs took (ONL-368), as counts per run kind:
 * never a duration list, a command, a path or an output. Sent only after
 * `onlooker plugin-timing on`. Replaced whole on each report and cascades
 * from the summary, like session_tools. No rows means no timing on record,
 * which is shown as a dash, never as 0.
 *
 * `kind` is the run's event type (`historian.retrieval.complete`); the plugin
 * is its first segment. `outcome` is `ok` or `failed` for timed runs, and
 * `skipped` or `dropped` for runs counted without a duration, which use
 * `runs` alone. No `failed` row is written yet: no failed run reports a
 * duration (ONL-369). `b0`..`b13` are the bucket counts, columns rather than
 * a document so a read can sum them in SQL.
 */
export const session_plugin_timing = sqliteTable(
	"session_plugin_timing",
	{
		user_id: text("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		machine_id: text("machine_id").notNull(),
		session_id: text("session_id").notNull(),
		kind: text("kind").notNull(),
		outcome: text("outcome").notNull(),
		runs: integer("runs").notNull(),
		sum_ms: integer("sum_ms").notNull().default(0),
		/** Null on skipped and dropped rows, which have no duration. */
		min_ms: integer("min_ms"),
		max_ms: integer("max_ms"),
		b0: bucket("b0"),
		b1: bucket("b1"),
		b2: bucket("b2"),
		b3: bucket("b3"),
		b4: bucket("b4"),
		b5: bucket("b5"),
		b6: bucket("b6"),
		b7: bucket("b7"),
		b8: bucket("b8"),
		b9: bucket("b9"),
		b10: bucket("b10"),
		b11: bucket("b11"),
		b12: bucket("b12"),
		b13: bucket("b13"),
	},
	(table) => ({
		// Name order, for the reason session_projects gives.
		pk: primaryKey({
			columns: [table.kind, table.machine_id, table.outcome, table.session_id],
		}),
		sessionFk: foreignKey({
			columns: [table.machine_id, table.session_id],
			foreignColumns: [
				session_summaries.machine_id,
				session_summaries.session_id,
			],
		}).onDelete("cascade"),
		// The report's DELETE and every read by session, as for session_tools.
		sessionIdx: index("session_plugin_timing_session_idx").on(
			table.machine_id,
			table.session_id,
		),
	}),
);

/**
 * How tribunal and assayer judged a session's work (ONL-374), as one count
 * per metric: outcomes, score buckets in tenths, iteration totals, the gate
 * threshold in thousandths, block reasons and assayer's claim counts. Sent
 * only after `onlooker quality on`. Replaced whole on each report and
 * cascades from the summary, like session_plugin_timing.
 *
 * One generic table keyed by metric rather than one typed table per plugin:
 * `metric` is a name from QUALITY_METRICS in @onlooker/plugin-health, which
 * the API checks as an exact allowlist on the only write path, so typed
 * columns would be a fourth copy of that list, and a new plugin would need a
 * migration instead of a vocabulary entry. The cost is that the database
 * can't check one row against another (the score buckets fit within the
 * completions); the API's isValidQuality does that on write. Every value is a
 * positive integer, and no row carries text a person or a model wrote.
 */
export const session_quality = sqliteTable(
	"session_quality",
	{
		user_id: text("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		machine_id: text("machine_id").notNull(),
		session_id: text("session_id").notNull(),
		metric: text("metric").notNull(),
		value: integer("value").notNull(),
	},
	(table) => ({
		// Name order, for the reason session_projects gives.
		pk: primaryKey({
			columns: [table.machine_id, table.metric, table.session_id],
		}),
		sessionFk: foreignKey({
			columns: [table.machine_id, table.session_id],
			foreignColumns: [
				session_summaries.machine_id,
				session_summaries.session_id,
			],
		}).onDelete("cascade"),
		// The report's DELETE and the plugin page's read by session, as for
		// session_plugin_timing.
		sessionIdx: index("session_quality_session_idx").on(
			table.machine_id,
			table.session_id,
		),
	}),
);

/**
 * What plugins' own model calls used (ONL-376): calls and token counts per
 * session, plugin, purpose and model, read from onlooker.llm.* events on
 * the machine and sent only after `onlooker overhead on`. Replaced whole on
 * each report and cascades from the summary, like session_usage.
 *
 * Apart from session_usage by construction. Each call is a nested claude -p
 * that ran with hooks off, so its own session never reaches the event log
 * and its transcript is never read for usage; this is the only place its
 * tokens are. `plugin` and `purpose` are names from fixed lists in
 * @onlooker/plugin-health, or "(other)". `model` and `variant` are split as
 * in session_usage, so ../pricing.ts prices both the same way.
 *
 * Typed columns, not session_quality's metric rows: the Spend page sums the
 * five token categories grouped by plugin and purpose, which is
 * session_usage's shape. No row means no overhead on record, never zero.
 */
export const session_overhead = sqliteTable(
	"session_overhead",
	{
		user_id: text("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		machine_id: text("machine_id").notNull(),
		session_id: text("session_id").notNull(),
		plugin: text("plugin").notNull(),
		purpose: text("purpose").notNull(),
		model: text("model").notNull(),
		variant: text("variant").notNull().default(""),
		calls_ok: integer("calls_ok").notNull(),
		calls_failed: integer("calls_failed").notNull(),
		calls_timed_out: integer("calls_timed_out").notNull(),
		calls_skipped: integer("calls_skipped").notNull(),
		/** Calls that ran and reported no token counts; their tokens aren't here. */
		unmeasured: integer("unmeasured").notNull(),
		input: integer("input").notNull().default(0),
		cache_write_5m: integer("cache_write_5m").notNull().default(0),
		cache_write_1h: integer("cache_write_1h").notNull().default(0),
		cache_read: integer("cache_read").notNull().default(0),
		output: integer("output").notNull().default(0),
	},
	(table) => ({
		// Name order, for the reason session_projects gives.
		pk: primaryKey({
			columns: [
				table.machine_id,
				table.model,
				table.plugin,
				table.purpose,
				table.session_id,
				table.variant,
			],
		}),
		sessionFk: foreignKey({
			columns: [table.machine_id, table.session_id],
			foreignColumns: [
				session_summaries.machine_id,
				session_summaries.session_id,
			],
		}).onDelete("cascade"),
		// The report's DELETE and the Spend page's read by session, as for
		// session_usage.
		sessionIdx: index("session_overhead_session_idx").on(
			table.machine_id,
			table.session_id,
		),
	}),
);

/**
 * How full a session's context got (ONL-380), read from Claude Code's main
 * transcript on the machine and sent only after `onlooker context on`. One
 * row per session at most, replaced whole on each report and cascading from
 * the summary, like session_git. No row means no context on record, never 0.
 *
 * `b0`..`b8` count requests by context size, under the edges in
 * @onlooker/plugin-health's CONTEXT_BUCKET_UPPER, columns rather than a
 * document so a read can sum them in SQL, as session_plugin_timing's are.
 * Every value is a number; no prompt, reply or summary is stored.
 */
export const session_context = sqliteTable(
	"session_context",
	{
		user_id: text("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		machine_id: text("machine_id").notNull(),
		session_id: text("session_id").notNull(),
		requests: integer("requests").notNull(),
		dropped: integer("dropped").notNull().default(0),
		peak_tokens: integer("peak_tokens").notNull(),
		/** Null when the session never compacted. */
		prompts_before_first_compaction: integer("prompts_before_first_compaction"),
		/** Every compaction, including any past the ones session_compactions lists. */
		compactions_total: integer("compactions_total").notNull().default(0),
		b0: bucket("b0"),
		b1: bucket("b1"),
		b2: bucket("b2"),
		b3: bucket("b3"),
		b4: bucket("b4"),
		b5: bucket("b5"),
		b6: bucket("b6"),
		b7: bucket("b7"),
		b8: bucket("b8"),
	},
	(table) => ({
		pk: primaryKey({ columns: [table.machine_id, table.session_id] }),
		sessionFk: foreignKey({
			columns: [table.machine_id, table.session_id],
			foreignColumns: [
				session_summaries.machine_id,
				session_summaries.session_id,
			],
		}).onDelete("cascade"),
	}),
);

/**
 * Each of a session's compactions, in order (ONL-380), from the same
 * transcript and switch as session_context, and written and cleared with it.
 * `seq` is its place in the session, from 0. `trigger` is auto, manual or
 * other; a size or time Claude Code wrote out of range is null.
 */
export const session_compactions = sqliteTable(
	"session_compactions",
	{
		user_id: text("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		machine_id: text("machine_id").notNull(),
		session_id: text("session_id").notNull(),
		seq: integer("seq").notNull(),
		trigger: text("trigger").notNull(),
		pre_tokens: integer("pre_tokens"),
		post_tokens: integer("post_tokens"),
		duration_ms: integer("duration_ms"),
	},
	(table) => ({
		// Name order, for the reason session_projects gives.
		pk: primaryKey({
			columns: [table.machine_id, table.seq, table.session_id],
		}),
		sessionFk: foreignKey({
			columns: [table.machine_id, table.session_id],
			foreignColumns: [
				session_summaries.machine_id,
				session_summaries.session_id,
			],
		}).onDelete("cascade"),
		// The report's DELETE and every read by session, as for session_tools.
		sessionIdx: index("session_compactions_session_idx").on(
			table.machine_id,
			table.session_id,
		),
	}),
);

/**
 * Which kinds of subagent a session ran and how long they took (ONL-382),
 * read from Claude Code's subagent meta files and transcripts on the machine
 * and sent only after `onlooker subagents on`. One row per session and
 * agent, replaced whole on each report and cascading from the summary, like
 * session_plugin_timing.
 *
 * `agent` is a name from @onlooker/plugin-health's SUBAGENT_AGENTS or
 * "(other)". A run with no meta file is in `runs` but in neither `finished`
 * nor `unfinished`. `timed_runs` and the buckets count the finished runs
 * that had a time, under timing's edges; `min_ms` and `max_ms` are null when
 * none did. No description, prompt or reply is stored.
 */
export const session_subagents = sqliteTable(
	"session_subagents",
	{
		user_id: text("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		machine_id: text("machine_id").notNull(),
		session_id: text("session_id").notNull(),
		agent: text("agent").notNull(),
		runs: integer("runs").notNull(),
		finished: integer("finished").notNull(),
		unfinished: integer("unfinished").notNull(),
		timed_runs: integer("timed_runs").notNull().default(0),
		sum_ms: integer("sum_ms").notNull().default(0),
		min_ms: integer("min_ms"),
		max_ms: integer("max_ms"),
		b0: bucket("b0"),
		b1: bucket("b1"),
		b2: bucket("b2"),
		b3: bucket("b3"),
		b4: bucket("b4"),
		b5: bucket("b5"),
		b6: bucket("b6"),
		b7: bucket("b7"),
		b8: bucket("b8"),
		b9: bucket("b9"),
		b10: bucket("b10"),
		b11: bucket("b11"),
		b12: bucket("b12"),
		b13: bucket("b13"),
	},
	(table) => ({
		// Name order, for the reason session_projects gives.
		pk: primaryKey({
			columns: [table.agent, table.machine_id, table.session_id],
		}),
		sessionFk: foreignKey({
			columns: [table.machine_id, table.session_id],
			foreignColumns: [
				session_summaries.machine_id,
				session_summaries.session_id,
			],
		}).onDelete("cascade"),
		// The report's DELETE and every read by session, as for session_tools.
		sessionIdx: index("session_subagents_session_idx").on(
			table.machine_id,
			table.session_id,
		),
	}),
);

/**
 * What each kind of subagent used (ONL-382), per model, from the same files
 * and switch as session_subagents, and written and cleared with it. Split
 * into `model` and `variant` as in session_usage, so ../pricing.ts prices it
 * the same way. These tokens are already in session_usage: a breakdown of a
 * session's spend, never added to it.
 */
export const session_subagent_usage = sqliteTable(
	"session_subagent_usage",
	{
		user_id: text("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		machine_id: text("machine_id").notNull(),
		session_id: text("session_id").notNull(),
		agent: text("agent").notNull(),
		model: text("model").notNull(),
		variant: text("variant").notNull().default(""),
		input: integer("input").notNull().default(0),
		cache_write_5m: integer("cache_write_5m").notNull().default(0),
		cache_write_1h: integer("cache_write_1h").notNull().default(0),
		cache_read: integer("cache_read").notNull().default(0),
		output: integer("output").notNull().default(0),
	},
	(table) => ({
		// Name order, for the reason session_projects gives.
		pk: primaryKey({
			columns: [
				table.agent,
				table.machine_id,
				table.model,
				table.session_id,
				table.variant,
			],
		}),
		sessionFk: foreignKey({
			columns: [table.machine_id, table.session_id],
			foreignColumns: [
				session_summaries.machine_id,
				session_summaries.session_id,
			],
		}).onDelete("cascade"),
		// The report's DELETE and the Spend page's read by session, as for
		// session_usage.
		sessionIdx: index("session_subagent_usage_session_idx").on(
			table.machine_id,
			table.session_id,
		),
	}),
);

/**
 * The branch a session ended on and its commit counts (ONL-360), worked out
 * on the machine from the repository's reflog and sent only after `onlooker
 * git-context on`. One row per session at most, cascading from the summary
 * like session_usage. No row means no git data, which is never shown as 0.
 *
 * `project_key` and `basis` are the session's own repository, the one its
 * session.start named; a session can touch several. `branch` is nullable for
 * a counts-only setting to come. `head` is the end commit's first 12 hex,
 * kept only to match a merge and never read out to a browser. Nothing else
 * from git is stored: no paths, messages, authors, remotes or diffs.
 */
export const session_git = sqliteTable(
	"session_git",
	{
		user_id: text("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		machine_id: text("machine_id").notNull(),
		session_id: text("session_id").notNull(),
		project_key: text("project_key").notNull(),
		basis: text("basis").notNull(),
		branch: text("branch"),
		/** Null when the session's own commits couldn't be told apart. */
		commits_during: integer("commits_during"),
		ahead_of_default: integer("ahead_of_default"),
		head: text("head"),
	},
	(table) => ({
		pk: primaryKey({ columns: [table.machine_id, table.session_id] }),
		sessionFk: foreignKey({
			columns: [table.machine_id, table.session_id],
			foreignColumns: [
				session_summaries.machine_id,
				session_summaries.session_id,
			],
		}).onDelete("cascade"),
		// The timeline and "every session on this branch" read by these.
		branchIdx: index("session_git_branch_idx").on(
			table.user_id,
			table.project_key,
			table.branch,
		),
	}),
);

/**
 * Whether a branch had reached the default branch, as one machine last saw
 * it (ONL-360). A verdict, kept apart from the sessions' facts: it can change,
 * so it carries when it was checked. One row per machine, project and branch;
 * when machines disagree, a reader takes the newest "merged", else the newest
 * row. `state` is merged, open, deleted (gone and not found on main), unknown
 * or default (the default branch itself). Cascades with its machine, and is
 * pruned with the sessions, by `checked_at`.
 */
export const branch_status = sqliteTable(
	"branch_status",
	{
		user_id: text("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		machine_id: text("machine_id")
			.notNull()
			.references(() => machine_tokens.id, { onDelete: "cascade" }),
		project_key: text("project_key").notNull(),
		basis: text("basis").notNull(),
		branch: text("branch").notNull(),
		state: text("state").notNull(),
		merged_at: text("merged_at"),
		checked_at: text("checked_at").notNull(),
	},
	(table) => ({
		// Name order, for the reason session_projects gives.
		//
		// `basis` is not in the key. Two rows would clash only if one machine
		// reported the same 12-hex key under both bases: a remote key hashes an
		// origin URL and a root key a local path, so that takes a 48-bit hash
		// collision. Adding it would mean changing `putBranchStatuses`'s ON
		// CONFLICT target and the lookup index to match, for no case that
		// happens.
		pk: primaryKey({
			columns: [table.branch, table.machine_id, table.project_key],
		}),
		lookupIdx: index("branch_status_lookup_idx").on(
			table.user_id,
			table.project_key,
			table.branch,
		),
	}),
);

/**
 * A readable name for a project key (ONL-189).
 *
 * A key is an opaque hash, so this is the only place a repository's name can
 * exist server-side - and only because the user typed it. Nothing here is
 * derived from a path or an origin URL; that upload is ONL-197, opt-in, and
 * writes `source = 'cli'` beside the user's rows rather than over them.
 *
 * Scoped the way rollupProjects scopes the key itself: a `remote` key names
 * the same repository on every machine, so its label has no machine
 * (`machine_id = ''`); a `root` key hashes a local path, so its label belongs
 * to the machine that reported it.
 */
export const project_labels = sqliteTable(
	"project_labels",
	{
		user_id: text("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		/** The 12-hex key, as session_summaries.counts_by_project carries it. */
		project_key: text("project_key").notNull(),
		/**
		 * The machine a root key belongs to, or '' for a remote key.
		 *
		 * '' rather than NULL because SQLite treats every NULL in a primary key
		 * as distinct, which would let one remote key carry two labels. And no
		 * foreign key, because '' matches no machine_tokens row - so
		 * anonymizeUser deletes these rows itself.
		 */
		machine_id: text("machine_id").notNull().default(""),
		/** 'user' or 'cli' (ONL-197). The user's label wins. */
		source: text("source").notNull(),
		label: text("label").notNull(),
		/**
		 * The machine that last wrote a `cli` row, or '' for a user row
		 * (ONL-197). Not in the key: one remote key has one CLI label, owned by
		 * whichever machine wrote it last, and `DELETE /machine/project-labels`
		 * removes only the rows this machine owns.
		 */
		written_by: text("written_by").notNull().default(""),
		updated_at: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
	},
	(table) => ({
		// Declared in name order because that is the order drizzle-kit writes a
		// composite key in, whatever order it is given. expected-schema.ts is
		// generated from THIS order and verify-schema compares the positions,
		// so declaring it any other way fails the deploy after the migration
		// has already run - which is what ONL-199 was.
		pk: primaryKey({
			columns: [
				table.machine_id,
				table.project_key,
				table.source,
				table.user_id,
			],
		}),
		// The key leads with machine_id, so it cannot serve the one read: all
		// of a user's labels.
		userIdx: index("project_labels_user_idx").on(table.user_id),
	}),
);

/**
 * An organization - the unit a lesson can be shared with.
 *
 * Deliberately thin. `name` is all a member ever sees: there is no slug,
 * because nothing addresses an org by URL, and no settings column, because the
 * only tunable - the invite window - is environment configuration. See
 * docs/superpowers/specs/2026-10-04-org-visibility-tier-design.md.
 */
export const orgs = sqliteTable(
	"orgs",
	{
		id: text("id").primaryKey(),
		name: text("name").notNull(),
		created_at: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
		updated_at: text("updated_at").notNull().default(sql`CURRENT_TIMESTAMP`),
	},
	(table) => ({
		createdAtIdx: index("orgs_created_at_idx").on(table.created_at),
	}),
);

/**
 * Who belongs to an org, and with what authority.
 *
 * UNIQUE(org_id, user_id) is what makes membership a fact rather than a count:
 * two rows for the same pair would let one removal leave somebody still a
 * member, and the role read would depend on which row came back first.
 *
 * INDEX(user_id) is the read the visibility predicate will depend on in stage
 * 2 - resolving "which orgs is this caller in" happens on every authenticated
 * pool read, so it must not scan.
 *
 * `role` holds 'owner' or 'member'. Not an enum, because SQLite has none; the
 * values are validated at every boundary that writes them.
 */
export const org_memberships = sqliteTable(
	"org_memberships",
	{
		id: text("id").primaryKey(),
		org_id: text("org_id")
			.notNull()
			.references(() => orgs.id, { onDelete: "cascade" }),
		user_id: text("user_id")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		role: text("role").notNull(),
		created_at: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
	},
	(table) => ({
		orgUserIdx: uniqueIndex("org_memberships_org_user_idx").on(
			table.org_id,
			table.user_id,
		),
		userIdIdx: index("org_memberships_user_id_idx").on(table.user_id),
	}),
);

/**
 * A pending invitation to join an org.
 *
 * Its own table rather than a `verification_tokens` row, because that table is
 * keyed to a `user_id` and an invitee may have no account yet.
 *
 * `token_hash`, never the token: whoever holds the raw value can join an org,
 * so a read of this table must not produce working invitations. Same
 * discipline as `sessions` and `verification_tokens`.
 *
 * The token is NOT the whole credential. Accepting also requires a session
 * whose email matches `email`, so a forwarded or leaked link does nothing for
 * anyone but the addressee. See routes/orgs-invites.ts.
 *
 * `expires_at` is an ISO string, so expiry is compared in TypeScript rather
 * than SQL - the same reason db/queries.ts:180 gives, since a SQL comparison
 * here would be lexicographic.
 */
export const org_invites = sqliteTable(
	"org_invites",
	{
		id: text("id").primaryKey(),
		org_id: text("org_id")
			.notNull()
			.references(() => orgs.id, { onDelete: "cascade" }),
		email: text("email").notNull(),
		role: text("role").notNull(),
		token_hash: text("token_hash").notNull(),
		expires_at: text("expires_at").notNull(),
		invited_by: text("invited_by")
			.notNull()
			.references(() => users.id, { onDelete: "cascade" }),
		accepted_at: text("accepted_at"),
		created_at: text("created_at").notNull().default(sql`CURRENT_TIMESTAMP`),
	},
	(table) => ({
		tokenHashIdx: uniqueIndex("org_invites_token_hash_idx").on(
			table.token_hash,
		),
		orgEmailIdx: index("org_invites_org_email_idx").on(
			table.org_id,
			table.email,
		),
	}),
);

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;

export type Session = typeof sessions.$inferSelect;
export type NewSession = typeof sessions.$inferInsert;

export type VerificationToken = typeof verification_tokens.$inferSelect;
export type NewVerificationToken = typeof verification_tokens.$inferInsert;

export type MachineToken = typeof machine_tokens.$inferSelect;
export type NewMachineToken = typeof machine_tokens.$inferInsert;

export type Lesson = typeof lessons.$inferSelect;
export type NewLesson = typeof lessons.$inferInsert;
export type LessonFeedEntry = typeof lesson_feed.$inferSelect;
export type NewLessonFeedEntry = typeof lesson_feed.$inferInsert;
export type LessonTrigger = typeof lesson_triggers.$inferSelect;
export type NewLessonTrigger = typeof lesson_triggers.$inferInsert;

export type SessionSummary = typeof session_summaries.$inferSelect;
export type NewSessionSummary = typeof session_summaries.$inferInsert;

export type SessionProject = typeof session_projects.$inferSelect;
export type NewSessionProject = typeof session_projects.$inferInsert;

export type ProjectLabel = typeof project_labels.$inferSelect;
export type NewProjectLabel = typeof project_labels.$inferInsert;
