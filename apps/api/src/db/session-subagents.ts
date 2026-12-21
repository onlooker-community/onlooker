import type { D1Database } from "@cloudflare/workers-types";
import { session_subagent_usage, session_subagents } from "@onlooker/db";
import {
	BUCKETS,
	type Bucketed,
	emptyBucketed,
	estimate,
	isValidSubagentsShape,
	merge,
	type SessionSubagents,
	type SubagentCounts,
} from "@onlooker/plugin-health";
import { and, eq } from "drizzle-orm";
import {
	costOf,
	type SessionUsage,
	USAGE_CATEGORIES,
	type UsageCounts,
} from "../pricing.js";
import type { client } from "./client.js";
import { isValidUsage, splitUsageKey } from "./session-usage.js";

/**
 * Which kinds of subagent a session ran, how long they took and what they
 * used (ONL-382): validated, stored, cleared, read back for one session, and
 * summed over a period for the Spend page. Numbers and names from a fixed
 * list only; the CLI never sends a description, a prompt or a reply, and
 * this refuses a body that carries more.
 *
 * The tokens here are already in session_usage. Nothing here adds them to a
 * total: the Spend page shows them as a share of the sessions' estimate.
 *
 * See docs/superpowers/specs/2026-12-20-local-data-categories-design.md.
 */

const BUCKET_COLUMNS = Array.from(
	{ length: BUCKETS },
	(_, i) => `b${i}`,
) as `b${number}`[];

/**
 * Whether `subagents` is null (clear), or a session's subagents the rules
 * accept, each agent's usage held to session_usage's own key and count
 * rules. Absent is the caller's to allow; it keeps what's stored.
 */
export function isValidSubagents(
	value: unknown,
): value is SessionSubagents | null {
	if (value === null) return true;
	if (!isValidSubagentsShape(value)) return false;
	return Object.values(value).every(
		(agent) => agent.usage === null || isValidUsage(agent.usage),
	);
}

/**
 * The statements that make one session's stored subagents `subagents`: both
 * tables' rows removed, then one row per agent and one per agent and usage
 * key. Replaced whole, as session_overhead is. Empty for absent, which keeps
 * what's stored.
 */
export function subagentsStatements(
	drizzle: ReturnType<typeof client>,
	userId: string,
	machineId: string,
	sessionId: string,
	subagents: SessionSubagents | null | undefined,
) {
	if (subagents === undefined) return [];
	const where = <
		T extends typeof session_subagents | typeof session_subagent_usage,
	>(
		table: T,
	) => and(eq(table.machine_id, machineId), eq(table.session_id, sessionId));
	const clear = [
		drizzle.delete(session_subagent_usage).where(where(session_subagent_usage)),
		drizzle.delete(session_subagents).where(where(session_subagents)),
	];
	if (subagents === null) return clear;
	const keys = {
		user_id: userId,
		machine_id: machineId,
		session_id: sessionId,
	};
	// One insert per row, for D1's 100 parameters, as overhead does.
	const rows = Object.entries(subagents).flatMap(([agent, counts]) => [
		drizzle.insert(session_subagents).values({
			...keys,
			agent,
			runs: counts.runs,
			finished: counts.finished,
			unfinished: counts.unfinished,
			timed_runs: counts.duration?.runs ?? 0,
			sum_ms: counts.duration?.sum_ms ?? 0,
			min_ms: counts.duration?.min_ms ?? null,
			max_ms: counts.duration?.max_ms ?? null,
			...Object.fromEntries(
				BUCKET_COLUMNS.map((column, i) => [
					column,
					counts.duration?.buckets[i] ?? 0,
				]),
			),
		}),
		...Object.entries(counts.usage ?? {}).map(([key, usage]) =>
			drizzle.insert(session_subagent_usage).values({
				...keys,
				agent,
				...splitUsageKey(key),
				...Object.fromEntries(
					USAGE_CATEGORIES.map((category) => [category, usage[category]]),
				),
			}),
		),
	]);
	return [...clear, ...rows];
}

/**
 * Clear every subagent row one machine sent, both tables, and say how many
 * sessions had some.
 *
 * What `onlooker subagents off` asks for. A null on a summary reaches only
 * the sessions a sync resends, the last 7 days; this reaches every one.
 */
export async function clearSessionSubagents(
	db: D1Database,
	userId: string,
	machineId: string,
): Promise<number> {
	const [counted] = await db.batch<{ sessions: number }>([
		db
			.prepare(
				`SELECT COUNT(DISTINCT session_id) AS sessions
				 FROM session_subagents WHERE user_id = ? AND machine_id = ?`,
			)
			.bind(userId, machineId),
		db
			.prepare(
				"DELETE FROM session_subagent_usage WHERE user_id = ? AND machine_id = ?",
			)
			.bind(userId, machineId),
		db
			.prepare(
				"DELETE FROM session_subagents WHERE user_id = ? AND machine_id = ?",
			)
			.bind(userId, machineId),
	]);
	return counted.results?.[0]?.sessions ?? 0;
}

/**
 * A SELECT column holding a session's agents as a JSON array, through
 * session_subagents_session_idx, for a query over session_summaries aliased
 * `alias`. Its usage is read apart, by subagentUsageColumn, so neither
 * nests a subquery's JSON. Exported for the query-plan test.
 */
export function subagentsColumn(alias: string): string {
	return `(SELECT json_group_array(json_array(
			a.agent, a.runs, a.finished, a.unfinished,
			a.timed_runs, a.sum_ms, a.min_ms, a.max_ms,
			json_array(${BUCKET_COLUMNS.map((b) => `a.${b}`).join(", ")})))
		FROM session_subagents a
		WHERE a.machine_id = ${alias}.machine_id AND a.session_id = ${alias}.session_id)`;
}

/** Each agent's usage rows as a JSON array, through its session index. */
export function subagentUsageColumn(alias: string): string {
	return `(SELECT json_group_array(json_array(
			u.agent,
			CASE u.variant WHEN '' THEN u.model ELSE u.model || '@' || u.variant END,
			u.input, u.cache_write_5m, u.cache_write_1h, u.cache_read, u.output))
		FROM session_subagent_usage u
		WHERE u.machine_id = ${alias}.machine_id AND u.session_id = ${alias}.session_id)`;
}

type StoredAgent = [
	agent: string,
	runs: number,
	finished: number,
	unfinished: number,
	timed: number,
	sum: number,
	min: number | null,
	max: number | null,
	buckets: number[] | string,
];

type StoredUsage = [agent: string, key: string, ...counts: number[]];

const parsed = <T>(value: T | string): T =>
	typeof value === "string" ? (JSON.parse(value) as T) : value;

/**
 * The two columns' text as a session's subagents, or null when it has none
 * on record, which is not the same as having run none.
 */
export function parseSubagents(
	agentsText: string | null | undefined,
	usageText: string | null | undefined,
): SessionSubagents | null {
	const agents = agentsText ? (JSON.parse(agentsText) as StoredAgent[]) : [];
	if (agents.length === 0) return null;
	const usage = usageText ? (JSON.parse(usageText) as StoredUsage[]) : [];
	const out: SessionSubagents = {};
	for (const stored of agents) {
		const [agent, runs, finished, unfinished, timed, sum, min, max, b] = stored;
		out[agent] = {
			runs,
			finished,
			unfinished,
			duration:
				timed > 0 && min !== null && max !== null
					? {
							runs: timed,
							sum_ms: sum,
							min_ms: min,
							max_ms: max,
							buckets: parsed(b),
						}
					: null,
			usage: null,
		};
	}
	for (const [agent, key, ...counts] of usage) {
		const into = out[agent];
		if (into === undefined) continue;
		into.usage ??= {};
		into.usage[key] = Object.fromEntries(
			USAGE_CATEGORIES.map((category, i) => [category, counts[i] ?? 0]),
		);
	}
	return out;
}

/** One session's subagents, for the session page; null when none on record. */
export async function readSessionSubagents(
	db: D1Database,
	userId: string,
	machineId: string,
	sessionId: string,
): Promise<SessionSubagents | null> {
	const row = await db
		.prepare(
			`SELECT ${subagentsColumn("s")} AS subagents,
			        ${subagentUsageColumn("s")} AS subagent_usage
			 FROM session_summaries s
			 WHERE s.user_id = ? AND s.machine_id = ? AND s.session_id = ?`,
		)
		.bind(userId, machineId, sessionId)
		.first<{ subagents: string | null; subagent_usage: string | null }>();
	return parseSubagents(row?.subagents, row?.subagent_usage);
}

// ---------------------------------------------------------------------------
// The Spend page
// ---------------------------------------------------------------------------

export interface SpendSubagent {
	agent: string;
	runs: number;
	finished: number;
	unfinished: number;
	/** The typical finished run, from the buckets; null with none timed. */
	median_ms: number | null;
	tokens: number;
	/** The priced tokens' estimate; unpriced_tokens are not in it. */
	usd: number;
	unpriced_tokens: number;
}

export interface SpendSubagents {
	sessions_with_subagents: number;
	runs: number;
	/** Priced usage only. Part of the session estimate, never added to it. */
	usd: number;
	/**
	 * Sessions with both usage and subagents on record, which is what the
	 * share of the estimate is over: a session with only one of them would
	 * read as all subagents or none.
	 */
	paired: { sessions: number; session_usd: number; subagent_usd: number };
	by_agent: SpendSubagent[];
	unpriced_models: string[];
}

function tokensOf(counts: UsageCounts): number {
	return USAGE_CATEGORIES.reduce((sum, category) => sum + counts[category], 0);
}

function addUsage(into: SessionUsage, usage: SessionUsage | null): void {
	for (const [key, counts] of Object.entries(usage ?? {})) {
		const sum =
			into[key] ??
			(Object.fromEntries(
				USAGE_CATEGORIES.map((category) => [category, 0]),
			) as UsageCounts);
		for (const category of USAGE_CATEGORIES) sum[category] += counts[category];
		into[key] = sum;
	}
}

interface AgentTotal {
	runs: number;
	finished: number;
	unfinished: number;
	timed: Bucketed;
	usage: SessionUsage;
}

/**
 * The subagents of a period's sessions, for the Spend page: runs and what
 * they would cost at list prices, by agent, and as a share of the sessions'
 * own estimate where both are on record.
 */
export function spendSubagents(
	sessions: Iterable<{
		usage: SessionUsage | null;
		subagents: SessionSubagents | null;
	}>,
): SpendSubagents {
	const agents = new Map<string, AgentTotal>();
	const all: SessionUsage = {};
	const paired = { sessions: 0, session_usd: 0, subagent_usd: 0 };
	let withSubagents = 0;
	let runs = 0;

	for (const session of sessions) {
		if (session.subagents === null) continue;
		withSubagents += 1;
		const own: SessionUsage = {};
		for (const [agent, counts] of Object.entries(session.subagents) as [
			string,
			SubagentCounts,
		][]) {
			const total = agents.get(agent) ?? {
				runs: 0,
				finished: 0,
				unfinished: 0,
				timed: emptyBucketed(),
				usage: {},
			};
			total.runs += counts.runs;
			total.finished += counts.finished;
			total.unfinished += counts.unfinished;
			if (counts.duration) total.timed = merge(total.timed, counts.duration);
			addUsage(total.usage, counts.usage as SessionUsage | null);
			addUsage(own, counts.usage as SessionUsage | null);
			agents.set(agent, total);
			runs += counts.runs;
		}
		addUsage(all, own);
		if (session.usage !== null) {
			paired.sessions += 1;
			paired.session_usd += costOf(session.usage).usd;
			paired.subagent_usd += costOf(own).usd;
		}
	}

	const total = costOf(all);
	return {
		sessions_with_subagents: withSubagents,
		runs,
		usd: total.usd,
		paired,
		by_agent: [...agents]
			.map(([agent, t]) => {
				const cost = costOf(t.usage);
				return {
					agent,
					runs: t.runs,
					finished: t.finished,
					unfinished: t.unfinished,
					median_ms: estimate(t.timed, 0.5),
					tokens: Object.values(t.usage).reduce(
						(sum, counts) => sum + tokensOf(counts),
						0,
					),
					usd: cost.usd,
					unpriced_tokens: cost.unpriced.reduce(
						(sum, key) => sum + tokensOf(t.usage[key]),
						0,
					),
				};
			})
			.sort((a, b) => b.usd - a.usd || b.runs - a.runs),
		unpriced_models: total.unpriced,
	};
}
