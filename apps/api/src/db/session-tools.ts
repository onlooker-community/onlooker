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

/** A session_tools row as read back. */
export interface StoredTool {
	tool: string;
	calls: number;
	failed: number;
}

/** A session_tool_marks row as read back; `failed` is 0 or 1. */
export interface StoredMark {
	seq: number;
	at: string;
	tool: string;
	program: string | null;
	fingerprint: string;
	failed: number;
}

/** One mark as the browser reads it: no fingerprint, no seq. */
export interface ToolMarkView {
	at: string;
	tool: string;
	program: string | null;
	failed: boolean;
	/** On a failure in a run of two or more; null otherwise. */
	run: { index: number; of: number } | null;
	/** On a pass: how many failures it ended. Null when it ended none. */
	after: number | null;
}

/** Two or more failures of one tool and input in a row. */
export interface ToolRepeat {
	tool: string;
	program: string | null;
	failures: number;
	first_at: string;
	last_at: string;
	/** Null when no pass of the same tool and input ended it, or when cut. */
	recovered_at: string | null;
	/**
	 * Still open when a capped list of marks ended, so whether a pass ended it
	 * is not known: the pass may be one of the marks the CLI did not keep.
	 */
	cut: boolean;
}

/**
 * A session's tools as the single-session read returns them (ONL-355).
 * Null on the row, not here, when the session has no tool rows.
 */
export interface SessionToolsView {
	/** Calls descending, then name. */
	tools: { tool: string; calls: number; failed: number }[];
	calls: number;
	failed: number;
	marks: ToolMarkView[];
	/**
	 * Failures among `marks`. Below `failed` when the CLI capped the marks, so
	 * a reader can say the list is not the whole story.
	 */
	failure_marks: number;
	/**
	 * The CLI sent MAX_TOOL_MARKS marks, so later ones may have been dropped,
	 * passes included, even when `failure_marks` equals `failed`.
	 */
	capped: boolean;
	/** Every run of two or more, in order of `first_at`. */
	repeats: ToolRepeat[];
}

/** A run this long or longer is a loop; apps/web's lib/sessionTools.ts LOOP. */
export const LOOP_FAILURES = 3;

/** Consecutive failures of one (tool, fingerprint), as runsOf finds them. */
export interface Run {
	/** Indexes into the marks, in order. One member is a single failure. */
	members: number[];
	/** The first failure's program. */
	program: string | null;
	/** Index of the pass of the same group that ended it, or null. */
	pass: number | null;
	/** Still open at the end of a capped list, so whether it passed is not known. */
	cut: boolean;
}

/**
 * Every run in one session's marks, in the order they closed.
 *
 * `marks` must be in `seq` order. A failure extends its group's run, a pass of
 * the same group ends it. Marks of other groups in between do not break it,
 * since the fingerprint is what says "the same call again". The session page
 * and the loop trend (ONL-377) both read runs from here.
 */
export function runsOf(
	marks: Pick<StoredMark, "tool" | "fingerprint" | "failed" | "program">[],
	capped: boolean,
): Run[] {
	const open = new Map<string, Run>();
	const runs: Run[] = [];
	marks.forEach((mark, index) => {
		const key = `${mark.tool}\u0000${mark.fingerprint}`;
		const run = open.get(key);
		if (mark.failed === 1) {
			if (run) run.members.push(index);
			else
				open.set(key, {
					members: [index],
					program: mark.program,
					pass: null,
					cut: false,
				});
		} else if (run) {
			run.pass = index;
			runs.push(run);
			open.delete(key);
		}
	});
	// A run open at the end of a capped list may have ended in a pass the CLI
	// did not keep, so it is cut rather than "did not recover".
	for (const run of open.values()) runs.push({ ...run, cut: capped });
	return runs;
}

/**
 * Whether a session had a loop, and one that never passed (ONL-377). A cut
 * loop still looped, since its failures happened; it is never unrecovered,
 * since its pass may be a mark the CLI did not keep.
 */
export function loopsOf(
	marks: Pick<StoredMark, "tool" | "fingerprint" | "failed" | "program">[],
): { looped: boolean; unrecovered: boolean } {
	const loops = runsOf(marks, marks.length >= MAX_TOOL_MARKS).filter(
		(run) => run.members.length >= LOOP_FAILURES,
	);
	return {
		looped: loops.length > 0,
		unrecovered: loops.some((run) => !run.cut && run.pass === null),
	};
}

/**
 * The view of one session's stored rows. `marks` must be in `seq` order.
 * Null when there are no tool rows.
 */
export function viewOf(
	tools: StoredTool[],
	marks: StoredMark[],
): SessionToolsView | null {
	if (tools.length === 0) return null;

	const capped = marks.length >= MAX_TOOL_MARKS;
	const out: ToolMarkView[] = marks.map((mark) => ({
		at: mark.at,
		tool: mark.tool,
		program: mark.program,
		failed: mark.failed === 1,
		run: null,
		after: null,
	}));
	const repeats: (ToolRepeat & { order: number })[] = [];

	runsOf(marks, capped).forEach((run, order) => {
		const of = run.members.length;
		if (run.pass !== null) (out[run.pass] as ToolMarkView).after = of;
		if (of < 2) return;
		run.members.forEach((index, i) => {
			(out[index] as ToolMarkView).run = { index: i + 1, of };
		});
		const first = out[run.members[0] as number] as ToolMarkView;
		const last = out[run.members[of - 1] as number] as ToolMarkView;
		repeats.push({
			tool: first.tool,
			program: run.program,
			failures: of,
			first_at: first.at,
			last_at: last.at,
			recovered_at:
				run.pass === null ? null : (out[run.pass] as ToolMarkView).at,
			cut: run.cut,
			order,
		});
	});

	return {
		tools: [...tools].sort(
			(a, b) =>
				b.calls - a.calls || (a.tool < b.tool ? -1 : a.tool > b.tool ? 1 : 0),
		),
		calls: tools.reduce((sum, t) => sum + t.calls, 0),
		failed: tools.reduce((sum, t) => sum + t.failed, 0),
		marks: out,
		failure_marks: out.filter((m) => m.failed).length,
		capped,
		repeats: repeats
			.sort((a, b) =>
				a.first_at < b.first_at
					? -1
					: a.first_at > b.first_at
						? 1
						: a.order - b.order,
			)
			.map(({ order: _order, ...repeat }) => repeat),
	};
}

/**
 * One session's stored tool rows and marks, in the order `viewOf` wants them,
 * or null when it has no tool rows. The caller has already shown the session
 * is the user's; the rows are keyed by (machine, session) and carry no more.
 */
export async function readSessionTools(
	db: D1Database,
	userId: string,
	machineId: string,
	sessionId: string,
): Promise<SessionToolsView | null> {
	const [tools, marks] = await db.batch<StoredTool | StoredMark>([
		db
			.prepare(
				`SELECT tool, calls, failed FROM session_tools
				 WHERE user_id = ? AND machine_id = ? AND session_id = ?`,
			)
			.bind(userId, machineId, sessionId),
		db
			.prepare(
				`SELECT seq, at, tool, program, fingerprint, failed
				 FROM session_tool_marks
				 WHERE user_id = ? AND machine_id = ? AND session_id = ?
				 ORDER BY seq`,
			)
			.bind(userId, machineId, sessionId),
	]);
	return viewOf(
		(tools?.results ?? []) as StoredTool[],
		(marks?.results ?? []) as StoredMark[],
	);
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
