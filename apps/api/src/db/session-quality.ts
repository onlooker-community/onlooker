import type { D1Database } from "@cloudflare/workers-types";
import { session_quality } from "@onlooker/db";
import {
	isValidQuality as isValidCounts,
	type QualityCounts,
} from "@onlooker/plugin-health";
import { and, eq } from "drizzle-orm";
import type { client } from "./client.js";

/**
 * How tribunal and assayer judged a session's work (ONL-374): validated,
 * stored, cleared. Counts per metric from a closed vocabulary only; the CLI
 * never sends a score, a reason string, a task id or a claim, and this
 * refuses a body that carries more.
 *
 * The rules live in @onlooker/plugin-health's isValidQuality, not here: the
 * web reads the same counts with the same vocabulary, and one copy of the
 * rules can't drift from another. scripts/source-guards.test.sh keeps the
 * CLI's list of metrics equal to that package's.
 *
 * See docs/superpowers/specs/2026-12-17-quality-category-design.md, §5.
 */

/**
 * Whether `quality` is null (clear), or counts the rules accept: names from
 * QUALITY_METRICS only, positive integers, and counts that agree with each
 * other. Absent is the caller's to allow; it keeps what's stored, as for
 * `timing`. An empty object is refused rather than read as a clear: the CLI
 * sends null for that, so `{}` is not the CLI's.
 */
export function isValidQuality(value: unknown): value is QualityCounts | null {
	return value === null || isValidCounts(value);
}

/**
 * The statements that make one session's stored quality `quality`: every row
 * removed, then one insert per metric. Replaced whole, like
 * session_plugin_timing, because a metric can drop out between reports (a
 * re-report after the session's only block was retried). Empty for absent,
 * which keeps what's stored.
 */
export function qualityStatements(
	drizzle: ReturnType<typeof client>,
	userId: string,
	machineId: string,
	sessionId: string,
	quality: QualityCounts | null | undefined,
) {
	if (quality === undefined) return [];
	const clear = drizzle
		.delete(session_quality)
		.where(
			and(
				eq(session_quality.machine_id, machineId),
				eq(session_quality.session_id, sessionId),
			),
		);
	// One insert per metric: five parameters a row would cross D1's 100 bound
	// parameters at twenty-one metrics in one statement, and a session can
	// carry all thirty-five (the limit ONL-368 hit, session-timing.ts).
	const inserts = Object.entries(quality ?? {}).map(([metric, value]) =>
		drizzle.insert(session_quality).values({
			user_id: userId,
			machine_id: machineId,
			session_id: sessionId,
			metric,
			value: value as number,
		}),
	);
	return [clear, ...inserts];
}

/**
 * Clear every quality row one machine sent, and say how many sessions had
 * some.
 *
 * What `onlooker quality off` asks for. A null on a summary reaches only the
 * sessions a sync resends, the last 7 days; this reaches every one.
 */
export async function clearSessionQuality(
	db: D1Database,
	userId: string,
	machineId: string,
): Promise<number> {
	const [counted] = await db.batch<{ sessions: number }>([
		db
			.prepare(
				`SELECT COUNT(DISTINCT session_id) AS sessions
				 FROM session_quality WHERE user_id = ? AND machine_id = ?`,
			)
			.bind(userId, machineId),
		db
			.prepare(
				"DELETE FROM session_quality WHERE user_id = ? AND machine_id = ?",
			)
			.bind(userId, machineId),
	]);
	return counted.results?.[0]?.sessions ?? 0;
}
