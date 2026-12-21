import { apiClient } from "./client";

// Estimated spend (ONL-343): token counts a machine sent with `onlooker usage
// on`, priced on the server at Anthropic's API list prices as of
// `prices_as_of`. Every dollar here is an estimate, never what was charged.
// Mirrors Spend in apps/api/src/db/session-usage.ts.

export const SPEND_ENDPOINTS = {
	spend: "/api/spend",
} as const;

/** The periods the route offers; any other is a 400 `invalid_period`. */
export const SPEND_PERIODS = [7, 30, 180] as const;
export type SpendPeriod = (typeof SPEND_PERIODS)[number];

export interface UsageCounts {
	input: number;
	cache_write_5m: number;
	cache_write_1h: number;
	cache_read: number;
	output: number;
}

/** `model` or `model@variant` -> counts. */
export type SessionUsage = Record<string, UsageCounts>;

/** What a session's usage comes to. Mirrors Cost in apps/api's pricing.ts. */
export interface Cost {
	/** Over every key the price table covers. */
	usd: number;
	/** The keys it doesn't, whose tokens are not in `usd`. */
	unpriced: string[];
}

export interface SpendDay {
	/** The reader's local date, "2026-12-09". */
	date: string;
	usd: number;
	sessions: number;
}

export interface SpendRepository {
	/** Null for the share no repository was attributable to. */
	project_key: string | null;
	basis: "remote" | "root" | null;
	machine_id: string | null;
	sessions: number;
	tokens: number;
	usd: number;
}

export interface SpendModel {
	model: string;
	tokens: number;
	/** Null when some of this model's tokens have no price. */
	usd: number | null;
	unpriced_tokens: number;
}

export interface SpendSession {
	machine_id: string;
	session_id: string;
	started_at: string;
	title: string | null;
	tokens: number;
	usd: number;
}

export interface Spend {
	days: SpendPeriod;
	from: string;
	to: string;
	/** The date the price table was read, "2026-12-12". */
	prices_as_of: string;
	sessions_in_period: number;
	sessions_with_usage: number;
	sessions_with_unpriced: number;
	/** Priced usage only. */
	usd: number;
	/** Every token on record, priced or not. */
	tokens: UsageCounts;
	/** Every date in the period, oldest first, empty ones included. */
	by_day: SpendDay[];
	by_repository: SpendRepository[];
	by_model: SpendModel[];
	top_sessions: SpendSession[];
	unpriced_models: string[];
	/**
	 * Plugins' own model calls (ONL-376), apart from everything above: no
	 * figure above includes them. Optional so a response from an API older
	 * than that reads as none on record.
	 */
	overhead?: SpendOverhead;
	/**
	 * Sums for cost per commit and per prompt, and what the cache did
	 * (ONL-377). Optional so a response from an older API reads as none.
	 */
	efficiency?: SpendEfficiency;
	/**
	 * What the same sessions' subagents used (ONL-382). Already inside every
	 * figure above: a breakdown, never added. Optional so a response from an
	 * older API reads as none on record.
	 */
	subagents?: SpendSubagents;
}

/** One kind of subagent's runs and cost over the period. */
export interface SpendSubagent {
	agent: string;
	runs: number;
	finished: number;
	unfinished: number;
	/** The typical finished run; null with none timed. */
	median_ms: number | null;
	tokens: number;
	/** The priced tokens' estimate; unpriced_tokens are not in it. */
	usd: number;
	unpriced_tokens: number;
}

/** Mirrors SpendSubagents in apps/api/src/db/session-subagents.ts. */
export interface SpendSubagents {
	sessions_with_subagents: number;
	runs: number;
	/** Priced usage only. Part of the session estimate, never added to it. */
	usd: number;
	/** Sessions with both usage and subagents on record: the share's basis. */
	paired: { sessions: number; session_usd: number; subagent_usd: number };
	by_agent: SpendSubagent[];
	unpriced_models: string[];
}

/** A ratio's sums over the sessions with both sides on record. */
export interface SpendRatio {
	sessions: number;
	usd: number;
	/** Commits or prompts, the ratio's denominator. */
	count: number;
}

/**
 * Mirrors SpendEfficiency in apps/api/src/db/spend-efficiency.ts. Each
 * session left out is counted once, under the first reason it fails, so
 * `sessions` and every `left_out` add up to `sessions_in_period`.
 */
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

/** One plugin's, or one plugin purpose's, model calls. */
export interface SpendOverheadGroup {
	plugin: string;
	purpose?: string;
	calls: number;
	tokens: number;
	/** The priced tokens' estimate; unpriced_tokens are not in it. */
	usd: number;
	unpriced_tokens: number;
}

/** Mirrors SpendOverhead in apps/api/src/db/session-overhead.ts. */
export interface SpendOverhead {
	sessions_with_overhead: number;
	/** Priced calls only. */
	usd: number;
	tokens: UsageCounts;
	calls: {
		ok: number;
		failed: number;
		timed_out: number;
		skipped: number;
		/** Ran and reported no token counts, so the total runs low. */
		unmeasured: number;
	};
	/** Sessions with both usage and overhead on record: the share's basis. */
	paired: { sessions: number; session_usd: number; overhead_usd: number };
	by_plugin: SpendOverheadGroup[];
	by_purpose: (SpendOverheadGroup & { purpose: string })[];
	unpriced_models: string[];
}

export interface SpendOptions {
	days: SpendPeriod;
	/** The reader's IANA zone, which days are counted in. */
	tz: string;
	machine?: string;
	/** `<key>` or `<machine_id>:<key>`, as for listSessions. */
	project?: string;
}

export function getSpend(options: SpendOptions): Promise<Spend> {
	const query = new URLSearchParams();
	query.set("days", String(options.days));
	query.set("tz", options.tz);
	if (options.machine) query.set("machine", options.machine);
	if (options.project) query.set("project", options.project);
	return apiClient.get<Spend>(`${SPEND_ENDPOINTS.spend}?${query}`);
}
