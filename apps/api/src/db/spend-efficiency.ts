import { cacheSavingOf, costOf, type SessionUsage } from "../pricing.js";
import type { ProjectFilter } from "./session-summaries.js";

/**
 * What Spend's sessions bought (ONL-377): sums for cost per commit and per
 * prompt, and what the cache saved. Sums and counts only; the browser divides,
 * so a ratio is a total over a total and never an average of ratios.
 *
 * Unknown is not zero. A session missing either side of a ratio is out of
 * both, counted under the first reason it fails, so the basis and the reasons
 * always add up to the period's sessions.
 *
 * See docs/superpowers/specs/2026-12-18-derived-metrics-design.md.
 */

/** One period session, as readSpend reads it. */
export interface EfficiencyRow {
	machine_id: string;
	usage: SessionUsage | null;
	prompts: number;
	/** 1 started by a session or a script, 0 by a person, null unknown. */
	subordinate: number | null;
	has_git: boolean;
	git_project: string | null;
	commits_during: number | null;
}

export interface SpendRatio {
	/** Sessions in the basis. */
	sessions: number;
	usd: number;
	/** Commits or prompts, the ratio's denominator. */
	count: number;
}

export interface SpendEfficiency {
	per_commit: SpendRatio & {
		left_out: {
			no_usage: number;
			partly_priced: number;
			spawned: number;
			no_git: number;
			commits_unknown: number;
			other_repository: number;
		};
	};
	per_prompt: SpendRatio & {
		left_out: {
			no_usage: number;
			partly_priced: number;
			spawned: number;
			no_prompts: number;
		};
	};
	/** Over every session with usage, priced keys only. */
	cache: { saved_usd: number; premium_usd: number };
}

/**
 * Whether a session's commits belong to the filtered projects. A root key
 * names a repository only on its own machine, as for rollupProjects.
 */
function inProjects(row: EfficiencyRow, projects: ProjectFilter[]): boolean {
	return projects.some(
		(p) =>
			p.key === row.git_project &&
			(p.machineId === null || p.machineId === row.machine_id),
	);
}

export function spendEfficiency(
	rows: EfficiencyRow[],
	projects: ProjectFilter[] = [],
): SpendEfficiency {
	const e: SpendEfficiency = {
		per_commit: {
			sessions: 0,
			usd: 0,
			count: 0,
			left_out: {
				no_usage: 0,
				partly_priced: 0,
				spawned: 0,
				no_git: 0,
				commits_unknown: 0,
				other_repository: 0,
			},
		},
		per_prompt: {
			sessions: 0,
			usd: 0,
			count: 0,
			left_out: {
				no_usage: 0,
				partly_priced: 0,
				spawned: 0,
				no_prompts: 0,
			},
		},
		cache: { saved_usd: 0, premium_usd: 0 },
	};

	for (const row of rows) {
		if (row.usage === null) {
			e.per_commit.left_out.no_usage += 1;
			e.per_prompt.left_out.no_usage += 1;
			continue;
		}
		const saving = cacheSavingOf(row.usage);
		e.cache.saved_usd += saving.saved_usd;
		e.cache.premium_usd += saving.premium_usd;

		// Pricing only the covered keys would understate the numerator.
		const cost = costOf(row.usage);
		if (cost.unpriced.length > 0) {
			e.per_commit.left_out.partly_priced += 1;
			e.per_prompt.left_out.partly_priced += 1;
			continue;
		}
		// Their prompts come from code, and their commits are null by design.
		if (row.subordinate === 1) {
			e.per_commit.left_out.spawned += 1;
			e.per_prompt.left_out.spawned += 1;
			continue;
		}

		// A recorded 0 can be a hook that never fired, so it is unknown here.
		if (row.prompts > 0) {
			e.per_prompt.sessions += 1;
			e.per_prompt.usd += cost.usd;
			e.per_prompt.count += row.prompts;
		} else {
			e.per_prompt.left_out.no_prompts += 1;
		}

		if (!row.has_git) e.per_commit.left_out.no_git += 1;
		else if (row.commits_during === null) {
			e.per_commit.left_out.commits_unknown += 1;
		} else if (projects.length > 0 && !inProjects(row, projects)) {
			e.per_commit.left_out.other_repository += 1;
		} else {
			e.per_commit.sessions += 1;
			e.per_commit.usd += cost.usd;
			e.per_commit.count += row.commits_during;
		}
	}
	return e;
}
