import type { SessionContext } from "@onlooker/plugin-health";
import { apiClient } from "./client";
import type { SpendPeriod } from "./spendApi";

// How full sessions' contexts got over a period, and what their compactions
// kept (ONL-380). Sums and counts only; lib/context.ts writes the
// sentences. Mirrors ContextReport in apps/api/src/db/session-context.ts.

export type { SessionContext };

export const CONTEXT_ENDPOINTS = {
	context: "/api/context",
} as const;

/** A spread of whole numbers by nearest rank. */
export interface Spread {
	count: number;
	p25: number;
	median: number;
	p75: number;
	max: number;
}

export interface ContextReport {
	days: SpendPeriod;
	from: string;
	to: string;
	sessions_in_period: number;
	/** Sessions with context on record: every share is over these. */
	sessions_with_context: number;
	/** Sessions by their peak context, in CONTEXT_BUCKET_UPPER's buckets. */
	peak_buckets: number[];
	/** Every request of those sessions by its context, the same buckets. */
	request_buckets: number[];
	compacted_sessions: number;
	prompts_before_first: Spread | null;
	compactions: {
		total: number;
		by_trigger: { auto: number; manual: number; other: number };
		/** Listed compactions by what they kept, in RATIO_UPPER's buckets. */
		ratio_buckets: number[];
		ratio_unknown: number;
		duration_ms: Spread | null;
	};
}

export interface ContextOptions {
	days: SpendPeriod;
	tz: string;
	machine?: string;
	project?: string;
}

export function getContext(options: ContextOptions): Promise<ContextReport> {
	const query = new URLSearchParams();
	query.set("days", String(options.days));
	query.set("tz", options.tz);
	if (options.machine) query.set("machine", options.machine);
	if (options.project) query.set("project", options.project);
	return apiClient.get<ContextReport>(`${CONTEXT_ENDPOINTS.context}?${query}`);
}
