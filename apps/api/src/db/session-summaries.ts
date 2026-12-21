import type { D1Database } from "@cloudflare/workers-types";
import { session_projects, session_summaries } from "@onlooker/db";
import type {
	QualityCounts,
	SessionContext,
	SessionOverhead,
	SessionSubagents,
} from "@onlooker/plugin-health";
import { and, eq, sql } from "drizzle-orm";
import type { Cost, SessionUsage } from "../pricing.js";
import { client } from "./client.js";
import { BROWSE_MAX_LIMIT, InvalidCursorError } from "./lessons.js";
import { contextStatements, readSessionContext } from "./session-context.js";
import {
	type BranchSessions,
	type BranchStatusView,
	gitColumn,
	gitStatements,
	parseGit,
	pruneBranchStatuses,
	readBranchContext,
	type SessionGitInput,
	type SessionGitView,
} from "./session-git.js";
import { overheadStatements } from "./session-overhead.js";
import { qualityStatements } from "./session-quality.js";
import {
	readSessionSubagents,
	subagentsStatements,
} from "./session-subagents.js";
import { type SessionTimingInput, timingStatements } from "./session-timing.js";
import {
	readSessionTools,
	type SessionToolsInput,
	type SessionToolsView,
	toolsStatements,
} from "./session-tools.js";
import {
	parseUsage,
	usageColumn,
	usageStatements,
	withCost,
} from "./session-usage.js";

/**
 * One session summary as the route has validated it, ready to store.
 *
 * Mirrors session_summaries' columns minus the ones the caller supplies
 * separately: user_id and machine_id come from the verified token, never the
 * body (see handlePostSessions), and reported_at is this write's timestamp,
 * not the machine's.
 */
export interface SessionSummaryInput {
	session_id: string;
	started_at: string;
	/** Null while the session is still running. */
	ended_at: string | null;
	event_count: number;
	counts_by_prefix: Record<string, number>;
	/**
	 * Full event type -> count (ONL-128). Absent from every CLI older than
	 * this field, and stored as an empty map then. The route has already held
	 * each key to the registered-name pattern.
	 */
	counts_by_type?: Record<string, number>;
	/**
	 * Project key -> `{ basis, event_count }`, for the events of this session
	 * that were attributable to a repository. Empty when none were, which is
	 * every session reported by a CLI older than this column.
	 *
	 * Opaque keys only. A project key is a hash, never a path or a repo name,
	 * so no directory or repository name reaches the server by this route - the
	 * key -> display-name mapping is a separate, explicitly opt-in upload.
	 */
	counts_by_project: Record<string, ProjectCount>;
	plugins: string[];
	prompts: number;
	compactions: number;
	/**
	 * Whether another session or a script started this one (ONL-221). Absent
	 * from every CLI older than 2.16.0, and null when the CLI could not tell;
	 * both are stored as null, never as false.
	 */
	subordinate?: boolean | null;
	/**
	 * Plugin -> the versions of it that ran in this session (ONL-331). Absent
	 * from every CLI older than the field, and stored as null then; `{}` means
	 * the CLI looked and no event carried a version.
	 */
	plugin_versions?: Record<string, string[]>;
	/**
	 * A one-line title from the session's first prompt (ONL-340), already
	 * cleaned by the route. Absent leaves the stored title as it is, which is
	 * what every CLI older than the field, and one with titles off, sends.
	 * Null clears it. Unlike `subordinate`, null is a change here, not
	 * "unknown": the machine looked and there is no title to keep.
	 */
	title?: string | null;
	/**
	 * Token counts by model and variant (ONL-343), already validated by the
	 * route. Absent keeps what's stored, which is what every CLI older than
	 * the field, and one with usage off, sends. Null clears it, as for
	 * `title`.
	 */
	usage?: SessionUsage | null;
	/**
	 * Per-tool call counts and marks (ONL-355), already validated by the
	 * route. Absent keeps what's stored, null clears it, an object replaces
	 * it, as for `usage`.
	 */
	tools?: SessionToolsInput | null;
	/**
	 * The branch the session ended on and its commit counts (ONL-360),
	 * already validated by the route against this summary's own projects.
	 * Absent keeps what's stored, null clears it, an object replaces it.
	 */
	git?: SessionGitInput | null;
	/**
	 * How long the session's plugin runs took, as counts per run kind
	 * (ONL-368), already validated by the route. Absent keeps what's stored,
	 * null clears it, an object replaces it, as for `tools`.
	 */
	timing?: SessionTimingInput | null;
	/**
	 * How tribunal and assayer judged the session's work, as one count per
	 * metric (ONL-374), already validated by the route. Absent keeps what's
	 * stored, null clears it, an object replaces it, as for `timing`.
	 */
	quality?: QualityCounts | null;
	/**
	 * What plugins' own model calls used, by plugin, purpose and model
	 * (ONL-376), already validated by the route. Absent keeps what's stored,
	 * null clears it, an object replaces it, as for `quality`.
	 */
	overhead?: SessionOverhead | null;
	/**
	 * How full the context got and what each compaction kept (ONL-380),
	 * already validated by the route. Absent keeps what's stored, null clears
	 * it, an object replaces it, as for `overhead`.
	 */
	context?: SessionContext | null;
	/**
	 * Which kinds of subagent ran, how long and what they used (ONL-382),
	 * already validated by the route. Absent keeps what's stored, null
	 * clears it, an object replaces it, as for `context`.
	 */
	subagents?: SessionSubagents | null;
}

/** One repository's share of a session. Mirrors the CLI's own ProjectCount. */
export interface ProjectCount {
	/**
	 * `remote` keys are portable across machines; `root` keys are derived from
	 * a local path, so the same remote-less repo on two machines produces two
	 * different keys. Stored so a reader can aggregate confidently on the
	 * former and scope or flag the latter, rather than summing them blindly.
	 */
	basis: "remote" | "root";
	event_count: number;
}

/**
 * Store one machine's session summaries, upserting by (machine_id, session_id).
 *
 * A session reported twice - once still running, once ended - updates its one
 * row instead of creating a second. That is the whole reason the table is
 * keyed the way it is: see session_summaries in packages/db/src/schema.ts.
 *
 * One batch rather than one statement per session, for the same reason
 * rotateRefreshToken batches in queries.ts: it is one round trip to D1 instead
 * of N.
 *
 * Each summary also rewrites its session_projects rows in the same batch, so
 * the per-project index never disagrees with counts_by_project.
 */
export async function putSessionSummaries(
	db: D1Database,
	userId: string,
	machineId: string,
	summaries: SessionSummaryInput[],
): Promise<void> {
	if (summaries.length === 0) return;

	const reportedAt = new Date().toISOString();
	const drizzle = client(db);

	const statements = summaries.flatMap((summary) => {
		const row = {
			user_id: userId,
			machine_id: machineId,
			session_id: summary.session_id,
			started_at: summary.started_at,
			ended_at: summary.ended_at,
			event_count: summary.event_count,
			counts_by_prefix: JSON.stringify(summary.counts_by_prefix),
			// `?? {}` for the reason spelled out on counts_by_project below.
			counts_by_type: JSON.stringify(summary.counts_by_type ?? {}),
			// `?? {}` rather than relying on the column default: the default
			// only applies to an INSERT that omits the column, and this row
			// object names it explicitly, so an older CLI that posts no
			// counts_by_project would otherwise stringify `undefined` into
			// the literal text "undefined" and break every later JSON.parse.
			counts_by_project: JSON.stringify(summary.counts_by_project ?? {}),
			plugins: JSON.stringify(summary.plugins),
			prompts: summary.prompts,
			compactions: summary.compactions,
			// null for absent as well as null: see SessionSummaryInput.
			subordinate:
				typeof summary.subordinate === "boolean"
					? Number(summary.subordinate)
					: null,
			// null for absent, never "{}": see SessionSummaryInput.
			plugin_versions:
				summary.plugin_versions === undefined
					? null
					: JSON.stringify(summary.plugin_versions),
			title: summary.title ?? null,
			reported_at: reportedAt,
		};

		const upsert = drizzle
			.insert(session_summaries)
			.values(row)
			.onConflictDoUpdate({
				target: [session_summaries.machine_id, session_summaries.session_id],
				// The key columns (machine_id, session_id) are excluded on
				// purpose - they are the thing being matched on, not updated.
				set: {
					user_id: row.user_id,
					started_at: row.started_at,
					ended_at: row.ended_at,
					event_count: row.event_count,
					counts_by_prefix: row.counts_by_prefix,
					counts_by_type: row.counts_by_type,
					counts_by_project: row.counts_by_project,
					plugins: row.plugins,
					prompts: row.prompts,
					compactions: row.compactions,
					// A report that didn't see the session's start sends null.
					// That's "unknown here", not a change, so it keeps what's
					// stored; only a known value replaces one (ONL-303).
					subordinate: sql`COALESCE(excluded.subordinate, ${session_summaries.subordinate})`,
					// Same rule as subordinate: a report with no map keeps the
					// stored one, and a map replaces it.
					plugin_versions: sql`COALESCE(excluded.plugin_versions, ${session_summaries.plugin_versions})`,
					// Not COALESCE: null clears a title, so only an absent one
					// keeps what's stored, and that is decided here per row.
					...(summary.title === undefined ? {} : { title: row.title }),
					reported_at: row.reported_at,
				},
			});

		// Replaced whole rather than upserted: a key can drop out of a session
		// between syncs, and an upsert would leave it behind. After the summary,
		// because the foreign key needs it on a first report.
		const clear = drizzle
			.delete(session_projects)
			.where(
				and(
					eq(session_projects.machine_id, machineId),
					eq(session_projects.session_id, summary.session_id),
				),
			);
		// One insert per key rather than one multi-row insert: six parameters
		// a row would cross D1's 100 on a session touching seventeen projects.
		const inserts = Object.entries(summary.counts_by_project ?? {}).map(
			([project_key, count]) =>
				drizzle.insert(session_projects).values({
					user_id: userId,
					machine_id: machineId,
					session_id: summary.session_id,
					project_key,
					basis: count.basis,
					event_count: count.event_count,
				}),
		);

		return [
			upsert,
			clear,
			...inserts,
			// After the summary, for the same foreign key reason.
			...usageStatements(
				drizzle,
				userId,
				machineId,
				summary.session_id,
				summary.usage,
			),
			...toolsStatements(
				drizzle,
				userId,
				machineId,
				summary.session_id,
				summary.tools,
			),
			...gitStatements(
				drizzle,
				userId,
				machineId,
				summary.session_id,
				summary.git,
				summary.git
					? summary.counts_by_project?.[summary.git.project]?.basis
					: undefined,
			),
			...timingStatements(
				drizzle,
				userId,
				machineId,
				summary.session_id,
				summary.timing,
			),
			...qualityStatements(
				drizzle,
				userId,
				machineId,
				summary.session_id,
				summary.quality,
			),
			...overheadStatements(
				drizzle,
				userId,
				machineId,
				summary.session_id,
				summary.overhead,
			),
			...contextStatements(
				drizzle,
				userId,
				machineId,
				summary.session_id,
				summary.context,
			),
			...subagentsStatements(
				drizzle,
				userId,
				machineId,
				summary.session_id,
				summary.subagents,
			),
		];
	});

	// batch()'s type requires a non-empty tuple, not a plain array, to
	// guarantee at least one statement at compile time. summaries.length === 0
	// already returned above, so the array built above is never actually
	// empty; this asserts what the early return already established.
	await drizzle.batch(
		statements as [
			(typeof statements)[number],
			...(typeof statements)[number][],
		],
	);
}

/**
 * One session summary as the browser reads it - `counts_by_prefix` and
 * `plugins` already parsed out of their JSON TEXT columns, so a client never
 * sees the storage representation.
 */
export interface SessionSummaryRow {
	machine_id: string;
	session_id: string;
	started_at: string;
	ended_at: string | null;
	event_count: number;
	counts_by_prefix: Record<string, number>;
	counts_by_type: Record<string, number>;
	counts_by_project: Record<string, ProjectCount>;
	plugins: string[];
	prompts: number;
	compactions: number;
	/** Null when unknown - see SessionSummaryInput. */
	subordinate: boolean | null;
	/** Null when the session has none - see SessionSummaryInput. */
	title: string | null;
	/** Null when the session has no usage on record, which is not zero. */
	usage: SessionUsage | null;
	/** Estimated at list prices from `usage`; null exactly when it is. */
	cost: Cost | null;
	/**
	 * The session's tools, on the single-session read only; the list leaves
	 * the key out. Null when the session has none on record, which is not
	 * zero calls (ONL-355).
	 */
	tools?: SessionToolsView | null;
	/**
	 * How full its context got and its compactions (ONL-380), on the single
	 * read only, like `tools`. Null when none is on record.
	 */
	context?: SessionContext | null;
	/**
	 * Which kinds of subagent it ran (ONL-382), on the single read only, like
	 * `context`. Null when none is on record.
	 */
	subagents?: SessionSubagents | null;
	/**
	 * The branch it ended on and its counts (ONL-360), on both reads. Null
	 * when none is on record, which is not "no commits". Never the head.
	 */
	git: SessionGitView | null;
	/** The branch's merged status, on the single read when it has a branch. */
	branch_status?: BranchStatusView | null;
	/** Every session on that branch, on the single read when it has one. */
	branch_sessions?: BranchSessions | null;
}

export interface SessionSummariesPage {
	sessions: SessionSummaryRow[];
	cursor: string | null;
	hasMore: boolean;
}

/**
 * A keyset cursor over (started_at, machine_id, session_id), not started_at
 * alone. Two summaries can share a started_at for one user - two machines
 * syncing at once, or a fast pair of CLI runs - and (machine_id, session_id)
 * is this table's actual primary key, so it is what breaks the tie. Same
 * reasoning as encodeCursor in db/lessons.ts, one column wider because this
 * table's key has two parts where a lesson's has one.
 *
 * `\n` is the join delimiter for the same reason encodeCursor uses it: none
 * of started_at (ISO timestamp), a machine id or a session id can contain one.
 */
export function encodeSessionsCursor(
	startedAt: string,
	machineId: string,
	sessionId: string,
): string {
	return btoa(`${startedAt}\n${machineId}\n${sessionId}`);
}

export function decodeSessionsCursor(
	cursor: string,
): { startedAt: string; machineId: string; sessionId: string } | null {
	try {
		const [startedAt, machineId, sessionId, ...rest] = atob(cursor).split("\n");
		if (!startedAt || !machineId || !sessionId || rest.length > 0) {
			return null;
		}
		return { startedAt, machineId, sessionId };
	} catch {
		// atob throws on anything that is not base64. A client-supplied cursor
		// is untrusted input, and a malformed one is a 400, not a 500 - same
		// reasoning as decodeCursor in db/lessons.ts.
		return null;
	}
}

/**
 * How many projects one read may ask for. D1 allows 100 bound parameters: a
 * root key takes two, and the rest of the query takes six.
 */
export const MAX_PROJECT_FILTERS = 40;

/** One project to narrow to. `machineId` is null for a remote key. */
export interface ProjectFilter {
	key: string;
	machineId: string | null;
}

/**
 * Narrows session_summaries to sessions that touched these projects.
 *
 * Through session_projects rather than json_each over counts_by_project, so
 * the match is an indexed lookup and not a parse of every row's JSON. The
 * cost is bounded by one user's rows either way; which table the planner
 * walks first depends on its statistics, so a rare project is not promised
 * to cost only its own rows.
 * The basis is part of the match: a root key hashes a local path, so it means
 * nothing away from its machine, and the same hex under the other basis is a
 * different project.
 */
export function projectFilterClause(
	userId: string,
	filters: ProjectFilter[],
): { sql: string; binds: string[] } {
	const remote = filters.filter((filter) => filter.machineId === null);
	const root = filters.filter((filter) => filter.machineId !== null);

	const conditions: string[] = [];
	const binds: string[] = [userId];
	if (remote.length > 0) {
		conditions.push(
			`(basis = 'remote' AND project_key IN (${remote.map(() => "?").join(", ")}))`,
		);
		binds.push(...remote.map((filter) => filter.key));
	}
	for (const filter of root) {
		conditions.push("(basis = 'root' AND machine_id = ? AND project_key = ?)");
		binds.push(filter.machineId as string, filter.key);
	}

	return {
		sql: `(machine_id, session_id) IN (
				SELECT machine_id, session_id FROM session_projects
				WHERE user_id = ? AND (${conditions.join(" OR ")})
			)`,
		binds,
	};
}

const SESSION_COLUMNS = `machine_id, session_id, started_at, ended_at, event_count,
	counts_by_prefix, counts_by_type, counts_by_project, plugins,
	prompts, compactions, subordinate, title,
	${usageColumn("session_summaries")} AS usage,
	${gitColumn("session_summaries")} AS git`;

/** A session_summaries row as D1 returns it, JSON columns still TEXT. */
interface StoredSessionRow {
	machine_id: string;
	session_id: string;
	started_at: string;
	ended_at: string | null;
	event_count: number;
	counts_by_prefix: string;
	counts_by_type: string | null;
	counts_by_project: string | null;
	plugins: string;
	prompts: number;
	compactions: number;
	subordinate?: number | null;
	title?: string | null;
	usage?: string | null;
	git?: string | null;
}

/**
 * The one mapping from a stored row to what the browser reads. Both readers
 * call it - the list and the single-session read - so a session can't read
 * one way on its page and another in the list.
 */
function toSessionSummaryRow(r: StoredSessionRow): SessionSummaryRow {
	return {
		machine_id: r.machine_id,
		session_id: r.session_id,
		started_at: r.started_at,
		ended_at: r.ended_at,
		event_count: r.event_count,
		counts_by_prefix: JSON.parse(r.counts_by_prefix) as Record<string, number>,
		// `?? "{}"` for the reason given on counts_by_project, with migration
		// 0016 in place of 0014.
		counts_by_type: JSON.parse(r.counts_by_type ?? "{}") as Record<
			string,
			number
		>,
		// Typed `string | null` and defaulted here even though the column is
		// NOT NULL DEFAULT '{}'. The default covers rows inserted without the
		// column, but a D1 instance that has not yet run migration 0014 returns
		// the field as absent/null for every row, and `JSON.parse(null)` yields
		// null rather than throwing - which would put a null into a field the
		// browser's type says is an object. One `?? "{}"` closes both.
		counts_by_project: JSON.parse(r.counts_by_project ?? "{}") as Record<
			string,
			ProjectCount
		>,
		plugins: JSON.parse(r.plugins) as string[],
		prompts: r.prompts,
		compactions: r.compactions,
		// `== null` is for NULL rows: every row written before the column
		// existed, and every session whose start the CLI did not read.
		subordinate: r.subordinate == null ? null : r.subordinate === 1,
		title: r.title ?? null,
		...withCost(parseUsage(r.usage)),
		git: parseGit(r.git, r.machine_id),
	};
}

/**
 * `text` as a LIKE pattern that matches it anywhere, with LIKE's own `%` and
 * `_`, and the escape character itself, read as text. Pairs with
 * `ESCAPE '\'` in the query.
 */
export function titleContains(text: string): string {
	return `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/**
 * One page of a user's session summaries, newest first.
 *
 * Ordered by (started_at, machine_id, session_id), all DESC - see
 * encodeSessionsCursor for why started_at alone is not enough. The matching
 * index, session_summaries_user_started_idx, covers (user_id, started_at) and
 * leaves the tiebreaker to an in-memory sort over what should ordinarily be a
 * handful of same-instant rows - the same trade listLessonsPage makes against
 * lessons_user_promoted_at_idx, which does not index its own tiebreaker id
 * either.
 *
 * Reuses InvalidCursorError and the browse limit ceiling from db/lessons.ts
 * rather than declaring a second version of either - this is the same
 * keyset-pagination shape listActivityPage and listLessonsPage already use,
 * just walked over this table's own two-part key instead of a bare sequence.
 */
export async function listSessionSummaries(
	db: D1Database,
	userId: string,
	opts: {
		cursor?: string | null;
		limit: number;
		projects?: ProjectFilter[];
		/** One machine's sessions only. Null or absent for every machine. */
		machineId?: string | null;
		/**
		 * Sessions whose title holds this text (ONL-340). Null or absent for
		 * every session. Case-insensitive for ASCII only, which is SQLite's
		 * LIKE; no full-text search is in use here.
		 */
		query?: string | null;
	},
): Promise<SessionSummariesPage> {
	const limit = Math.min(Math.max(1, opts.limit), BROWSE_MAX_LIMIT);
	const binds: unknown[] = [userId];
	let where = "user_id = ?";

	if (opts.machineId) {
		where += " AND machine_id = ?";
		binds.push(opts.machineId);
	}

	// Still one account's rows: user_id comes first, and the read walks
	// session_summaries_user_started_idx (see the query-plan test).
	if (opts.query) {
		where += " AND title LIKE ? ESCAPE '\\'";
		binds.push(titleContains(opts.query));
	}

	if (opts.projects && opts.projects.length > 0) {
		const clause = projectFilterClause(userId, opts.projects);
		where += ` AND ${clause.sql}`;
		binds.push(...clause.binds);
	}

	if (opts.cursor) {
		const after = decodeSessionsCursor(opts.cursor);
		if (!after) throw new InvalidCursorError();
		where += " AND (started_at, machine_id, session_id) < (?, ?, ?)";
		binds.push(after.startedAt, after.machineId, after.sessionId);
	}

	binds.push(limit + 1);

	const { results } = await db
		.prepare(
			`SELECT ${SESSION_COLUMNS}
			 FROM session_summaries
			 WHERE ${where}
			 ORDER BY started_at DESC, machine_id DESC, session_id DESC
			 LIMIT ?`,
		)
		.bind(...binds)
		.all<StoredSessionRow>();

	const rows = results ?? [];
	const hasMore = rows.length > limit;
	const sessions = (hasMore ? rows.slice(0, limit) : rows).map(
		toSessionSummaryRow,
	);

	const last = sessions.at(-1);
	const cursor =
		hasMore && last
			? encodeSessionsCursor(last.started_at, last.machine_id, last.session_id)
			: null;

	// Asserted rather than trusted, for the same reason listActivityPage
	// asserts it: hasMore, the clamped limit and the cursor are three separate
	// facts, and a change to any one of them would silently hide the tail of
	// the list.
	if (hasMore && cursor === null) {
		throw new Error(
			"listSessionSummaries: has_more is true with no cursor; the tail would be unreachable",
		);
	}

	return { sessions, cursor, hasMore };
}

/** Enough of a session to link to it and say when it ran. */
export interface SessionRef {
	machine_id: string;
	session_id: string;
	started_at: string;
	ended_at: string | null;
}

export interface SessionDetail {
	session: SessionSummaryRow;
	/** The session just before this one in the list's order, or null. */
	earlier: SessionRef | null;
	/** The session just after it, or null. */
	later: SessionRef | null;
}

/**
 * One of a user's sessions and its neighbors, or null when the user has no
 * such session. Another user's session is null too, so a caller can't tell it
 * from one that doesn't exist.
 *
 * The neighbors walk the list's own order, (started_at, machine_id,
 * session_id), over every session the list shows, spawned ones included - so
 * Earlier and Later step through exactly the rows SessionsPage draws. Both
 * read session_summaries_user_started_idx, as the list does.
 */
export async function getSessionSummary(
	db: D1Database,
	userId: string,
	machineId: string,
	sessionId: string,
): Promise<SessionDetail | null> {
	const row = await db
		.prepare(
			`SELECT ${SESSION_COLUMNS}
			 FROM session_summaries
			 WHERE user_id = ? AND machine_id = ? AND session_id = ?`,
		)
		.bind(userId, machineId, sessionId)
		.first<StoredSessionRow>();
	if (!row) return null;

	const neighbor = (side: "earlier" | "later") => {
		const [op, dir] = side === "earlier" ? ["<", "DESC"] : [">", "ASC"];
		return db
			.prepare(
				`SELECT machine_id, session_id, started_at, ended_at
				 FROM session_summaries
				 WHERE user_id = ?
				   AND (started_at, machine_id, session_id) ${op} (?, ?, ?)
				 ORDER BY started_at ${dir}, machine_id ${dir}, session_id ${dir}
				 LIMIT 1`,
			)
			.bind(userId, row.started_at, row.machine_id, row.session_id)
			.first<SessionRef>();
	};

	const session = toSessionSummaryRow(row);
	const [earlier, later, tools, context, subagents, branch] = await Promise.all(
		[
			neighbor("earlier"),
			neighbor("later"),
			// The row above is this user's, so the tool rows read for the same
			// (user, machine, session) are too.
			readSessionTools(db, userId, row.machine_id, row.session_id),
			readSessionContext(db, userId, row.machine_id, row.session_id),
			readSessionSubagents(db, userId, row.machine_id, row.session_id),
			// Scoped by user_id inside, like every read here.
			session.git ? readBranchContext(db, userId, session.git) : null,
		],
	);
	return {
		session: {
			...session,
			tools,
			context,
			subagents,
			branch_status: branch?.status ?? null,
			branch_sessions: branch?.sessions ?? null,
		},
		earlier: earlier ?? null,
		later: later ?? null,
	};
}

/**
 * Clear every title one machine sent, and say how many there were (ONL-340).
 *
 * What `onlooker session-titles off` asks for. A null on a summary only
 * reaches the sessions a sync resends, the last 7 days, and a title is kept
 * as long as its session, 180 days; this reaches every one.
 */
export async function clearSessionTitles(
	db: D1Database,
	userId: string,
	machineId: string,
): Promise<number> {
	const result = await db
		.prepare(
			`UPDATE session_summaries SET title = NULL
			 WHERE user_id = ? AND machine_id = ? AND title IS NOT NULL`,
		)
		.bind(userId, machineId)
		.run();
	return result.meta.changes;
}

/**
 * A hundred and eighty days.
 *
 * Not a capacity decision - one machine produces on the order of 9,000 rows a
 * year and D1 would not notice. It is here so that "forever" is a thing someone
 * chose rather than a thing nobody decided. Two quarters is long enough to see
 * a trend and short enough that a row written today has a stated end.
 */
export const RETENTION_DAYS = 180;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Delete summaries whose session started before the retention window, and
 * report how many rows went.
 *
 * The boundary belongs to the kept side: a row started exactly
 * RETENTION_DAYS ago is not older than the cutoff, so it survives. That is
 * the whole reason this compares with `<` rather than `<=` - "180 days of
 * history" should mean 180, not 179.
 *
 * The count it returns includes the child rows the cascade removed
 * (session_projects, session_usage, tool rows), so the number of sessions
 * pruned is fewer.
 *
 * `now` defaults to the real clock and is only ever overridden by a test.
 * Passing it explicitly is what lets the boundary test seed a row and check
 * the cutoff against the same instant instead of racing the wall clock
 * between the two.
 */
export async function pruneSessionSummaries(
	db: D1Database,
	now: Date = new Date(),
): Promise<number> {
	const cutoff = new Date(
		now.getTime() - RETENTION_DAYS * DAY_MS,
	).toISOString();

	const result = await db
		.prepare("DELETE FROM session_summaries WHERE started_at < ?")
		.bind(cutoff)
		.run();

	// Statuses go on the same clock, by when they were last checked: one no
	// machine has re-checked in the window names a branch nothing shows.
	return result.meta.changes + (await pruneBranchStatuses(db, cutoff));
}
