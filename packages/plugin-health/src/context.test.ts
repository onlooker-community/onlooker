import { describe, expect, it } from "vitest";
import {
	CONTEXT_BUCKETS,
	type Compaction,
	contextBucketOf,
	isValidContext,
	MAX_COMPACTION_MS,
	MAX_COMPACTIONS,
	MAX_CONTEXT_TOKENS,
	ratioBucketOf,
	type SessionContext,
} from "./context";

const compaction = (overrides: Partial<Compaction> = {}): Compaction => ({
	trigger: "auto",
	pre_tokens: 366_004,
	post_tokens: 5120,
	duration_ms: 48_210,
	...overrides,
});

/** Two requests, at 30k and 412k, and one compaction after 14 prompts. */
function context(overrides: Partial<SessionContext> = {}): SessionContext {
	const buckets = Array.from({ length: CONTEXT_BUCKETS }, () => 0);
	buckets[0] = 1;
	buckets[contextBucketOf(412_300)] = 1;
	return {
		requests: 2,
		dropped: 0,
		peak_tokens: 412_300,
		buckets,
		prompts_before_first_compaction: 14,
		compactions: [compaction()],
		compactions_total: 1,
		...overrides,
	};
}

describe("contextBucketOf", () => {
	it("puts an edge in the bucket above it", () => {
		expect(contextBucketOf(0)).toBe(0);
		expect(contextBucketOf(49_999)).toBe(0);
		expect(contextBucketOf(50_000)).toBe(1);
		expect(contextBucketOf(199_999)).toBe(3);
		expect(contextBucketOf(200_000)).toBe(4);
		expect(contextBucketOf(800_000)).toBe(CONTEXT_BUCKETS - 1);
	});
});

describe("ratioBucketOf", () => {
	it("buckets what a compaction kept, post over pre", () => {
		expect(ratioBucketOf(1_000_000, 4000)).toBe(0);
		expect(ratioBucketOf(1_000_000, 5000)).toBe(1);
		expect(ratioBucketOf(100_000, 60_000)).toBe(4);
	});

	it("has no bucket when either size is unknown", () => {
		expect(ratioBucketOf(null, 5000)).toBeNull();
		expect(ratioBucketOf(366_004, null)).toBeNull();
		expect(ratioBucketOf(0, 5000)).toBeNull();
	});
});

describe("isValidContext", () => {
	it("accepts a well-formed context", () => {
		expect(isValidContext(context())).toBe(true);
	});

	it("accepts a session that never compacted", () => {
		expect(
			isValidContext(
				context({
					prompts_before_first_compaction: null,
					compactions: [],
					compactions_total: 0,
				}),
			),
		).toBe(true);
	});

	it("accepts unknown compaction sizes and times as null", () => {
		const unknown = compaction({
			trigger: "other",
			pre_tokens: null,
			post_tokens: null,
			duration_ms: null,
		});
		expect(isValidContext(context({ compactions: [unknown] }))).toBe(true);
	});

	it("refuses anything that is not an object of exactly the seven fields", () => {
		expect(isValidContext(null)).toBe(false);
		expect(isValidContext([])).toBe(false);
		expect(isValidContext({ ...context(), extra: 1 })).toBe(false);
		const { dropped: _dropped, ...missing } = context();
		expect(isValidContext(missing)).toBe(false);
	});

	it("refuses a context with no request, which sends null instead", () => {
		expect(
			isValidContext(
				context({
					requests: 0,
					peak_tokens: 0,
					buckets: Array.from({ length: CONTEXT_BUCKETS }, () => 0),
				}),
			),
		).toBe(false);
	});

	it("refuses buckets that don't sum to the requests", () => {
		expect(isValidContext(context({ requests: 3 }))).toBe(false);
	});

	it("refuses the wrong number of buckets, or a bad count in one", () => {
		expect(isValidContext(context({ buckets: [2] }))).toBe(false);
		const fractional = context().buckets.map((n, i) => (i === 0 ? 0.5 : n));
		expect(isValidContext(context({ buckets: fractional }))).toBe(false);
	});

	it("refuses a peak outside the last bucket that holds a request", () => {
		expect(isValidContext(context({ peak_tokens: 30_000 }))).toBe(false);
		expect(isValidContext(context({ peak_tokens: 900_000 }))).toBe(false);
	});

	it("refuses a peak or a compaction size past the cap", () => {
		const over = MAX_CONTEXT_TOKENS + 1;
		expect(
			isValidContext(
				context({ compactions: [compaction({ pre_tokens: over })] }),
			),
		).toBe(false);
		expect(
			isValidContext(
				context({
					compactions: [compaction({ duration_ms: MAX_COMPACTION_MS + 1 })],
				}),
			),
		).toBe(false);
	});

	it("refuses a trigger outside the fixed list", () => {
		expect(
			isValidContext(
				context({
					compactions: [
						{ ...compaction(), trigger: "panic" } as unknown as Compaction,
					],
				}),
			),
		).toBe(false);
	});

	it("refuses a total that disagrees with a list under the cap", () => {
		expect(isValidContext(context({ compactions_total: 2 }))).toBe(false);
	});

	it("lets the total run past a full list, never under it", () => {
		const full = Array.from({ length: MAX_COMPACTIONS }, () => compaction());
		expect(
			isValidContext(context({ compactions: full, compactions_total: 70 })),
		).toBe(true);
		expect(
			isValidContext(context({ compactions: full, compactions_total: 63 })),
		).toBe(false);
		expect(
			isValidContext(
				context({
					compactions: [...full, compaction()],
					compactions_total: 65,
				}),
			),
		).toBe(false);
	});

	it("holds prompts before the first compaction null exactly when none happened", () => {
		expect(
			isValidContext(context({ prompts_before_first_compaction: null })),
		).toBe(false);
		expect(
			isValidContext(
				context({
					prompts_before_first_compaction: 3,
					compactions: [],
					compactions_total: 0,
				}),
			),
		).toBe(false);
		expect(
			isValidContext(context({ prompts_before_first_compaction: 0 })),
		).toBe(true);
	});
});
