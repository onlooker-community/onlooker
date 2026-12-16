import { apiClient } from "./client";
import type { BranchState } from "./sessionsApi";

// The viewer's project keys and their activity (ONL-209). Names come from
// labelsApi.ts: a name is the user's, this is what the server saw.

export const PROJECT_ENDPOINTS = {
	projects: "/api/projects",
	timeline: (key: string) =>
		`/api/projects/${encodeURIComponent(key)}/timeline`,
} as const;

/** `basis` is null for a key known only from a lesson, which records none. */
export interface Project {
	project_key: string;
	basis: "remote" | "root" | null;
	machine_id: string | null;
	sessions: number;
	events: number;
	last_seen_at: string | null;
	/** Its sessions with token counts on record (ONL-343). */
	sessions_with_usage: number;
	/**
	 * Its share of their estimated cost, split by event share; null when none
	 * has usage on record, which is not the same as costing nothing.
	 */
	cost: number | null;
	/** Whether some usage has no price, and so is left out of `cost`. */
	cost_has_unpriced: boolean;
}

export function listProjects(): Promise<{ projects: Project[] }> {
	return apiClient.get<{ projects: Project[] }>(PROJECT_ENDPOINTS.projects);
}

export const TIMELINE_PERIODS = [7, 30, 180] as const;
export type TimelinePeriod = (typeof TIMELINE_PERIODS)[number];

/** One session on the timeline, enough to link to it. */
export interface TimelineSession {
	machine_id: string;
	session_id: string;
	started_at: string;
	ended_at: string | null;
	commits_during: number | null;
}

/** One branch over the period (ONL-360). Never the default branch. */
export interface TimelineBranch {
	branch: string;
	state: Exclude<BranchState, "default">;
	merged_at: string | null;
	checked_at: string | null;
	first_at: string;
	last_at: string;
	session_count: number;
	minutes: number;
	/** Ahead of the default at its newest session; null when unknown. */
	commits: number | null;
	/** Newest first, at most 30; `session_count` counts them all. */
	sessions: TimelineSession[];
}

export interface Timeline {
	days: TimelinePeriod;
	tz: string;
	totals: {
		sessions: number;
		minutes: number;
		sessions_with_git: number;
		commits: number | null;
		commits_complete: boolean;
		branches_merged: number;
		branches_open: number;
		merged_sessions: number;
		merged_commits: number | null;
	};
	/** Newest week first; `week` is its Monday, "2026-12-14". */
	weeks: { week: string; branches: TimelineBranch[] }[];
	/** Sessions on the default branch itself, or null when there were none. */
	main: {
		branch: string;
		session_count: number;
		minutes: number;
		commits: number | null;
		sessions: TimelineSession[];
	} | null;
}

/**
 * One project's branches over a period. `machine` narrows to one machine,
 * and for a root key names the machine the key belongs to.
 */
export function getTimeline(
	key: string,
	opts: { days: TimelinePeriod; tz: string; machine: string | null },
): Promise<Timeline> {
	const query = new URLSearchParams({ days: String(opts.days), tz: opts.tz });
	if (opts.machine) query.set("machine", opts.machine);
	return apiClient.get<Timeline>(
		`${PROJECT_ENDPOINTS.timeline(key)}?${query.toString()}`,
	);
}
