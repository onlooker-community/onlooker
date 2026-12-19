import { apiClient } from "./client";
import type { SpendPeriod } from "./spendApi";

// How tool calls went over a period (ONL-377): failure rates per tool, Bash
// failures by program, steering load and twelve weeks of loops. Sums and
// counts only; lib/toolReport.ts and lib/toolTrend.ts divide and write the
// sentences. Mirrors ToolsReport in apps/api/src/db/tools-report.ts.

export const TOOLS_ENDPOINTS = {
	tools: "/api/tools",
} as const;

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
	/** The Monday the week starts on, in the reader's zone. */
	week_start: string;
	/** Sessions with tool data on record. */
	sessions: number;
	/** Of those, sessions with three or more failures of one call in a row. */
	looped: number;
	/** Of those, sessions with a loop that never passed. */
	unrecovered: number;
}

export interface ToolsReport {
	days: SpendPeriod;
	from: string;
	to: string;
	sessions_in_period: number;
	sessions_with_tools: number;
	/** Most calls first; "(other)" last when there is one. */
	tools: ToolTotal[];
	programs: {
		failures: ProgramFailures[];
		bash_failed: number;
		/** Sessions whose marks the CLI capped, so their counts run low. */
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
	/** Twelve weeks, oldest first, whatever `days` is. */
	loops: LoopWeek[];
}

export interface ToolsOptions {
	days: SpendPeriod;
	tz: string;
	machine?: string;
	project?: string;
}

export function getTools(options: ToolsOptions): Promise<ToolsReport> {
	const query = new URLSearchParams();
	query.set("days", String(options.days));
	query.set("tz", options.tz);
	if (options.machine) query.set("machine", options.machine);
	if (options.project) query.set("project", options.project);
	return apiClient.get<ToolsReport>(`${TOOLS_ENDPOINTS.tools}?${query}`);
}
