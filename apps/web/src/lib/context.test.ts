import {
	CONTEXT_BUCKETS,
	RATIO_UPPER,
	type SessionContext,
} from "@onlooker/plugin-health";
import { describe, expect, it } from "vitest";
import type { ContextReport } from "../api/contextApi";
import {
	compactionCaption,
	contextBucketLabels,
	contextLead,
	keptLabel,
	ratioBucketLabels,
	sessionContextLine,
} from "./context";

const compaction = (pre: number | null, post: number | null) => ({
	trigger: "auto" as const,
	pre_tokens: pre,
	post_tokens: post,
	duration_ms: 48_210,
});

function context(overrides: Partial<SessionContext> = {}): SessionContext {
	return {
		requests: 212,
		dropped: 0,
		peak_tokens: 412_300,
		buckets: [],
		prompts_before_first_compaction: 14,
		compactions: [compaction(366_004, 5120)],
		compactions_total: 1,
		...overrides,
	};
}

const zeros = (n: number) => Array.from({ length: n }, () => 0);

function report(overrides: Partial<ContextReport> = {}): ContextReport {
	return {
		days: 30,
		from: "2026-11-21",
		to: "2026-12-20",
		sessions_in_period: 30,
		sessions_with_context: 10,
		peak_buckets: zeros(CONTEXT_BUCKETS),
		request_buckets: zeros(CONTEXT_BUCKETS),
		compacted_sessions: 0,
		prompts_before_first: null,
		compactions: {
			total: 0,
			by_trigger: { auto: 0, manual: 0, other: 0 },
			ratio_buckets: zeros(RATIO_UPPER.length + 1),
			ratio_unknown: 0,
			duration_ms: null,
		},
		...overrides,
	};
}

describe("labels", () => {
	it("names every context bucket from its edges", () => {
		const labels = contextBucketLabels();
		expect(labels).toHaveLength(CONTEXT_BUCKETS);
		expect(labels[0]).toBe("Under 50K");
		expect(labels[1]).toBe("50K–100K");
		expect(labels[labels.length - 1]).toBe("800K or more");
	});

	it("names every ratio bucket from its edges", () => {
		expect(ratioBucketLabels()).toEqual([
			"Under 0.5%",
			"0.5%–1%",
			"1%–2%",
			"2%–5%",
			"5% or more",
		]);
	});

	it("shows what one compaction kept, or a dash without both sizes", () => {
		expect(keptLabel(366_004, 5120)).toBe("1%");
		expect(keptLabel(null, 5120)).toBe("–");
		expect(keptLabel(1_000_000, 1000)).toBe("<1%");
	});
});

describe("sessionContextLine", () => {
	it("says a session never compacted", () => {
		expect(
			sessionContextLine(
				context({
					peak_tokens: 120_000,
					prompts_before_first_compaction: null,
					compactions: [],
					compactions_total: 0,
				}),
			),
		).toBe(
			"Context peaked at 120K tokens over 212 requests, and it never compacted.",
		);
	});

	it("says once, after how many prompts, and what it kept", () => {
		expect(sessionContextLine(context())).toBe(
			"Context peaked at 412.3K tokens. It compacted once, after 14 prompts, and kept 1% of it.",
		);
	});

	it("says how many times, the first after how many, and the median kept", () => {
		expect(
			sessionContextLine(
				context({
					compactions: [
						compaction(366_004, 5120),
						compaction(400_000, 20_000),
						compaction(null, 4000),
					],
					compactions_total: 3,
				}),
			),
		).toBe(
			"Context peaked at 412.3K tokens. It compacted 3 times, first after 14 prompts, and kept a median 1% each time.",
		);
	});

	it("leaves the share out when no compaction has both sizes", () => {
		expect(
			sessionContextLine(context({ compactions: [compaction(null, null)] })),
		).toBe(
			"Context peaked at 412.3K tokens. It compacted once, after 14 prompts.",
		);
	});
});

describe("contextLead", () => {
	it("says where the typical session peaked and that none compacted", () => {
		const peak = zeros(CONTEXT_BUCKETS);
		peak[2] = 6;
		peak[3] = 4;
		expect(contextLead(report({ peak_buckets: peak }))).toBe(
			"The typical session's context peaked between 100K and 150K tokens, and none of 10 sessions compacted.",
		);
	});

	it("says how many compacted and the median prompts before", () => {
		const peak = zeros(CONTEXT_BUCKETS);
		peak[0] = 6;
		peak[6] = 4;
		expect(
			contextLead(
				report({
					peak_buckets: peak,
					compacted_sessions: 4,
					prompts_before_first: {
						count: 4,
						p25: 9,
						median: 14,
						p75: 20,
						max: 31,
					},
				}),
			),
		).toBe(
			"The typical session's context peaked under 50K tokens, and 4 of 10 sessions compacted, the median after 14 prompts.",
		);
	});

	it("says at the top bucket rather than between", () => {
		const peak = zeros(CONTEXT_BUCKETS);
		peak[CONTEXT_BUCKETS - 1] = 10;
		expect(contextLead(report({ peak_buckets: peak }))).toMatch(
			/^The typical session's context peaked at 800K or more tokens/,
		);
	});
});

describe("compactionCaption", () => {
	it("is null with no compaction", () => {
		expect(compactionCaption(report())).toBeNull();
	});

	it("says the median's kept band and time, and how many had no size", () => {
		expect(
			compactionCaption(
				report({
					compactions: {
						total: 4,
						by_trigger: { auto: 3, manual: 1, other: 0 },
						ratio_buckets: [0, 1, 2, 0, 0],
						ratio_unknown: 1,
						duration_ms: {
							count: 4,
							p25: 40_000,
							median: 48_210,
							p75: 52_000,
							max: 61_000,
						},
					},
				}),
			),
		).toBe(
			"The median compaction kept 1%–2% of the context, and it took 48s. 1 compaction had no size on record, so no share.",
		);
	});

	it("says only the time when no size is on record", () => {
		expect(
			compactionCaption(
				report({
					compactions: {
						total: 1,
						by_trigger: { auto: 1, manual: 0, other: 0 },
						ratio_buckets: [0, 0, 0, 0, 0],
						ratio_unknown: 1,
						duration_ms: {
							count: 1,
							p25: 9_000,
							median: 9_000,
							p75: 9_000,
							max: 9_000,
						},
					},
				}),
			),
		).toBe(
			"The median compaction took 9.0s. 1 compaction had no size on record, so no share.",
		);
	});
});
