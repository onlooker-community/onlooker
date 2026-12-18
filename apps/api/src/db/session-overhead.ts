import type { D1Database } from "@cloudflare/workers-types";
import { session_overhead } from "@onlooker/db";
import {
	isValidOverhead as isValidCounts,
	type OverheadCounts,
	type SessionOverhead,
} from "@onlooker/plugin-health";
import { and, eq } from "drizzle-orm";
import {
	costOf,
	type SessionUsage,
	USAGE_CATEGORIES,
	type UsageCounts,
} from "../pricing.js";
import type { client } from "./client.js";
import { splitUsageKey } from "./session-usage.js";

/**
 * What plugins' own model calls used (ONL-376): validated, stored, cleared,
 * and read back per session for the Spend page. Calls and token counts by
 * plugin, purpose and model only; the CLI never sends a prompt, a reply, an
 * error message or a duration, and this refuses a body that carries more.
 *
 * Apart from session_usage by construction: each call is a nested claude -p
 * with hooks off, whose own session never reaches the event log. Priced by
 * ../pricing.ts on the way out, never stored as a dollar.
 *
 * The rules live in @onlooker/plugin-health's isValidOverhead, so the web
 * and the API share one vocabulary. See
 * docs/superpowers/specs/2026-12-18-plugin-overhead-design.md.
 */

/**
 * Whether `overhead` is null (clear), or rows the rules accept. Absent is the
 * caller's to allow; it keeps what's stored, as for `quality`. An empty
 * object is refused: the CLI sends null for a session with no call.
 */
export function isValidOverhead(
	value: unknown,
): value is SessionOverhead | null {
	return value === null || isValidCounts(value);
}

/** Every row of one session's overhead, flattened. */
export function overheadRows(
	overhead: SessionOverhead,
): { plugin: string; purpose: string; key: string; counts: OverheadCounts }[] {
	return Object.entries(overhead).flatMap(([plugin, purposes]) =>
		Object.entries(purposes).flatMap(([purpose, keys]) =>
			Object.entries(keys).map(([key, counts]) => ({
				plugin,
				purpose,
				key,
				counts,
			})),
		),
	);
}

/**
 * The statements that make one session's stored overhead `overhead`: every
 * row removed, then one insert per row. Replaced whole, like session_usage,
 * because a row can drop out between reports. Empty for absent, which keeps
 * what's stored.
 */
export function overheadStatements(
	drizzle: ReturnType<typeof client>,
	userId: string,
	machineId: string,
	sessionId: string,
	overhead: SessionOverhead | null | undefined,
) {
	if (overhead === undefined) return [];
	const clear = drizzle
		.delete(session_overhead)
		.where(
			and(
				eq(session_overhead.machine_id, machineId),
				eq(session_overhead.session_id, sessionId),
			),
		);
	// One insert per row: seventeen parameters a row would cross D1's 100
	// at six rows in one statement.
	const inserts = overheadRows(overhead ?? {}).map(
		({ plugin, purpose, key, counts }) =>
			drizzle.insert(session_overhead).values({
				user_id: userId,
				machine_id: machineId,
				session_id: sessionId,
				plugin,
				purpose,
				...splitUsageKey(key),
				calls_ok: counts.ok,
				calls_failed: counts.failed,
				calls_timed_out: counts.timed_out,
				calls_skipped: counts.skipped,
				unmeasured: counts.unmeasured,
				input: counts.input,
				cache_write_5m: counts.cache_write_5m,
				cache_write_1h: counts.cache_write_1h,
				cache_read: counts.cache_read,
				output: counts.output,
			}),
	);
	return [clear, ...inserts];
}

/**
 * Clear every overhead row one machine sent, and say how many sessions had
 * some.
 *
 * What `onlooker overhead off` asks for. A null on a summary reaches only the
 * sessions a sync resends, the last 7 days; this reaches every one.
 */
export async function clearSessionOverhead(
	db: D1Database,
	userId: string,
	machineId: string,
): Promise<number> {
	const [counted] = await db.batch<{ sessions: number }>([
		db
			.prepare(
				`SELECT COUNT(DISTINCT session_id) AS sessions
				 FROM session_overhead WHERE user_id = ? AND machine_id = ?`,
			)
			.bind(userId, machineId),
		db
			.prepare(
				"DELETE FROM session_overhead WHERE user_id = ? AND machine_id = ?",
			)
			.bind(userId, machineId),
	]);
	return counted.results?.[0]?.sessions ?? 0;
}

/** One stored row, as overheadColumn returns it. */
export interface OverheadRow {
	plugin: string;
	purpose: string;
	/** `model` or `model@variant`, as a session_usage key. */
	key: string;
	counts: OverheadCounts;
}

/**
 * A column expression for a session's overhead rows as one JSON array, for a
 * query over session_summaries aliased `alias`. A correlated read through
 * session_overhead_session_idx, as usageColumn reads session_usage.
 */
export function overheadColumn(alias: string): string {
	return `(SELECT json_group_array(json_object(
			'plugin', o.plugin, 'purpose', o.purpose,
			'key', CASE o.variant WHEN '' THEN o.model ELSE o.model || '@' || o.variant END,
			'counts', json_object(
				'ok', o.calls_ok, 'failed', o.calls_failed,
				'timed_out', o.calls_timed_out, 'skipped', o.calls_skipped,
				'unmeasured', o.unmeasured, 'input', o.input,
				'cache_write_5m', o.cache_write_5m, 'cache_write_1h', o.cache_write_1h,
				'cache_read', o.cache_read, 'output', o.output)))
		FROM session_overhead o
		WHERE o.machine_id = ${alias}.machine_id AND o.session_id = ${alias}.session_id)`;
}

/** overheadColumn's text as rows: empty when the session has none on record. */
export function parseOverhead(text: string | null | undefined): OverheadRow[] {
	if (!text) return [];
	return JSON.parse(text) as OverheadRow[];
}

// ---------------------------------------------------------------------------
// The Spend page
// ---------------------------------------------------------------------------

export interface OverheadCalls {
	ok: number;
	failed: number;
	timed_out: number;
	skipped: number;
	/** Calls that ran and reported no token counts, so the total runs low. */
	unmeasured: number;
}

export interface SpendOverheadGroup {
	plugin: string;
	/** Absent on a plugin's row; set on a purpose's. */
	purpose?: string;
	calls: number;
	tokens: number;
	/** The priced tokens' estimate; unpriced_tokens are not in it. */
	usd: number;
	unpriced_tokens: number;
}

export interface SpendOverhead {
	sessions_with_overhead: number;
	/** Priced calls only. */
	usd: number;
	tokens: UsageCounts;
	calls: OverheadCalls;
	/**
	 * Sessions with both usage and overhead on record, which is what the
	 * share of total spend is over: a session with only one of them would
	 * read as all overhead or none.
	 */
	paired: { sessions: number; session_usd: number; overhead_usd: number };
	by_plugin: SpendOverheadGroup[];
	by_purpose: (SpendOverheadGroup & { purpose: string })[];
	unpriced_models: string[];
}

function tokensOf(counts: UsageCounts): number {
	return USAGE_CATEGORIES.reduce((sum, category) => sum + counts[category], 0);
}

function callsOf(counts: OverheadCounts): number {
	return counts.ok + counts.failed + counts.timed_out + counts.skipped;
}

/** One plugin's or purpose's running total, priced at the end. */
class Group {
	calls = 0;
	usage: SessionUsage = {};

	add(row: OverheadRow): void {
		this.calls += callsOf(row.counts);
		const into =
			this.usage[row.key] ??
			(Object.fromEntries(
				USAGE_CATEGORIES.map((category) => [category, 0]),
			) as UsageCounts);
		this.usage[row.key] = into;
		for (const category of USAGE_CATEGORIES) {
			into[category] += row.counts[category];
		}
	}

	priced() {
		const cost = costOf(this.usage);
		return {
			calls: this.calls,
			tokens: Object.values(this.usage).reduce(
				(sum, counts) => sum + tokensOf(counts),
				0,
			),
			usd: cost.usd,
			unpriced_tokens: cost.unpriced.reduce(
				(sum, key) => sum + tokensOf(this.usage[key]),
				0,
			),
		};
	}
}

/**
 * The overhead of a period's sessions, for the Spend page: what their
 * plugins' own model calls would cost at list prices, by plugin and purpose,
 * and as a share of the sessions' own estimate where both are on record.
 *
 * Never added into the session estimate: the page shows the two apart.
 */
export function spendOverhead(
	sessions: Iterable<{ usage: SessionUsage | null; overhead: OverheadRow[] }>,
): SpendOverhead {
	const all = new Group();
	const plugins = new Map<string, Group>();
	const purposes = new Map<string, Group>();
	const calls: OverheadCalls = {
		ok: 0,
		failed: 0,
		timed_out: 0,
		skipped: 0,
		unmeasured: 0,
	};
	const paired = { sessions: 0, session_usd: 0, overhead_usd: 0 };
	let withOverhead = 0;

	for (const session of sessions) {
		if (session.overhead.length === 0) continue;
		withOverhead += 1;
		const own = new Group();
		for (const row of session.overhead) {
			all.add(row);
			own.add(row);
			for (const field of Object.keys(calls) as (keyof OverheadCalls)[]) {
				calls[field] += row.counts[field];
			}
			const plugin = plugins.get(row.plugin) ?? new Group();
			plugin.add(row);
			plugins.set(row.plugin, plugin);
			const id = JSON.stringify([row.plugin, row.purpose]);
			const purpose = purposes.get(id) ?? new Group();
			purpose.add(row);
			purposes.set(id, purpose);
		}
		if (session.usage !== null) {
			paired.sessions += 1;
			paired.session_usd += costOf(session.usage).usd;
			paired.overhead_usd += costOf(own.usage).usd;
		}
	}

	const tokens = Object.fromEntries(
		USAGE_CATEGORIES.map((category) => [
			category,
			Object.values(all.usage).reduce(
				(sum, counts) => sum + counts[category],
				0,
			),
		]),
	) as UsageCounts;
	const byCost = (a: SpendOverheadGroup, b: SpendOverheadGroup) =>
		b.usd - a.usd || b.tokens - a.tokens;
	const total = costOf(all.usage);
	return {
		sessions_with_overhead: withOverhead,
		usd: total.usd,
		tokens,
		calls,
		paired,
		by_plugin: [...plugins]
			.map(([plugin, group]) => ({ plugin, ...group.priced() }))
			.sort(byCost),
		by_purpose: [...purposes]
			.map(([id, group]) => {
				const [plugin, purpose] = JSON.parse(id) as [string, string];
				return { plugin, purpose, ...group.priced() };
			})
			.sort(byCost),
		// Keys, as the session estimate's unpriced_models are.
		unpriced_models: total.unpriced,
	};
}
