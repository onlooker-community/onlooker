import type { SessionSubagents } from "@onlooker/plugin-health";
import { apiClient } from "./client";
import type { SessionContext } from "./contextApi";
import type { Cost, SessionUsage } from "./spendApi";

// A person's own read of what POST /machine/sessions has written. Beside
// lessonsApi.ts and machinesApi.ts, deliberately the same shape: transport -
// auth header, retries, refresh-and-replay on 401 - belongs to client.ts and
// is not re-implemented here.
//
// This is NOT the machine-authenticated POST /machine/sessions. That route
// pushes one machine's summaries under requireMachineToken; this reads across
// every machine a user owns, browser-authenticated. Under /api/ for the same
// reason /api/lessons and /api/activity are: this API splits its namespaces
// by who may call them, and a bare /sessions would sit in the machine
// namespace by accident - see the design's Section on the API, and the ruling
// in Task 4's report that corrected an earlier draft's bare path.

export const SESSION_ENDPOINTS = {
	sessions: "/api/sessions",
	session: (machineId: string, sessionId: string) =>
		`/api/sessions/${encodeURIComponent(machineId)}/${encodeURIComponent(sessionId)}`,
} as const;

/**
 * One session summary, as the browser reads it. Field names are the API's,
 * not camelCased - matching ActivityEvent and Lesson in lessonsApi.ts.
 *
 * `ended_at` is null while the session is still running - a session with a
 * `session.start` and no `session.end` summarizes as in-progress and updates
 * on a later sync, per the design's Error handling section.
 *
 * `counts_by_prefix` arrives already parsed out of its JSON TEXT column - see
 * SessionSummaryRow in apps/api/src/db/session-summaries.ts - so this type
 * never sees the storage representation either.
 *
 * No contract package backs this shape the way @onlooker-community/lesson-
 * contract backs Lesson: session summaries have no published type, only the
 * shape apps/api/src/db/session-summaries.ts and packages/api-contract agree
 * on, so this is typed locally the same way ActivityEvent is.
 */
export interface SessionSummary {
	session_id: string;
	machine_id: string;
	started_at: string;
	ended_at: string | null;
	event_count: number;
	counts_by_prefix: Record<string, number>;
	/**
	 * Full event type -> count, e.g. `curator.scan.complete` (ONL-128).
	 *
	 * What lets a row say what a plugin did rather than only how much it
	 * fired - see lib/pluginActivity.ts. Empty for a session synced by a CLI
	 * older than 2.12.0, which reported prefixes only. Never absent: the API
	 * defaults the column on read, as it does counts_by_project.
	 */
	counts_by_type: Record<string, number>;
	/**
	 * Project key -> this session's events in that repository (ONL-184).
	 *
	 * The key is an opaque 12-hex hash, never a path or a name, and the web
	 * app has no way to turn it into one yet - so it is shown as-is. Empty for
	 * a session that carried no key: every CLI older than 2.7.0, and any
	 * session run outside a git repository. Never absent: the API defaults the
	 * column on read, see listSessionSummaries in apps/api.
	 */
	counts_by_project: Record<string, ProjectCount>;
	plugins: string[];
	prompts: number;
	compactions: number;
	/**
	 * True when another session or a script started this one, false when a
	 * person did, null when unknown (ONL-221). Null for every session synced
	 * by a CLI older than 2.16.0. Never absent: the API defaults it on read.
	 */
	subordinate: boolean | null;
	/**
	 * A one-line title from the session's first prompt, at most 80
	 * characters, or null (ONL-340). Null unless the machine that ran it has
	 * `onlooker session-titles on`, and for every session older than that.
	 * Never absent: the API defaults it on read. Shown only to its owner,
	 * which is the only person this API returns it to.
	 */
	title: string | null;
	/**
	 * Token counts by model (ONL-343), or null: null unless the machine that
	 * ran it has `onlooker usage on`. Never absent.
	 */
	usage: SessionUsage | null;
	/** What `usage` comes to at list prices; null exactly when it is. */
	cost: Cost | null;
	/**
	 * Tool calls and failures by name (ONL-355), on the single-session read
	 * only. Undefined and null both mean no tool data: the machine never had
	 * `onlooker tool-usage on`, or the session predates it. Never shown as 0.
	 */
	tools?: SessionToolsView | null;
	/**
	 * How full the context got and each compaction (ONL-380), on the
	 * single-session read only. Undefined and null both mean none on record:
	 * the machine never had `onlooker context on`, or the session predates it.
	 */
	context?: SessionContext | null;
	/**
	 * Which kinds of subagent ran (ONL-382), on the single-session read only.
	 * Undefined and null both mean none on record: the session ran none, or
	 * the machine never had `onlooker subagents on`.
	 */
	subagents?: SessionSubagents | null;
	/**
	 * The branch the session ended on and its commit counts (ONL-360), or
	 * null: null unless the machine that ran it has `onlooker git-context
	 * on`. Undefined from a mock or an older API; read the same as null.
	 */
	git?: SessionGitView | null;
	/** That branch's merged status, on the single-session read only. */
	branch_status?: BranchStatusView | null;
	/** Every session on that branch, on the single-session read only. */
	branch_sessions?: BranchSessions | null;
}

/**
 * What git said about a session, worked out on its machine (ONL-360). A
 * branch name and counts only; never a commit, path or message.
 */
export interface SessionGitView {
	project_key: string;
	/** The machine a root key belongs to, for the project's link. */
	project_machine_id: string | null;
	/** Null for a machine that sends counts without names. */
	branch: string | null;
	/**
	 * Commits made during this session, or null when they couldn't be told
	 * apart from another session's in the same working tree. Never 0 for that.
	 */
	commits_during: number | null;
	ahead_of_default: number | null;
}

export type BranchState = "merged" | "open" | "deleted" | "unknown" | "default";

export interface BranchStatusView {
	state: BranchState;
	merged_at: string | null;
	/** Null when no machine has checked the branch. */
	checked_at: string | null;
}

export interface BranchSession {
	machine_id: string;
	session_id: string;
	started_at: string;
	ended_at: string | null;
	title: string | null;
	commits_during: number | null;
}

export interface BranchSessions {
	/** Oldest first, at most 50. */
	sessions: BranchSession[];
	total: number;
	minutes: number;
	/** Ahead of the default at the newest session that could say. */
	commits: number | null;
}

/** One failed tool call, or the pass that ended a run of them. */
export interface ToolMarkView {
	at: string;
	tool: string;
	/** A Bash command's first word; null for every other tool. */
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
	 * Still open when a capped list of marks ended, so whether it recovered is
	 * not known: the pass may be one of the marks the CLI did not keep.
	 */
	cut: boolean;
}

/**
 * A session's tools, as GET /api/sessions/:machine/:session returns them.
 * Mirrors SessionToolsView in apps/api/src/db/session-tools.ts. Names and
 * counts only: never a tool's input, output, error text or path.
 */
export interface SessionToolsView {
	/** Calls descending, then name. */
	tools: { tool: string; calls: number; failed: number }[];
	calls: number;
	failed: number;
	/** In time order. */
	marks: ToolMarkView[];
	/**
	 * Failures among `marks`. Below `failed` when the CLI capped the marks, so
	 * the page can say the list is not the whole story.
	 */
	failure_marks: number;
	/**
	 * The CLI sent its most marks, so later ones may have been dropped, passes
	 * included, even when `failure_marks` equals `failed`.
	 */
	capped: boolean;
	/** Every run of two or more, in order of `first_at`. */
	repeats: ToolRepeat[];
}

/** One repository's share of a session. Mirrors apps/api's ProjectCount. */
export interface ProjectCount {
	/**
	 * `remote` keys come from the origin URL and name the same repository on
	 * every machine. `root` keys hash a local path, so they are only
	 * meaningful on the machine that reported them - see rollupProjects.
	 */
	basis: "remote" | "root";
	event_count: number;
}

/**
 * One page of a user's session history, newest first.
 *
 * Every row here already cleared apps/cli's reporting threshold - a session
 * too small to be worth a line never reaches POST /machine/sessions at all,
 * so this page has no threshold of its own to apply. See DEFAULT_THRESHOLD in
 * apps/cli/src/sessions.ts.
 */
export interface SessionsPage {
	sessions: SessionSummary[];
	cursor: string | null;
	has_more: boolean;
}

/** Enough of a neighboring session to link to it and say when it ran. */
export interface SessionRef {
	machine_id: string;
	session_id: string;
	started_at: string;
	ended_at: string | null;
}

/**
 * One session and the sessions either side of it, in the list's order. Mirrors
 * SessionDetail in apps/api/src/db/session-summaries.ts.
 */
export interface SessionDetail {
	session: SessionSummary;
	earlier: SessionRef | null;
	later: SessionRef | null;
}

export interface ListSessionsOptions {
	cursor?: string | null;
	/**
	 * How many summaries to ask for. The route clamps this at
	 * BROWSE_MAX_LIMIT (200) rather than rejecting an over-large value, so a
	 * caller asking for more simply gets the ceiling.
	 *
	 * SessionsPage asks for 200 so its summary header covers the whole
	 * history in one request. The header stops claiming a total when
	 * `has_more` comes back true - see components/SessionsSummary.tsx.
	 */
	limit?: number;
	/** `<key>` or `<machine_id>:<key>` values; see lib/projectEntries.ts. */
	project?: string[];
	/** One machine's sessions only, for that machine's own page. */
	machine?: string;
	/**
	 * Only sessions whose title contains this, ignoring ASCII case (ONL-340).
	 * Trimmed here; blank is no search. At most 100 characters, or the route
	 * answers 400 `invalid_query`.
	 */
	q?: string;
}

/**
 * The reader's own session history, newest first.
 *
 * Mirrors listActivity in lessonsApi.ts: the same envelope, the same options
 * shape, the same `if (cursor)` guard treating "" as absent that apps/api
 * matches on its side.
 */
export function listSessions(
	options: ListSessionsOptions = {},
): Promise<SessionsPage> {
	const query = new URLSearchParams();
	if (options.cursor) query.set("cursor", options.cursor);
	if (options.limit) query.set("limit", String(options.limit));
	for (const value of options.project ?? []) query.append("project", value);
	if (options.machine) query.set("machine", options.machine);
	const q = options.q?.trim();
	if (q) query.set("q", q);

	const search = query.toString();
	return apiClient.get<SessionsPage>(
		search
			? `${SESSION_ENDPOINTS.sessions}?${search}`
			: SESSION_ENDPOINTS.sessions,
	);
}

/**
 * One of the reader's sessions and its neighbors. Someone else's session, or
 * one that doesn't exist, rejects with AuthApiError status 404.
 */
export function getSession(
	machineId: string,
	sessionId: string,
): Promise<SessionDetail> {
	return apiClient.get<SessionDetail>(
		SESSION_ENDPOINTS.session(machineId, sessionId),
	);
}
