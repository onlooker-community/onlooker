import type { D1Database } from "@cloudflare/workers-types";
import { session_compactions, session_context } from "@onlooker/db";
import {
	COMPACTION_TRIGGERS,
	CONTEXT_BUCKETS,
	type Compaction,
	contextBucketOf,
	isValidContext as isValidShape,
	RATIO_UPPER,
	ratioBucketOf,
	type SessionContext,
} from "@onlooker/plugin-health";
import { and, eq } from "drizzle-orm";
import { dayOf, readFrom } from "../utils/weeks.js";
import type { client } from "./client.js";
import {
	type ProjectFilter,
	projectFilterClause,
} from "./session-summaries.js";
import type { SpendPeriod } from "./session-usage.js";

/**
 * How full a session's context got and what each compaction kept (ONL-380):
 * validated, stored, cleared, read back for one session, and summed over a
 * period for Sessions › Context. Numbers only; the CLI never sends a prompt,
 * a reply or a summary, and this refuses a body that carries more.
 *
 * The rules live in @onlooker/plugin-health's isValidContext, so the web and
 * the API share one vocabulary. See
 * docs/superpowers/specs/2026-12-20-local-data-categories-design.md.
 */

const BUCKET_COLUMNS = Array.from(
	{ length: CONTEXT_BUCKETS },
	(_, i) => `b${i}`,
) as `b${number}`[];

/**
 * Whether `context` is null (clear), or a context the rules accept. Absent is
 * the caller's to allow; it keeps what's stored, as for `overhead`.
 */
export function isValidContext(value: unknown): value is SessionContext | null {
	return value === null || isValidShape(value);
}

/**
 * The statements that make one session's stored context `context`: both
 * tables' rows removed, then the session's row and one insert per
 * compaction. Replaced whole, as session_overhead is. Empty for absent,
 * which keeps what's stored.
 */
export function contextStatements(
	drizzle: ReturnType<typeof client>,
	userId: string,
	machineId: string,
	sessionId: string,
	context: SessionContext | null | undefined,
) {
	if (context === undefined) return [];
	const where = <T extends typeof session_context | typeof session_compactions>(
		table: T,
	) => and(eq(table.machine_id, machineId), eq(table.session_id, sessionId));
	const clear = [
		drizzle.delete(session_compactions).where(where(session_compactions)),
		drizzle.delete(session_context).where(where(session_context)),
	];
	if (context === null) return clear;
	const row = drizzle.insert(session_context).values({
		user_id: userId,
		machine_id: machineId,
		session_id: sessionId,
		requests: context.requests,
		dropped: context.dropped,
		peak_tokens: context.peak_tokens,
		prompts_before_first_compaction: context.prompts_before_first_compaction,
		compactions_total: context.compactions_total,
		...Object.fromEntries(
			BUCKET_COLUMNS.map((column, i) => [column, context.buckets[i]]),
		),
	});
	// One insert per compaction, for D1's 100 parameters, as overhead does.
	const compactions = context.compactions.map((c, seq) =>
		drizzle.insert(session_compactions).values({
			user_id: userId,
			machine_id: machineId,
			session_id: sessionId,
			seq,
			trigger: c.trigger,
			pre_tokens: c.pre_tokens,
			post_tokens: c.post_tokens,
			duration_ms: c.duration_ms,
		}),
	);
	return [...clear, row, ...compactions];
}

/**
 * Clear every context row one machine sent, both tables, and say how many
 * sessions had some.
 *
 * What `onlooker context off` asks for. A null on a summary reaches only the
 * sessions a sync resends, the last 7 days; this reaches every one.
 */
export async function clearSessionContext(
	db: D1Database,
	userId: string,
	machineId: string,
): Promise<number> {
	const [counted] = await db.batch<{ sessions: number }>([
		db
			.prepare(
				`SELECT COUNT(*) AS sessions
				 FROM session_context WHERE user_id = ? AND machine_id = ?`,
			)
			.bind(userId, machineId),
		db
			.prepare(
				"DELETE FROM session_compactions WHERE user_id = ? AND machine_id = ?",
			)
			.bind(userId, machineId),
		db
			.prepare(
				"DELETE FROM session_context WHERE user_id = ? AND machine_id = ?",
			)
			.bind(userId, machineId),
	]);
	return counted.results?.[0]?.sessions ?? 0;
}

/**
 * A SELECT column holding a session's context as JSON, or NULL when it has
 * none on record: its row through the primary key, its compactions in order
 * through session_compactions_session_idx. For a query over
 * session_summaries aliased `alias`. Exported for the query-plan test.
 */
export function contextColumn(alias: string): string {
	return `(SELECT json_object(
			'requests', c.requests, 'dropped', c.dropped,
			'peak_tokens', c.peak_tokens,
			'buckets', json_array(${BUCKET_COLUMNS.map((b) => `c.${b}`).join(", ")}),
			'prompts_before_first_compaction', c.prompts_before_first_compaction,
			'compactions_total', c.compactions_total,
			'compactions', (SELECT json_group_array(json_array(
					k.seq, k.trigger, k.pre_tokens, k.post_tokens, k.duration_ms))
				FROM session_compactions k
				WHERE k.machine_id = c.machine_id AND k.session_id = c.session_id))
		FROM session_context c
		WHERE c.machine_id = ${alias}.machine_id AND c.session_id = ${alias}.session_id)`;
}

type StoredCompaction = [
	seq: number,
	trigger: Compaction["trigger"],
	pre: number | null,
	post: number | null,
	ms: number | null,
];

/** contextColumn's text as a session's context, or null when it has none. */
export function parseContext(
	text: string | null | undefined,
): SessionContext | null {
	if (!text) return null;
	const stored = JSON.parse(text) as Omit<SessionContext, "compactions"> & {
		compactions: StoredCompaction[] | string;
	};
	// SQLite nests a subquery's JSON as text unless it is passed through
	// json(); either way, it parses to the same rows.
	const rows =
		typeof stored.compactions === "string"
			? (JSON.parse(stored.compactions) as StoredCompaction[])
			: stored.compactions;
	return {
		...stored,
		// json_group_array's order isn't guaranteed; seq is.
		compactions: [...rows]
			.sort((a, b) => a[0] - b[0])
			.map(([, trigger, pre_tokens, post_tokens, duration_ms]) => ({
				trigger,
				pre_tokens,
				post_tokens,
				duration_ms,
			})),
	};
}

/** One session's context, for the session page; null when none is on record. */
export async function readSessionContext(
	db: D1Database,
	userId: string,
	machineId: string,
	sessionId: string,
): Promise<SessionContext | null> {
	const row = await db
		.prepare(
			`SELECT ${contextColumn("s")} AS context
			 FROM session_summaries s
			 WHERE s.user_id = ? AND s.machine_id = ? AND s.session_id = ?`,
		)
		.bind(userId, machineId, sessionId)
		.first<{ context: string | null }>();
	return parseContext(row?.context);
}

// ---------------------------------------------------------------------------
// Sessions › Context
// ---------------------------------------------------------------------------

const DAY_MS = 24 * 60 * 60 * 1000;

/** A spread of whole numbers, or null when there were none. */
export interface Spread {
	count: number;
	p25: number;
	median: number;
	p75: number;
	max: number;
}

export interface ContextReport {
	days: SpendPeriod;
	from: string;
	to: string;
	sessions_in_period: number;
	/** Sessions with context on record: every share below is over these. */
	sessions_with_context: number;
	/** Sessions by their peak context, in CONTEXT_BUCKET_UPPER's buckets. */
	peak_buckets: number[];
	/** Every request of those sessions by its context, the same buckets. */
	request_buckets: number[];
	/** Sessions that compacted at least once. */
	compacted_sessions: number;
	/** Prompts before each compacted session's first compaction. */
	prompts_before_first: Spread | null;
	compactions: {
		total: number;
		by_trigger: Record<Compaction["trigger"], number>;
		/** Listed compactions by what they kept, in RATIO_UPPER's buckets. */
		ratio_buckets: number[];
		/** Listed compactions with a size missing, so no ratio. */
		ratio_unknown: number;
		/** How long the listed compactions took, in milliseconds. */
		duration_ms: Spread | null;
	};
}

/** The nearest-rank percentile of sorted values. */
function rank(sorted: number[], p: number): number {
	return sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)];
}

/** The spread of `values`, or null when there are none. */
export function spreadOf(values: number[]): Spread | null {
	if (values.length === 0) return null;
	const sorted = [...values].sort((a, b) => a - b);
	return {
		count: sorted.length,
		p25: rank(sorted, 0.25),
		median: rank(sorted, 0.5),
		p75: rank(sorted, 0.75),
		max: sorted[sorted.length - 1],
	};
}

/** The period's sessions summed, from each one's context or null. Pure. */
export function contextReport(
	sessions: Iterable<SessionContext | null>,
): Omit<ContextReport, "days" | "from" | "to"> {
	const zero = (n: number) => Array.from({ length: n }, () => 0);
	const peak = zero(CONTEXT_BUCKETS);
	const requests = zero(CONTEXT_BUCKETS);
	const ratios = zero(RATIO_UPPER.length + 1);
	const byTrigger = Object.fromEntries(
		COMPACTION_TRIGGERS.map((t) => [t, 0]),
	) as Record<Compaction["trigger"], number>;
	const before: number[] = [];
	const durations: number[] = [];
	let inPeriod = 0;
	let withContext = 0;
	let compacted = 0;
	let total = 0;
	let unknown = 0;

	for (const context of sessions) {
		inPeriod += 1;
		if (context === null) continue;
		withContext += 1;
		peak[contextBucketOf(context.peak_tokens)] += 1;
		context.buckets.forEach((n, i) => {
			requests[i] += n;
		});
		if (context.compactions_total === 0) continue;
		compacted += 1;
		total += context.compactions_total;
		if (context.prompts_before_first_compaction !== null) {
			before.push(context.prompts_before_first_compaction);
		}
		for (const c of context.compactions) {
			byTrigger[c.trigger] += 1;
			const bucket = ratioBucketOf(c.pre_tokens, c.post_tokens);
			if (bucket === null) unknown += 1;
			else ratios[bucket] += 1;
			if (c.duration_ms !== null) durations.push(c.duration_ms);
		}
	}

	return {
		sessions_in_period: inPeriod,
		sessions_with_context: withContext,
		peak_buckets: peak,
		request_buckets: requests,
		compacted_sessions: compacted,
		prompts_before_first: spreadOf(before),
		compactions: {
			total,
			by_trigger: byTrigger,
			ratio_buckets: ratios,
			ratio_unknown: unknown,
			duration_ms: spreadOf(durations),
		},
	};
}

/**
 * One read through session_summaries_user_started_idx, each session's
 * context through its primary key and compactions index: the period's
 * sessions under the same filters as Spend and Tools, summed by
 * contextReport.
 */
export async function readContext(
	db: D1Database,
	userId: string,
	opts: {
		days: SpendPeriod;
		tz: string;
		now?: Date;
		machineId?: string | null;
		projects?: ProjectFilter[];
	},
): Promise<ContextReport> {
	const now = opts.now ?? new Date();
	const projects = opts.projects ?? [];
	const to = dayOf(now, opts.tz);
	const from = new Date(
		Date.parse(`${to}T00:00:00Z`) - (opts.days - 1) * DAY_MS,
	)
		.toISOString()
		.slice(0, 10);

	const binds: unknown[] = [userId, readFrom(from)];
	let where = "s.user_id = ? AND s.started_at >= ?";
	if (opts.machineId) {
		where += " AND s.machine_id = ?";
		binds.push(opts.machineId);
	}
	if (projects.length > 0) {
		const clause = projectFilterClause(userId, projects);
		where += ` AND ${clause.sql}`;
		binds.push(...clause.binds);
	}
	const { results } = await db
		.prepare(
			`SELECT s.started_at, ${contextColumn("s")} AS context
			 FROM session_summaries s WHERE ${where}`,
		)
		.bind(...binds)
		.all<{ started_at: string; context: string | null }>();

	return {
		days: opts.days,
		from,
		to,
		...contextReport(
			(results ?? [])
				// readFrom reads a little early, for timezones; the day decides.
				.filter((row) => dayOf(new Date(row.started_at), opts.tz) >= from)
				.map((row) => parseContext(row.context)),
		),
	};
}
