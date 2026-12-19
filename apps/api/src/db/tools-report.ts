import type { D1Database } from "@cloudflare/workers-types";
import { dayOf, readFrom, weekOf, windowWeeks } from "../utils/weeks.js";
import { gitColumn, parseGit, type SessionGitView } from "./session-git.js";
import {
	type ProjectFilter,
	projectFilterClause,
} from "./session-summaries.js";
import { loopsOf, MAX_TOOL_MARKS, OTHER_TOOL } from "./session-tools.js";
import type { SpendPeriod } from "./session-usage.js";

/**
 * How a user's tool calls went (ONL-377): failure rates per tool, Bash
 * failures by program, steering load and a weekly trend of loops. Sums and
 * counts only, read from session_tools, session_tool_marks, session_git and
 * the summaries; the browser divides and writes the sentences.
 *
 * A program is recorded only on a failing mark, so there is no call count per
 * program and no rate: `programs` is failures. Unknown is not zero: a session
 * missing a ratio's side is counted under the first reason it fails.
 *
 * See docs/superpowers/specs/2026-12-18-derived-metrics-design.md.
 */

/** Named tools the report lists; the rest fold into OTHER_TOOL. */
export const MAX_REPORT_TOOLS = 20;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface ToolTotal {
	tool: string;
	calls: number;
	failed: number;
	sessions: number;
}

export interface ProgramFailures {
	/** Null for a program not on the CLI's list. */
	program: string | null;
	failures: number;
	sessions: number;
}

export interface LoopWeek {
	week_start: string;
	/** Sessions with tool rows on record: the trend's denominator. */
	sessions: number;
	/** Of those, sessions with a run of LOOP_FAILURES or more. */
	looped: number;
	/** Of those, sessions with a loop that ended without a pass, and not cut. */
	unrecovered: number;
}

export interface ToolsReport {
	days: SpendPeriod;
	from: string;
	to: string;
	sessions_in_period: number;
	sessions_with_tools: number;
	/** Most calls first, then name; OTHER_TOOL last when there is one. */
	tools: ToolTotal[];
	programs: {
		/** Most failures first. */
		failures: ProgramFailures[];
		/** Every failed Bash call, which the marks are a part of. */
		bash_failed: number;
		/** Sessions whose marks hit the CLI's cap, so their counts run low. */
		capped_sessions: number;
	};
	steering: {
		per_call: {
			sessions: number;
			prompts: number;
			calls: number;
			left_out: { no_tools: number; spawned: number; no_prompts: number };
		};
		per_commit: {
			sessions: number;
			prompts: number;
			commits: number;
			left_out: {
				spawned: number;
				no_prompts: number;
				no_git: number;
				commits_unknown: number;
				other_repository: number;
			};
		};
	};
	/** The twelve weeks, oldest first, whatever `days` is. */
	loops: LoopWeek[];
}

/** One period session, parsed. */
export interface PeriodRow {
	machine_id: string;
	prompts: number;
	subordinate: number | null;
	git: SessionGitView | null;
	/** Null when the session has no tool rows. */
	tools: { tool: string; calls: number; failed: number }[] | null;
	/** One entry per failing Bash mark. */
	bash_programs: (string | null)[];
	/** How many marks the session has. */
	marks: number;
}

/** One window session: its marks as [seq, tool, fingerprint, failed]. */
export interface LoopRow {
	started_at: string;
	has_tools: boolean;
	marks: [number, string, string, number][];
}

function inProjects(row: PeriodRow, projects: ProjectFilter[]): boolean {
	return projects.some(
		(p) =>
			p.key === row.git?.project_key &&
			(p.machineId === null || p.machineId === row.machine_id),
	);
}

function totalsOf(period: PeriodRow[]): ToolTotal[] {
	const named = new Map<string, ToolTotal>();
	for (const row of period) {
		for (const t of row.tools ?? []) {
			if (t.tool === OTHER_TOOL) continue;
			const total = named.get(t.tool) ?? {
				tool: t.tool,
				calls: 0,
				failed: 0,
				sessions: 0,
			};
			total.calls += t.calls;
			total.failed += t.failed;
			total.sessions += 1;
			named.set(t.tool, total);
		}
	}
	const ranked = [...named.values()].sort(
		(a, b) =>
			b.calls - a.calls || (a.tool < b.tool ? -1 : a.tool > b.tool ? 1 : 0),
	);
	const kept = ranked.slice(0, MAX_REPORT_TOOLS);
	const keptNames = new Set(kept.map((t) => t.tool));

	// Every session's rows past the cap, its own OTHER_TOOL included, counted
	// once per session.
	const other: ToolTotal = {
		tool: OTHER_TOOL,
		calls: 0,
		failed: 0,
		sessions: 0,
	};
	for (const row of period) {
		const rest = (row.tools ?? []).filter((t) => !keptNames.has(t.tool));
		if (rest.length === 0) continue;
		other.sessions += 1;
		for (const t of rest) {
			other.calls += t.calls;
			other.failed += t.failed;
		}
	}
	return other.sessions > 0 ? [...kept, other] : kept;
}

function programsOf(period: PeriodRow[]): ToolsReport["programs"] {
	const byProgram = new Map<string | null, ProgramFailures>();
	let bashFailed = 0;
	let capped = 0;
	for (const row of period) {
		bashFailed += (row.tools ?? [])
			.filter((t) => t.tool === "Bash")
			.reduce((sum, t) => sum + t.failed, 0);
		if (row.marks >= MAX_TOOL_MARKS) capped += 1;
		const seen = new Set<string | null>();
		for (const program of row.bash_programs) {
			const entry = byProgram.get(program) ?? {
				program,
				failures: 0,
				sessions: 0,
			};
			entry.failures += 1;
			if (!seen.has(program)) entry.sessions += 1;
			seen.add(program);
			byProgram.set(program, entry);
		}
	}
	const failures = [...byProgram.values()].sort(
		(a, b) =>
			b.failures - a.failures ||
			// Off the list last among equals, then by name.
			(a.program === null ? 1 : 0) - (b.program === null ? 1 : 0) ||
			(a.program ?? "").localeCompare(b.program ?? ""),
	);
	return { failures, bash_failed: bashFailed, capped_sessions: capped };
}

function steeringOf(
	period: PeriodRow[],
	projects: ProjectFilter[],
): ToolsReport["steering"] {
	const s: ToolsReport["steering"] = {
		per_call: {
			sessions: 0,
			prompts: 0,
			calls: 0,
			left_out: { no_tools: 0, spawned: 0, no_prompts: 0 },
		},
		per_commit: {
			sessions: 0,
			prompts: 0,
			commits: 0,
			left_out: {
				spawned: 0,
				no_prompts: 0,
				no_git: 0,
				commits_unknown: 0,
				other_repository: 0,
			},
		},
	};
	for (const row of period) {
		const spawned = row.subordinate === 1;
		// A recorded 0 can be a hook that never fired, so it is unknown here.
		const prompted = row.prompts > 0;

		if (row.tools === null) s.per_call.left_out.no_tools += 1;
		else if (spawned) s.per_call.left_out.spawned += 1;
		else if (!prompted) s.per_call.left_out.no_prompts += 1;
		else {
			s.per_call.sessions += 1;
			s.per_call.prompts += row.prompts;
			s.per_call.calls += row.tools.reduce((sum, t) => sum + t.calls, 0);
		}

		const out = s.per_commit.left_out;
		if (spawned) out.spawned += 1;
		else if (!prompted) out.no_prompts += 1;
		else if (row.git === null) out.no_git += 1;
		else if (row.git.commits_during === null) out.commits_unknown += 1;
		else if (projects.length > 0 && !inProjects(row, projects)) {
			out.other_repository += 1;
		} else {
			s.per_commit.sessions += 1;
			s.per_commit.prompts += row.prompts;
			s.per_commit.commits += row.git.commits_during;
		}
	}
	return s;
}

function loopWeeks(loops: LoopRow[], weeks: string[], tz: string): LoopWeek[] {
	const byWeek = new Map(
		weeks.map((week_start) => [
			week_start,
			{ week_start, sessions: 0, looped: 0, unrecovered: 0 },
		]),
	);
	for (const row of loops) {
		if (!row.has_tools) continue;
		const week = byWeek.get(weekOf(new Date(row.started_at), tz));
		// Read a few hours early, so a session can fall before the window.
		if (!week) continue;
		week.sessions += 1;
		const marks = [...row.marks]
			.sort((a, b) => a[0] - b[0])
			.map(([, tool, fingerprint, failed]) => ({
				tool,
				fingerprint,
				failed,
				program: null,
			}));
		const { looped, unrecovered } = loopsOf(marks);
		if (looped) week.looped += 1;
		if (unrecovered) week.unrecovered += 1;
	}
	return [...byWeek.values()];
}

/** The report from rows already read; pure, so the folds are tested alone. */
export function toolsReport(input: {
	period: PeriodRow[];
	loops: LoopRow[];
	weeks: string[];
	tz: string;
	projects: ProjectFilter[];
}): Omit<ToolsReport, "days" | "from" | "to"> {
	return {
		sessions_in_period: input.period.length,
		sessions_with_tools: input.period.filter((row) => row.tools !== null)
			.length,
		tools: totalsOf(input.period),
		programs: programsOf(input.period),
		steering: steeringOf(input.period, input.projects),
		loops: loopWeeks(input.loops, input.weeks, input.tz),
	};
}

/**
 * The period read's columns over session_summaries aliased `s`: each a
 * correlated read by (machine_id, session_id), so through each table's
 * per-session index. Exported for the query-plan test.
 */
export const PERIOD_COLUMNS = `s.machine_id, s.started_at, s.prompts, s.subordinate,
	${gitColumn("s")} AS git,
	(SELECT json_group_array(json_array(t.tool, t.calls, t.failed))
	   FROM session_tools t
	  WHERE t.machine_id = s.machine_id AND t.session_id = s.session_id) AS tools,
	(SELECT json_group_array(m.program)
	   FROM session_tool_marks m
	  WHERE m.machine_id = s.machine_id AND m.session_id = s.session_id
	    AND m.tool = 'Bash' AND m.failed = 1) AS bash_programs,
	(SELECT COUNT(*) FROM session_tool_marks m
	  WHERE m.machine_id = s.machine_id AND m.session_id = s.session_id) AS marks`;

/**
 * The loop read's columns. Marks carry `seq` because json_group_array's order
 * is not guaranteed; toolsReport sorts by it.
 */
export const LOOP_COLUMNS = `s.started_at,
	EXISTS (SELECT 1 FROM session_tools t
	         WHERE t.machine_id = s.machine_id
	           AND t.session_id = s.session_id) AS has_tools,
	(SELECT json_group_array(json_array(m.seq, m.tool, m.fingerprint, m.failed))
	   FROM session_tool_marks m
	  WHERE m.machine_id = s.machine_id AND m.session_id = s.session_id) AS marks`;

interface PeriodSql {
	machine_id: string;
	started_at: string;
	prompts: number;
	subordinate: number | null;
	git: string | null;
	tools: string;
	bash_programs: string;
	marks: number;
}

interface LoopSql {
	started_at: string;
	has_tools: number;
	marks: string;
}

/**
 * The filters' WHERE over session_summaries aliased `s`, alone in FROM so the
 * project clause's unqualified columns are its own, as readSpend does.
 */
function whereOf(
	userId: string,
	since: string,
	machineId: string | null | undefined,
	projects: ProjectFilter[],
): { sql: string; binds: unknown[] } {
	const binds: unknown[] = [userId, since];
	let sql = "s.user_id = ? AND s.started_at >= ?";
	if (machineId) {
		sql += " AND s.machine_id = ?";
		binds.push(machineId);
	}
	if (projects.length > 0) {
		const clause = projectFilterClause(userId, projects);
		sql += ` AND ${clause.sql}`;
		binds.push(...clause.binds);
	}
	return { sql, binds };
}

/**
 * Two reads, both through session_summaries_user_started_idx and then each
 * table's per-session index: the period's sessions with their tool sums,
 * Bash failure programs and git, and the twelve weeks' marks for loops.
 */
export async function readTools(
	db: D1Database,
	userId: string,
	opts: {
		days: SpendPeriod;
		tz: string;
		now?: Date;
		machineId?: string | null;
		projects?: ProjectFilter[];
	},
): Promise<ToolsReport> {
	const now = opts.now ?? new Date();
	const projects = opts.projects ?? [];
	const to = dayOf(now, opts.tz);
	const from = new Date(
		Date.parse(`${to}T00:00:00Z`) - (opts.days - 1) * DAY_MS,
	)
		.toISOString()
		.slice(0, 10);
	const weeks = windowWeeks(now, opts.tz);

	const period = whereOf(userId, readFrom(from), opts.machineId, projects);
	const window = whereOf(userId, readFrom(weeks[0]), opts.machineId, projects);

	const [periodRows, loopRows] = await db.batch<PeriodSql | LoopSql>([
		db
			.prepare(
				`SELECT ${PERIOD_COLUMNS} FROM session_summaries s WHERE ${period.sql}`,
			)
			.bind(...period.binds),
		db
			.prepare(
				`SELECT ${LOOP_COLUMNS} FROM session_summaries s WHERE ${window.sql}`,
			)
			.bind(...window.binds),
	]);

	const inPeriod = ((periodRows?.results ?? []) as PeriodSql[])
		.filter((row) => dayOf(new Date(row.started_at), opts.tz) >= from)
		.map((row): PeriodRow => {
			const tools = JSON.parse(row.tools) as [string, number, number][];
			return {
				machine_id: row.machine_id,
				prompts: row.prompts,
				subordinate: row.subordinate,
				git: parseGit(row.git, row.machine_id),
				tools:
					tools.length === 0
						? null
						: tools.map(([tool, calls, failed]) => ({ tool, calls, failed })),
				bash_programs: JSON.parse(row.bash_programs) as (string | null)[],
				marks: row.marks,
			};
		});
	const loops = ((loopRows?.results ?? []) as LoopSql[]).map(
		(row): LoopRow => ({
			started_at: row.started_at,
			has_tools: row.has_tools === 1,
			marks: JSON.parse(row.marks) as LoopRow["marks"],
		}),
	);

	return {
		days: opts.days,
		from,
		to,
		...toolsReport({
			period: inPeriod,
			loops,
			weeks,
			tz: opts.tz,
			projects,
		}),
	};
}
