import type { D1Database } from "@cloudflare/workers-types";
import { branch_status, session_git } from "@onlooker/db";
import { and, eq } from "drizzle-orm";
import { weekOf } from "../utils/weeks.js";
import type { client } from "./client.js";

/**
 * A session's branch and commit counts, and each branch's merged status
 * (ONL-360): stored, validated, cleared, read.
 *
 * Facts and verdicts are kept apart. session_git holds what the machine
 * worked out about the session, once; branch_status holds whether a branch
 * has reached main, which changes, with when a machine last checked.
 *
 * Every constant below is the CLI's own, in apps/cli/src/git-context.ts;
 * scripts/source-guards.test.sh keeps each pair equal.
 */

/** A branch name the CLI sends; it sends no git data for any other. */
export const BRANCH_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/+#@,=-]{0,199}$/;

/** The largest commit count one session may carry. */
export const MAX_GIT_COUNT = 1_000_000;

/** Branch statuses in one request; the CLI pages to this. */
export const MAX_BRANCH_STATUSES = 200;

const HEAD_PATTERN = /^[0-9a-f]{12}$/;
const PROJECT_KEY_PATTERN = /^[0-9a-f]{12}$/;
const AT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

export const BRANCH_STATES = [
	"merged",
	"open",
	"deleted",
	"unknown",
	"default",
] as const;
export type BranchState = (typeof BRANCH_STATES)[number];

/** `git` on one session summary, as the CLI sends it. */
export interface SessionGitInput {
	project: string;
	branch: string | null;
	commits_during: number | null;
	ahead_of_default: number | null;
	head: string | null;
}

/** One branch status, as the CLI sends it. */
export interface BranchStatusInput {
	project: string;
	basis: "remote" | "root";
	branch: string;
	state: BranchState;
	merged_at: string | null;
	checked_at: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Exactly these keys: a body with another, or missing one, is not the CLI's. */
function hasExactly(value: Record<string, unknown>, keys: string[]): boolean {
	const own = Object.keys(value);
	return own.length === keys.length && keys.every((key) => key in value);
}

function isCountOrNull(value: unknown): boolean {
	return (
		value === null ||
		(Number.isSafeInteger(value) &&
			(value as number) >= 0 &&
			(value as number) <= MAX_GIT_COUNT)
	);
}

function isTime(value: unknown): value is string {
	return (
		typeof value === "string" &&
		AT_PATTERN.test(value) &&
		Number.isFinite(Date.parse(value))
	);
}

/**
 * Whether `git` is null (clear) or exactly the five fields, within limits,
 * naming a project the same summary counted. Strict about unknown keys, as
 * `tools` is: this field's whole point is what it leaves out. Absent is the
 * caller's to allow; it keeps what's stored.
 */
export function isValidGit(
	value: unknown,
	countsByProject: unknown,
): value is SessionGitInput | null {
	if (value === null) return true;
	if (
		!isRecord(value) ||
		!hasExactly(value, [
			"project",
			"branch",
			"commits_during",
			"ahead_of_default",
			"head",
		])
	) {
		return false;
	}
	return (
		typeof value.project === "string" &&
		PROJECT_KEY_PATTERN.test(value.project) &&
		isRecord(countsByProject) &&
		Object.hasOwn(countsByProject, value.project) &&
		(value.branch === null ||
			(typeof value.branch === "string" &&
				BRANCH_PATTERN.test(value.branch))) &&
		isCountOrNull(value.commits_during) &&
		isCountOrNull(value.ahead_of_default) &&
		(value.head === null ||
			(typeof value.head === "string" && HEAD_PATTERN.test(value.head)))
	);
}

/** Whether `value` is one branch status within the CLI's limits. */
export function isValidBranchStatus(
	value: unknown,
): value is BranchStatusInput {
	if (
		!isRecord(value) ||
		!hasExactly(value, [
			"project",
			"basis",
			"branch",
			"state",
			"merged_at",
			"checked_at",
		])
	) {
		return false;
	}
	return (
		typeof value.project === "string" &&
		PROJECT_KEY_PATTERN.test(value.project) &&
		(value.basis === "remote" || value.basis === "root") &&
		typeof value.branch === "string" &&
		BRANCH_PATTERN.test(value.branch) &&
		(BRANCH_STATES as readonly unknown[]).includes(value.state) &&
		(value.merged_at === null || isTime(value.merged_at)) &&
		// Only a merge has a date.
		(value.state === "merged" || value.merged_at === null) &&
		isTime(value.checked_at)
	);
}

/**
 * The statements that make one session's stored git context `git`: the row
 * removed, then one insert. Empty for absent, which keeps what's stored.
 * `basis` is the summary's own for the project, already validated.
 */
export function gitStatements(
	drizzle: ReturnType<typeof client>,
	userId: string,
	machineId: string,
	sessionId: string,
	git: SessionGitInput | null | undefined,
	basis: "remote" | "root" | undefined,
) {
	if (git === undefined) return [];
	const clear = drizzle
		.delete(session_git)
		.where(
			and(
				eq(session_git.machine_id, machineId),
				eq(session_git.session_id, sessionId),
			),
		);
	if (git === null || !basis) return [clear];
	return [
		clear,
		drizzle.insert(session_git).values({
			user_id: userId,
			machine_id: machineId,
			session_id: sessionId,
			project_key: git.project,
			basis,
			branch: git.branch,
			commits_during: git.commits_during,
			ahead_of_default: git.ahead_of_default,
			head: git.head,
		}),
	];
}

/**
 * Store one machine's branch statuses, replacing what it said before about
 * the same (project, branch). Another machine's rows stay: a reader decides
 * between them.
 */
export async function putBranchStatuses(
	drizzle: ReturnType<typeof client>,
	userId: string,
	machineId: string,
	statuses: BranchStatusInput[],
): Promise<void> {
	if (statuses.length === 0) return;
	const statements = statuses.map((status) =>
		drizzle
			.insert(branch_status)
			.values({
				user_id: userId,
				machine_id: machineId,
				project_key: status.project,
				basis: status.basis,
				branch: status.branch,
				state: status.state,
				merged_at: status.merged_at,
				checked_at: status.checked_at,
			})
			.onConflictDoUpdate({
				target: [
					branch_status.branch,
					branch_status.machine_id,
					branch_status.project_key,
				],
				set: {
					user_id: userId,
					basis: status.basis,
					state: status.state,
					merged_at: status.merged_at,
					checked_at: status.checked_at,
				},
			}),
	);
	await drizzle.batch(
		statements as [
			(typeof statements)[number],
			...(typeof statements)[number][],
		],
	);
}

/**
 * Clear every git row one machine sent, and say how many sessions had one.
 *
 * What `onlooker git-context off` asks for. Its branch statuses go too: they
 * name branches, and the setting is what allowed sending them.
 */
export async function clearGitContext(
	db: D1Database,
	userId: string,
	machineId: string,
): Promise<number> {
	const [counted] = await db.batch<{ sessions: number }>([
		db
			.prepare(
				"SELECT COUNT(*) AS sessions FROM session_git WHERE user_id = ? AND machine_id = ?",
			)
			.bind(userId, machineId),
		db
			.prepare("DELETE FROM session_git WHERE user_id = ? AND machine_id = ?")
			.bind(userId, machineId),
		db
			.prepare("DELETE FROM branch_status WHERE user_id = ? AND machine_id = ?")
			.bind(userId, machineId),
	]);
	return counted.results?.[0]?.sessions ?? 0;
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

/**
 * A session's git context as a browser reads it. Never the head: it exists
 * to match merges and nothing shows it.
 */
export interface SessionGitView {
	project_key: string;
	/** The machine a root key belongs to, for the project's link; null for remote. */
	project_machine_id: string | null;
	branch: string | null;
	commits_during: number | null;
	ahead_of_default: number | null;
}

/**
 * A SELECT column holding a session's git context as JSON, or NULL. Read by
 * the list and the single read alike, like usageColumn. No `head`.
 */
export function gitColumn(alias: string): string {
	return `(SELECT json_object('project_key', g.project_key, 'basis', g.basis,
			'branch', g.branch, 'commits_during', g.commits_during,
			'ahead_of_default', g.ahead_of_default)
		FROM session_git g
		WHERE g.machine_id = ${alias}.machine_id AND g.session_id = ${alias}.session_id)`;
}

/** gitColumn's text as the view, or null when the session has none. */
export function parseGit(
	text: string | null | undefined,
	machineId: string,
): SessionGitView | null {
	if (!text) return null;
	const stored = JSON.parse(text) as {
		project_key: string;
		basis: string;
		branch: string | null;
		commits_during: number | null;
		ahead_of_default: number | null;
	};
	return {
		project_key: stored.project_key,
		project_machine_id: stored.basis === "root" ? machineId : null,
		branch: stored.branch,
		commits_during: stored.commits_during,
		ahead_of_default: stored.ahead_of_default,
	};
}

/** A branch's status, as decided between the machines that reported it. */
export interface BranchStatusView {
	state: BranchState;
	merged_at: string | null;
	checked_at: string | null;
}

interface StoredStatus {
	branch: string;
	state: BranchState;
	merged_at: string | null;
	checked_at: string;
}

/**
 * One branch's status from every machine's row: the newest "merged" if any
 * machine saw a merge, since a machine that hasn't fetched can't have; else
 * the newest row. Unknown, never open, when no machine has said.
 */
export function decideStatus(rows: StoredStatus[]): BranchStatusView {
	const newest = (list: StoredStatus[]) =>
		list.reduce<StoredStatus | null>(
			(best, row) => (!best || row.checked_at > best.checked_at ? row : best),
			null,
		);
	const pick =
		newest(rows.filter((row) => row.state === "merged")) ?? newest(rows);
	return pick
		? {
				state: pick.state,
				merged_at: pick.merged_at,
				checked_at: pick.checked_at,
			}
		: { state: "unknown", merged_at: null, checked_at: null };
}

/**
 * Which rows are one project's: a remote key on any machine, a root key on
 * its own machine only. `prefix` is the table alias.
 */
function projectClause(
	prefix: string,
	key: string,
	rootMachine: string | null,
): { sql: string; binds: string[] } {
	return rootMachine
		? {
				sql: `${prefix}.project_key = ? AND (${prefix}.basis = 'remote' OR (${prefix}.basis = 'root' AND ${prefix}.machine_id = ?))`,
				binds: [key, rootMachine],
			}
		: {
				sql: `${prefix}.project_key = ? AND ${prefix}.basis = 'remote'`,
				binds: [key],
			};
}

/** Every machine's statuses for these branches of one project, decided. */
async function readStatuses(
	db: D1Database,
	userId: string,
	key: string,
	rootMachine: string | null,
): Promise<Map<string, BranchStatusView>> {
	const project = projectClause("b", key, rootMachine);
	const { results } = await db
		.prepare(
			`SELECT b.branch, b.state, b.merged_at, b.checked_at
			   FROM branch_status b
			  WHERE b.user_id = ? AND ${project.sql}`,
		)
		.bind(userId, ...project.binds)
		.all<StoredStatus>();
	const byBranch = new Map<string, StoredStatus[]>();
	for (const row of results ?? []) {
		byBranch.set(row.branch, [...(byBranch.get(row.branch) ?? []), row]);
	}
	return new Map(
		[...byBranch].map(([branch, rows]) => [branch, decideStatus(rows)]),
	);
}

/** One session on a branch, enough to link to it and say what it did. */
export interface BranchSession {
	machine_id: string;
	session_id: string;
	started_at: string;
	ended_at: string | null;
	title: string | null;
	commits_during: number | null;
}

/** Every session on one branch of one project, for Session detail. */
export interface BranchSessions {
	/** Oldest first, at most MAX_BRANCH_SESSIONS. */
	sessions: BranchSession[];
	/** How many there are, past the cap included. */
	total: number;
	minutes: number;
	/** Ahead of the default at the newest session that could say; null if none. */
	commits: number | null;
}

export const MAX_BRANCH_SESSIONS = 50;

/** Whole minutes between a session's start and end, 0 while it runs. */
const MINUTES = `CASE WHEN s.ended_at IS NULL THEN 0
	ELSE MAX(0, (julianday(s.ended_at) - julianday(s.started_at)) * 1440) END`;

/**
 * A session's branch: its status and its sessions. Null when the session
 * has no branch on record.
 */
export async function readBranchContext(
	db: D1Database,
	userId: string,
	git: SessionGitView,
): Promise<{ status: BranchStatusView; sessions: BranchSessions } | null> {
	if (git.branch === null) return null;
	const project = projectClause("g", git.project_key, git.project_machine_id);
	const binds = [userId, ...project.binds, git.branch];
	const where = `g.user_id = ? AND ${project.sql} AND g.branch = ?`;
	const newest = projectClause("g2", git.project_key, git.project_machine_id);
	const [rows, totals, statuses] = await Promise.all([
		db
			.prepare(
				`SELECT s.machine_id, s.session_id, s.started_at, s.ended_at, s.title,
				        g.commits_during
				   FROM session_git g
				   JOIN session_summaries s
				     ON s.machine_id = g.machine_id AND s.session_id = g.session_id
				  WHERE ${where}
				  ORDER BY s.started_at ASC, s.machine_id ASC, s.session_id ASC
				  LIMIT ${MAX_BRANCH_SESSIONS}`,
			)
			.bind(...binds)
			.all<BranchSession>(),
		db
			.prepare(
				`SELECT COUNT(*) AS total, SUM(${MINUTES}) AS minutes,
				        (SELECT g2.ahead_of_default
				           FROM session_git g2
				           JOIN session_summaries s2
				             ON s2.machine_id = g2.machine_id AND s2.session_id = g2.session_id
				          WHERE g2.user_id = ? AND ${newest.sql} AND g2.branch = ?
				            AND g2.ahead_of_default IS NOT NULL
				          ORDER BY s2.started_at DESC LIMIT 1) AS commits
				   FROM session_git g
				   JOIN session_summaries s
				     ON s.machine_id = g.machine_id AND s.session_id = g.session_id
				  WHERE ${where}`,
			)
			.bind(userId, ...newest.binds, git.branch, ...binds)
			.first<{
				total: number;
				minutes: number | null;
				commits: number | null;
			}>(),
		readStatuses(db, userId, git.project_key, git.project_machine_id),
	]);
	return {
		status: statuses.get(git.branch) ?? decideStatus([]),
		sessions: {
			sessions: rows.results ?? [],
			total: totals?.total ?? 0,
			minutes: Math.round(totals?.minutes ?? 0),
			commits: totals?.commits ?? null,
		},
	};
}

// ---------------------------------------------------------------------------
// The project timeline
// ---------------------------------------------------------------------------

export const TIMELINE_PERIODS = [7, 30, 180] as const;
export type TimelinePeriod = (typeof TIMELINE_PERIODS)[number];

/** Session links per branch; the counts include every session. */
export const MAX_TIMELINE_LINKS = 30;

export interface TimelineSession {
	machine_id: string;
	session_id: string;
	started_at: string;
	ended_at: string | null;
	commits_during: number | null;
}

export interface TimelineBranch {
	branch: string;
	state: BranchState;
	merged_at: string | null;
	checked_at: string | null;
	first_at: string;
	last_at: string;
	session_count: number;
	minutes: number;
	/** Commits ahead of the default at its newest session; null if unknown. */
	commits: number | null;
	/** Newest first, at most MAX_TIMELINE_LINKS. */
	sessions: TimelineSession[];
}

export interface Timeline {
	days: TimelinePeriod;
	tz: string;
	totals: {
		sessions: number;
		minutes: number;
		/** Sessions in the period with git context on record. */
		sessions_with_git: number;
		/** Every count known in the period; null when none was. */
		commits: number | null;
		/** False when some branch or main had no count to add. */
		commits_complete: boolean;
		branches_merged: number;
		branches_open: number;
		merged_sessions: number;
		/** Null when no merged branch had a count. */
		merged_commits: number | null;
	};
	/** Newest week first; each branch sits in the week of its last session. */
	weeks: { week: string; branches: TimelineBranch[] }[];
	/** Sessions on the default branch itself; null when there were none. */
	main: {
		branch: string;
		session_count: number;
		minutes: number;
		/** The sum of commits made, only when every session's was known. */
		commits: number | null;
		sessions: TimelineSession[];
	} | null;
}

interface BranchRow {
	branch: string;
	session_count: number;
	minutes: number | null;
	first_at: string;
	last_at: string;
	counted: number;
	commits_sum: number | null;
	ahead: number | null;
}

/**
 * One project's branches over a period, grouped by the reader's week.
 *
 * The counting happens in D1: one statement totals the period, one groups its
 * sessions by branch, one takes each branch's newest links. Only the week a
 * branch falls in is worked out here, because it needs the reader's zone,
 * which SQLite has no notion of (utils/weeks.ts).
 *
 * `rootMachine` is the machine a root key belongs to, from the page's own
 * `?machine=`; `machineId` narrows the sessions to one machine. For a root
 * key the two are the same machine.
 */
export async function readTimeline(
	db: D1Database,
	userId: string,
	opts: {
		key: string;
		days: TimelinePeriod;
		tz: string;
		machineId: string | null;
		now?: Date;
	},
): Promise<Timeline> {
	const now = opts.now ?? new Date();
	const since = new Date(now.getTime() - opts.days * 86_400_000).toISOString();
	const project = projectClause("p", opts.key, opts.machineId);
	const machine = opts.machineId ? " AND s.machine_id = ?" : "";
	const rows = `WITH rows AS (
		SELECT s.machine_id, s.session_id, s.started_at, s.ended_at,
		       g.branch, g.commits_during, g.ahead_of_default,
		       g.session_id IS NOT NULL AS has_git,
		       ${MINUTES} AS minutes
		  FROM session_projects p
		  JOIN session_summaries s
		    ON s.machine_id = p.machine_id AND s.session_id = p.session_id
		  LEFT JOIN session_git g
		    ON g.machine_id = s.machine_id AND g.session_id = s.session_id
		   AND g.project_key = p.project_key
		 WHERE p.user_id = ? AND ${project.sql} AND s.started_at >= ?${machine})`;
	const binds = [
		userId,
		...project.binds,
		since,
		...(opts.machineId ? [opts.machineId] : []),
	];

	const [totalsRow, branchRows, linkRows, statuses] = await Promise.all([
		db
			.prepare(
				`${rows} SELECT COUNT(*) AS sessions, SUM(minutes) AS minutes,
				        SUM(has_git) AS sessions_with_git FROM rows`,
			)
			.bind(...binds)
			.first<{
				sessions: number;
				minutes: number | null;
				sessions_with_git: number | null;
			}>(),
		db
			.prepare(
				`${rows} SELECT r.branch, COUNT(*) AS session_count,
				        SUM(r.minutes) AS minutes, MIN(r.started_at) AS first_at,
				        MAX(r.started_at) AS last_at,
				        COUNT(r.commits_during) AS counted,
				        SUM(r.commits_during) AS commits_sum,
				        (SELECT r2.ahead_of_default FROM rows r2
				          WHERE r2.branch = r.branch AND r2.ahead_of_default IS NOT NULL
				          ORDER BY r2.started_at DESC LIMIT 1) AS ahead
				   FROM rows r
				  WHERE r.has_git AND r.branch IS NOT NULL
				  GROUP BY r.branch`,
			)
			.bind(...binds)
			.all<BranchRow>(),
		db
			.prepare(
				`${rows} SELECT machine_id, session_id, started_at, ended_at,
				        commits_during, branch FROM (
				   SELECT *, ROW_NUMBER() OVER (
				            PARTITION BY branch
				            ORDER BY started_at DESC, machine_id DESC, session_id DESC
				          ) AS n
				     FROM rows WHERE has_git AND branch IS NOT NULL)
				  WHERE n <= ${MAX_TIMELINE_LINKS}
				  ORDER BY started_at DESC`,
			)
			.bind(...binds)
			.all<TimelineSession & { branch: string }>(),
		readStatuses(db, userId, opts.key, opts.machineId),
	]);

	const links = new Map<string, TimelineSession[]>();
	for (const { branch, ...link } of linkRows.results ?? []) {
		links.set(branch, [...(links.get(branch) ?? []), link]);
	}

	// Accumulate all rows whose status is "default" before building main.
	// More than one branch name can resolve to "default" (e.g. a repo that
	// renamed master→main within the period, or two machines with different
	// origin/HEAD). Each overwrites the previous in a plain if/else, so their
	// sessions are lost. Collect all default rows and merge them at the end.
	interface MainAccum {
		branch: string;
		session_count: number;
		minutes: number;
		counted: number;
		commits_sum: number | null;
		sessions: TimelineSession[];
	}
	const mainRows: MainAccum[] = [];
	const branches: TimelineBranch[] = [];
	for (const row of branchRows.results ?? []) {
		const status = statuses.get(row.branch) ?? decideStatus([]);
		const sessions = links.get(row.branch) ?? [];
		const minutes = Math.round(row.minutes ?? 0);
		if (status.state === "default") {
			mainRows.push({
				branch: row.branch,
				session_count: row.session_count,
				minutes,
				counted: row.counted,
				commits_sum: row.commits_sum,
				sessions,
			});
			continue;
		}
		branches.push({
			branch: row.branch,
			...status,
			first_at: row.first_at,
			last_at: row.last_at,
			session_count: row.session_count,
			minutes,
			commits: row.ahead,
			sessions,
		});
	}
	let main: Timeline["main"] = null;
	if (mainRows.length > 0) {
		const totalSessions = mainRows.reduce((a, r) => a + r.session_count, 0);
		const totalMinutes = mainRows.reduce((a, r) => a + r.minutes, 0);
		const totalCounted = mainRows.reduce((a, r) => a + r.counted, 0);
		// All sessions merged, newest first, capped at the same per-branch limit.
		// Ties break on (machine_id, session_id) as the links query orders them,
		// so which sessions make the cap doesn't depend on row order.
		const allSessions = mainRows
			.flatMap((r) => r.sessions)
			.sort(
				(a, b) =>
					b.started_at.localeCompare(a.started_at) ||
					b.machine_id.localeCompare(a.machine_id) ||
					b.session_id.localeCompare(a.session_id),
			)
			.slice(0, MAX_TIMELINE_LINKS);
		// Use the branch name from the row with the most sessions; alphabetically
		// first on a tie. When every row has the same name (the common case)
		// this produces that name unchanged.
		const primary = mainRows.reduce((best, r) =>
			r.session_count > best.session_count ||
			(r.session_count === best.session_count && r.branch < best.branch)
				? r
				: best,
		);
		main = {
			branch: primary.branch,
			session_count: totalSessions,
			minutes: totalMinutes,
			// Sum only when every session's count was known across all merged rows.
			commits:
				totalCounted === totalSessions
					? mainRows.reduce((a, r) => a + (r.commits_sum ?? 0), 0)
					: null,
			sessions: allSessions,
		};
	}

	const weeks = new Map<string, TimelineBranch[]>();
	for (const branch of branches.sort((a, b) =>
		b.last_at.localeCompare(a.last_at),
	)) {
		const week = weekOf(new Date(branch.last_at), opts.tz);
		weeks.set(week, [...(weeks.get(week) ?? []), branch]);
	}

	const merged = branches.filter((b) => b.state === "merged");
	const counts = [
		...branches.map((b) => b.commits),
		...(main ? [main.commits] : []),
	];
	const known = counts.filter((c): c is number => c !== null);
	const mergedKnown = merged
		.map((b) => b.commits)
		.filter((c): c is number => c !== null);
	const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);

	return {
		days: opts.days,
		tz: opts.tz,
		totals: {
			sessions: totalsRow?.sessions ?? 0,
			minutes: Math.round(totalsRow?.minutes ?? 0),
			sessions_with_git: totalsRow?.sessions_with_git ?? 0,
			commits: known.length > 0 ? sum(known) : null,
			commits_complete: known.length === counts.length,
			branches_merged: merged.length,
			branches_open: branches.filter((b) => b.state === "open").length,
			merged_sessions: sum(merged.map((b) => b.session_count)),
			merged_commits: mergedKnown.length > 0 ? sum(mergedKnown) : null,
		},
		weeks: [...weeks]
			.sort(([a], [b]) => b.localeCompare(a))
			.map(([week, list]) => ({ week, branches: list })),
		main,
	};
}

/** Prune branch statuses not checked within `cutoff`; how many went. */
export async function pruneBranchStatuses(
	db: D1Database,
	cutoff: string,
): Promise<number> {
	const result = await db
		.prepare("DELETE FROM branch_status WHERE checked_at < ?")
		.bind(cutoff)
		.run();
	return result.meta.changes;
}
