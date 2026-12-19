import { describe, expect, it } from "vitest";
import {
	cacheSavingOf,
	costOf,
	modelOf,
	parseUsageKey,
	ratesFor,
	type UsageCounts,
} from "./pricing";

const MILLION = 1_000_000;

function counts(partial: Partial<UsageCounts>): UsageCounts {
	return {
		input: 0,
		cache_write_5m: 0,
		cache_write_1h: 0,
		cache_read: 0,
		output: 0,
		...partial,
	};
}

describe("costOf", () => {
	// Figures from the pricing page for Opus 5.5, per million tokens: $4 in,
	// $5 and $8 cache writes, $0.20 cache reads, $20 out.
	it("prices each category at its own rate", () => {
		const cost = costOf({
			"claude-opus-5-5": counts({
				input: MILLION,
				cache_write_5m: MILLION,
				cache_write_1h: MILLION,
				cache_read: MILLION,
				output: MILLION,
			}),
		});
		expect(cost.usd).toBeCloseTo(4 + 5 + 8 + 0.2 + 20, 10);
		expect(cost.unpriced).toEqual([]);
	});

	it("charges a 1-hour cache write more than a 5-minute one", () => {
		const five = costOf({
			"claude-sonnet-5-5": counts({ cache_write_5m: MILLION }),
		});
		const hour = costOf({
			"claude-sonnet-5-5": counts({ cache_write_1h: MILLION }),
		});
		expect(five.usd).toBeCloseTo(2.5, 10);
		expect(hour.usd).toBeCloseTo(4, 10);
	});

	it("sums keys, and leaves a key with no price out of the total", () => {
		const cost = costOf({
			"claude-haiku-4-5": counts({ input: 2 * MILLION, output: MILLION }),
			"claude-future-9": counts({ input: MILLION }),
			unknown: counts({ output: MILLION }),
		});
		expect(cost.usd).toBeCloseTo(2 * 1 + 5, 10);
		expect(cost.unpriced).toEqual(["claude-future-9", "unknown"]);
	});

	it("is zero for no usage at all", () => {
		expect(costOf({})).toEqual({ usd: 0, unpriced: [] });
	});

	it("prices small counts without rounding them away", () => {
		// 1,234 output tokens of Haiku 5.5 at $0.50 per million.
		const cost = costOf({ "claude-haiku-5-5": counts({ output: 1234 }) });
		expect(cost.usd).toBeCloseTo(0.000617, 12);
	});
});

describe("ratesFor", () => {
	it("prices a dated snapshot id as its undated model", () => {
		expect(ratesFor("claude-haiku-4-5-20251001")).toEqual(
			ratesFor("claude-haiku-4-5"),
		);
	});

	it("prices Haiku 5.5 over 100,000 tokens at its long-prompt rates", () => {
		expect(ratesFor("claude-haiku-5-5@long")).toEqual({
			input: 0.5,
			cache_write_5m: 0.625,
			cache_write_1h: 1,
			cache_read: 0.05,
			output: 2.5,
		});
	});

	it("leaves other models' rates alone over 100,000 tokens", () => {
		expect(ratesFor("claude-opus-5-5@long")).toEqual(
			ratesFor("claude-opus-5-5"),
		);
	});

	it("prices fast mode where the page gives a fast rate", () => {
		expect(ratesFor("claude-opus-5-5@fast")).toEqual({
			input: 8,
			cache_write_5m: 10,
			cache_write_1h: 16,
			cache_read: 0.4,
			output: 40,
		});
		expect(ratesFor("claude-opus-5@fast")?.output).toBe(50);
		// Long changes nothing under fast mode's single price.
		expect(ratesFor("claude-opus-5-5@fast+long")).toEqual(
			ratesFor("claude-opus-5-5@fast"),
		);
	});

	it("has no fast price for a model the page gives none", () => {
		expect(ratesFor("claude-sonnet-5-5@fast")).toBeNull();
	});

	it("adds 1.1x for US-only inference, from Claude 4.6 on", () => {
		expect(ratesFor("claude-sonnet-4-6@us")?.output).toBeCloseTo(16.5, 10);
		expect(ratesFor("claude-haiku-5-5@long+us")?.input).toBeCloseTo(0.55, 10);
		// Haiku 4.5 refuses the parameter, so a us row is not one to price.
		expect(ratesFor("claude-haiku-4-5@us")).toBeNull();
	});

	it("never prices a modifier it doesn't recognize", () => {
		expect(ratesFor("claude-opus-5-5@other")).toBeNull();
		expect(ratesFor("claude-opus-5-5@priority")).toBeNull();
	});

	it("has no price for a model it doesn't list", () => {
		expect(ratesFor("claude-opus-9")).toBeNull();
		expect(ratesFor("<synthetic>")).toBeNull();
	});
});

describe("usage keys", () => {
	it("splits a key into model and flags", () => {
		expect(parseUsageKey("claude-haiku-5-5@long+us")).toEqual({
			model: "claude-haiku-5-5",
			flags: ["long", "us"],
		});
		expect(parseUsageKey("claude-opus-5-5")).toEqual({
			model: "claude-opus-5-5",
			flags: [],
		});
	});

	it("groups every variant and snapshot under one model", () => {
		expect(modelOf("claude-haiku-4-5-20251001@us")).toBe("claude-haiku-4-5");
		expect(modelOf("claude-opus-5-5@fast+long")).toBe("claude-opus-5-5");
	});
});

// ONL-377. Opus 5.5 is $4 in, $5 and $8 to write, $0.20 to read; fast mode
// doubles each.
describe("cacheSavingOf", () => {
	it("saves input less read on each read, and pays write less input on each write", () => {
		const saving = cacheSavingOf({
			"claude-opus-5-5": counts({
				cache_read: MILLION,
				cache_write_5m: MILLION,
				cache_write_1h: MILLION,
			}),
		});
		expect(saving.saved_usd).toBeCloseTo(4 - 0.2, 10);
		expect(saving.premium_usd).toBeCloseTo(5 - 4 + (8 - 4), 10);
	});

	it("uses each key's own rates", () => {
		const saving = cacheSavingOf({
			"claude-opus-5-5@fast": counts({ cache_read: MILLION }),
		});
		expect(saving.saved_usd).toBeCloseTo(8 - 0.4, 10);
	});

	it("leaves out keys with no price, and ignores input and output", () => {
		expect(
			cacheSavingOf({
				"claude-mystery-1": counts({ cache_read: MILLION }),
				"claude-opus-5-5": counts({ input: MILLION, output: MILLION }),
			}),
		).toEqual({ saved_usd: 0, premium_usd: 0 });
	});
});
