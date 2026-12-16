import type { D1Database } from "@cloudflare/workers-types";
import { session_plugin_timing } from "@onlooker/db";
import {
	BUCKETS,
	bucketOf,
	MAX_DURATION_MS,
	PLUGIN_NAME_PATTERN,
	pluginOf,
} from "@onlooker/plugin-health";
import { and, eq } from "drizzle-orm";
import type { client } from "./client.js";

/**
 * A session's plugin run times (ONL-368): validated, stored, cleared. Counts
 * per run kind only; the CLI never sends a duration list, a payload field or
 * an output, and this refuses a body that carries more.
 *
 * MAX_TIMING_KINDS and MAX_TIMING_COUNT are the CLI's own, in
 * apps/cli/src/plugin-timing.ts, and the buckets are @onlooker/plugin-health's;
 * scripts/source-guards.test.sh keeps each pair equal.
 */

/** Run kinds one session may carry. */
export const MAX_TIMING_KINDS = 32;

/** The largest count one kind may hold for one session. */
export const MAX_TIMING_COUNT = 1_000_000;

/** A run kind is an event type, held to the summary's own pattern. */
export const TIMING_KIND_PATTERN =
	/^(?=.{1,64}$)[a-z][a-z0-9_-]*(\.[a-z0-9_-]+)+$/;

export interface BucketedInput {
	runs: number;
	sum_ms: number;
	min_ms: number;
	max_ms: number;
	buckets: number[];
}

export interface KindTimingInput {
	ok?: BucketedInput;
	failed?: BucketedInput;
	skipped?: number;
	dropped?: number;
}

export type SessionTimingInput = Record<string, KindTimingInput>;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Only these keys: a body with another is not the CLI's. */
function hasOnly(value: Record<string, unknown>, keys: string[]): boolean {
	return Object.keys(value).every((key) => keys.includes(key));
}

function isCount(value: unknown, min = 0): value is number {
	return (
		Number.isSafeInteger(value) &&
		(value as number) >= min &&
		(value as number) <= MAX_TIMING_COUNT
	);
}

function isMs(value: unknown): value is number {
	return (
		Number.isSafeInteger(value) &&
		(value as number) >= 1 &&
		(value as number) <= MAX_DURATION_MS
	);
}

/**
 * Runs of one kind, internally consistent: the buckets sum to `runs`, the
 * shortest and longest runs sit in the first and last buckets that have any,
 * and the total lies between `runs` of each. A body that can't be true is
 * refused rather than stored for the estimates to trip on.
 */
export function isValidBucketed(value: unknown): value is BucketedInput {
	if (!isRecord(value)) return false;
	if (!hasOnly(value, ["runs", "sum_ms", "min_ms", "max_ms", "buckets"])) {
		return false;
	}
	const { runs, sum_ms, min_ms, max_ms, buckets } = value;
	if (!isCount(runs, 1) || !isMs(min_ms) || !isMs(max_ms)) return false;
	if (min_ms > max_ms) return false;
	if (!Number.isSafeInteger(sum_ms)) return false;
	if ((sum_ms as number) < runs * min_ms) return false;
	if ((sum_ms as number) > runs * max_ms) return false;
	if (!Array.isArray(buckets) || buckets.length !== BUCKETS) return false;
	if (!buckets.every((n) => isCount(n))) return false;
	if (buckets.reduce((sum: number, n: number) => sum + n, 0) !== runs) {
		return false;
	}
	const filled = buckets.flatMap((n: number, i: number) => (n > 0 ? [i] : []));
	return filled[0] === bucketOf(min_ms) && filled.at(-1) === bucketOf(max_ms);
}

function isValidKind(kind: string, value: unknown): boolean {
	if (!TIMING_KIND_PATTERN.test(kind)) return false;
	if (!PLUGIN_NAME_PATTERN.test(pluginOf(kind))) return false;
	if (!isRecord(value)) return false;
	if (!hasOnly(value, ["ok", "failed", "skipped", "dropped"])) return false;
	if (Object.keys(value).length === 0) return false;
	return (
		(value.ok === undefined || isValidBucketed(value.ok)) &&
		(value.failed === undefined || isValidBucketed(value.failed)) &&
		(value.skipped === undefined || isCount(value.skipped, 1)) &&
		(value.dropped === undefined || isCount(value.dropped, 1))
	);
}

/**
 * Whether `timing` is null (clear), or a map of run kinds within the CLI's
 * limits. Strict about unknown keys at every level, like `tools`: this is a
 * field whose whole point is what it leaves out. Absent is the caller's to
 * allow; it keeps what's stored.
 */
export function isValidTiming(
	value: unknown,
): value is SessionTimingInput | null {
	if (value === null) return true;
	if (!isRecord(value)) return false;
	const entries = Object.entries(value);
	return (
		entries.length > 0 &&
		entries.length <= MAX_TIMING_KINDS &&
		entries.every(([kind, timing]) => isValidKind(kind, timing))
	);
}

type Outcome = "ok" | "failed" | "skipped" | "dropped";

/** One stored row's values, before the keys. */
function rowOf(
	outcome: Outcome,
	timed: BucketedInput | undefined,
	count: number,
) {
	const buckets = timed?.buckets ?? [];
	return {
		outcome,
		runs: timed?.runs ?? count,
		sum_ms: timed?.sum_ms ?? 0,
		min_ms: timed?.min_ms ?? null,
		max_ms: timed?.max_ms ?? null,
		...Object.fromEntries(
			Array.from({ length: BUCKETS }, (_, i) => [`b${i}`, buckets[i] ?? 0]),
		),
	};
}

/**
 * The statements that make one session's stored timing `timing`: every row
 * removed, then one insert per kind and outcome. Replaced whole, like
 * session_tools, because a kind can drop out between reports. Empty for
 * absent, which keeps what's stored.
 */
export function timingStatements(
	drizzle: ReturnType<typeof client>,
	userId: string,
	machineId: string,
	sessionId: string,
	timing: SessionTimingInput | null | undefined,
) {
	if (timing === undefined) return [];
	const clear = drizzle
		.delete(session_plugin_timing)
		.where(
			and(
				eq(session_plugin_timing.machine_id, machineId),
				eq(session_plugin_timing.session_id, sessionId),
			),
		);
	const keys = {
		user_id: userId,
		machine_id: machineId,
		session_id: sessionId,
	};
	// One insert per row: twenty-three columns would cross D1's 100 bound
	// parameters at five rows in one statement.
	const inserts = Object.entries(timing ?? {}).flatMap(([kind, t]) => {
		const rows = [
			t.ok && rowOf("ok", t.ok, 0),
			t.failed && rowOf("failed", t.failed, 0),
			t.skipped && rowOf("skipped", undefined, t.skipped),
			t.dropped && rowOf("dropped", undefined, t.dropped),
		].filter((row) => !!row);
		return rows.map((row) =>
			drizzle.insert(session_plugin_timing).values({
				...keys,
				kind,
				...row,
			} as typeof session_plugin_timing.$inferInsert),
		);
	});
	return [clear, ...inserts];
}

/**
 * Clear every timing row one machine sent, and say how many sessions had
 * some.
 *
 * What `onlooker plugin-timing off` asks for. A null on a summary reaches
 * only the sessions a sync resends, the last 7 days; this reaches every one.
 */
export async function clearSessionTiming(
	db: D1Database,
	userId: string,
	machineId: string,
): Promise<number> {
	const [counted] = await db.batch<{ sessions: number }>([
		db
			.prepare(
				`SELECT COUNT(DISTINCT session_id) AS sessions
				 FROM session_plugin_timing WHERE user_id = ? AND machine_id = ?`,
			)
			.bind(userId, machineId),
		db
			.prepare(
				"DELETE FROM session_plugin_timing WHERE user_id = ? AND machine_id = ?",
			)
			.bind(userId, machineId),
	]);
	return counted.results?.[0]?.sessions ?? 0;
}
