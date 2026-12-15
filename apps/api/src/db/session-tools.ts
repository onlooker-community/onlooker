import type { D1Database } from "@cloudflare/workers-types";
import { session_tool_marks, session_tools } from "@onlooker/db";
import { and, eq } from "drizzle-orm";
import type { client } from "./client.js";

/**
 * A session's tool counts and marks (ONL-355): stored, validated, cleared.
 * Names and counts only; the CLI never sends a tool's input, output, error
 * text, path or command line, and this refuses a body that carries more.
 *
 * Every constant below is the CLI's own, in apps/cli/src/tool-usage.ts;
 * scripts/source-guards.test.sh keeps each pair equal.
 */

/** Tools one session may carry, the overflow row included. */
export const MAX_TOOLS_PER_SESSION = 64;

/** The name the CLI gives every tool past the cap, merged. */
export const OTHER_TOOL = "(other)";

/** Marks one session may carry. */
export const MAX_TOOL_MARKS = 100;

/** The largest count one tool may hold for one session. */
export const MAX_TOOL_COUNT = 1_000_000;

export const TOOL_NAME_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/;
export const TOOL_PROGRAM_PATTERN = /^[a-z0-9_.+-]{1,32}$/;
export const TOOL_FINGERPRINT_PATTERN = /^[0-9a-f]{16}$/;

/** A mark's time: ISO 8601 in UTC, as the CLI sends it. */
export const TOOL_AT_PATTERN =
	/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

export interface ToolMark {
	at: string;
	tool: string;
	program?: string;
	fingerprint: string;
	failed: boolean;
}

export interface SessionToolsInput {
	by_tool: Record<string, { calls: number; failed: number }>;
	marks: ToolMark[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Only these keys: a body with another is not the CLI's. */
function hasOnly(value: Record<string, unknown>, keys: string[]): boolean {
	return Object.keys(value).every((key) => keys.includes(key));
}

function isToolName(value: unknown): boolean {
	return (
		typeof value === "string" &&
		(value === OTHER_TOOL || TOOL_NAME_PATTERN.test(value))
	);
}

function isCount(value: unknown): value is number {
	return (
		Number.isSafeInteger(value) &&
		(value as number) >= 0 &&
		(value as number) <= MAX_TOOL_COUNT
	);
}

function isValidCounts(value: unknown): boolean {
	if (!isRecord(value) || !hasOnly(value, ["calls", "failed"])) return false;
	return (
		isCount(value.calls) && isCount(value.failed) && value.failed <= value.calls
	);
}

function isValidMark(value: unknown): boolean {
	if (!isRecord(value)) return false;
	if (!hasOnly(value, ["at", "tool", "program", "fingerprint", "failed"])) {
		return false;
	}
	return (
		typeof value.at === "string" &&
		TOOL_AT_PATTERN.test(value.at) &&
		Number.isFinite(Date.parse(value.at)) &&
		isToolName(value.tool) &&
		(value.program === undefined ||
			(typeof value.program === "string" &&
				TOOL_PROGRAM_PATTERN.test(value.program))) &&
		typeof value.fingerprint === "string" &&
		TOOL_FINGERPRINT_PATTERN.test(value.fingerprint) &&
		typeof value.failed === "boolean"
	);
}

/**
 * Whether `tools` is null (clear), or an object of exactly `by_tool` and
 * `marks`, within the CLI's limits. Strict about unknown keys, unlike the
 * summary around it: this is the one field whose whole point is what it
 * leaves out. Absent is the caller's to allow; it keeps what's stored.
 */
export function isValidTools(
	value: unknown,
): value is SessionToolsInput | null {
	if (value === null) return true;
	if (!isRecord(value) || !hasOnly(value, ["by_tool", "marks"])) return false;
	const { by_tool, marks } = value;
	if (!isRecord(by_tool) || !Array.isArray(marks)) return false;
	const entries = Object.entries(by_tool);
	return (
		entries.length <= MAX_TOOLS_PER_SESSION &&
		entries.every(
			([tool, counts]) => isToolName(tool) && isValidCounts(counts),
		) &&
		marks.length <= MAX_TOOL_MARKS &&
		marks.every(isValidMark)
	);
}

/**
 * The statements that make one session's stored tools `tools`: every row
 * removed, then one insert per tool and per mark. Replaced whole, like
 * session_usage, because a tool can drop out between reports. Empty for
 * absent, which keeps what's stored.
 */
export function toolsStatements(
	drizzle: ReturnType<typeof client>,
	userId: string,
	machineId: string,
	sessionId: string,
	tools: SessionToolsInput | null | undefined,
) {
	if (tools === undefined) return [];
	const clearTools = drizzle
		.delete(session_tools)
		.where(
			and(
				eq(session_tools.machine_id, machineId),
				eq(session_tools.session_id, sessionId),
			),
		);
	const clearMarks = drizzle
		.delete(session_tool_marks)
		.where(
			and(
				eq(session_tool_marks.machine_id, machineId),
				eq(session_tool_marks.session_id, sessionId),
			),
		);
	// One insert per row: nine parameters a mark would cross D1's 100 at
	// eleven marks in one statement.
	const toolInserts = Object.entries(tools?.by_tool ?? {}).map(
		([tool, counts]) =>
			drizzle.insert(session_tools).values({
				user_id: userId,
				machine_id: machineId,
				session_id: sessionId,
				tool,
				calls: counts.calls,
				failed: counts.failed,
			}),
	);
	const markInserts = (tools?.marks ?? []).map((mark, seq) =>
		drizzle.insert(session_tool_marks).values({
			user_id: userId,
			machine_id: machineId,
			session_id: sessionId,
			seq,
			at: mark.at,
			tool: mark.tool,
			program: mark.program ?? null,
			fingerprint: mark.fingerprint,
			failed: mark.failed ? 1 : 0,
		}),
	);
	return [clearTools, clearMarks, ...toolInserts, ...markInserts];
}

/**
 * Clear every tool row one machine sent, and say how many sessions had some.
 *
 * What `onlooker tool-usage off` asks for. A null on a summary reaches only
 * the sessions a sync resends, the last 7 days; this reaches every one.
 */
export async function clearSessionTools(
	db: D1Database,
	userId: string,
	machineId: string,
): Promise<number> {
	const [counted] = await db.batch<{ sessions: number }>([
		db
			.prepare(
				`SELECT COUNT(DISTINCT session_id) AS sessions FROM (
				   SELECT session_id FROM session_tools
				    WHERE user_id = ? AND machine_id = ?
				   UNION
				   SELECT session_id FROM session_tool_marks
				    WHERE user_id = ? AND machine_id = ?)`,
			)
			.bind(userId, machineId, userId, machineId),
		db
			.prepare("DELETE FROM session_tools WHERE user_id = ? AND machine_id = ?")
			.bind(userId, machineId),
		db
			.prepare(
				"DELETE FROM session_tool_marks WHERE user_id = ? AND machine_id = ?",
			)
			.bind(userId, machineId),
	]);
	return counted.results?.[0]?.sessions ?? 0;
}
