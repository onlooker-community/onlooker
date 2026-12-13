import { describe, expect, it } from "vitest";
import type { UsageCounts } from "../api/spendApi";
import {
	cacheShare,
	formatShare,
	formatTokens,
	fullDate,
	longDay,
	modelName,
	projectCost,
	sessionCostStat,
	shortDay,
	totalTokens,
} from "./spend";

const counts = (partial: Partial<UsageCounts> = {}): UsageCounts => ({
	input: 0,
	cache_write_5m: 0,
	cache_write_1h: 0,
	cache_read: 0,
	output: 0,
	...partial,
});

describe("formatTokens", () => {
	it("reads at a glance", () => {
		expect(formatTokens(312)).toBe("312");
		expect(formatTokens(920_000)).toBe("920K");
		expect(formatTokens(18_440_000)).toBe("18.4M");
		expect(formatTokens(2_100_000_000)).toBe("2.1B");
	});
});

describe("totalTokens and cacheShare", () => {
	it("adds every category", () => {
		expect(
			totalTokens(
				counts({
					input: 1,
					cache_write_5m: 2,
					cache_write_1h: 3,
					cache_read: 4,
					output: 5,
				}),
			),
		).toBe(15);
	});

	// Reads over input + writes + reads; output isn't input.
	it("is the share of input read from cache", () => {
		expect(
			cacheShare(
				counts({
					input: 10,
					cache_write_5m: 5,
					cache_write_1h: 5,
					cache_read: 80,
					output: 1000,
				}),
			),
		).toBe(0.8);
	});

	it("is null with no input to share", () => {
		expect(cacheShare(counts({ output: 7 }))).toBeNull();
	});
});

describe("sessionCostStat", () => {
	it("shows nothing for a session with no usage, never $0", () => {
		expect(sessionCostStat(null, null)).toBeNull();
	});

	it("is an estimate", () => {
		expect(
			sessionCostStat(
				{ "claude-opus-5-5": counts({ output: 1_000_000 }) },
				{ usd: 20, unpriced: [] },
			),
		).toEqual({ value: "$20.00", label: "estimated cost" });
	});

	it("says when some tokens are left out", () => {
		expect(
			sessionCostStat(
				{
					"claude-opus-5-5": counts({ output: 1_000_000 }),
					"claude-mystery-1": counts({ output: 5 }),
				},
				{ usd: 20, unpriced: ["claude-mystery-1"] },
			),
		).toEqual({ value: "$20.00", label: "estimated cost, priced tokens only" });
	});

	it("shows tokens, not $0, when nothing has a price", () => {
		expect(
			sessionCostStat(
				{ "claude-mystery-1": counts({ input: 1_500, output: 500 }) },
				{ usd: 0, unpriced: ["claude-mystery-1"] },
			),
		).toEqual({ value: "2K", label: "tokens, no list price" });
	});
});

describe("projectCost", () => {
	it("is a dash with no usage on record, not $0", () => {
		expect(projectCost({ cost: null, cost_has_unpriced: false })).toEqual({
			text: "—",
			note: null,
		});
	});

	it("is the estimate, noting what it leaves out", () => {
		expect(projectCost({ cost: 12.1, cost_has_unpriced: false })).toEqual({
			text: "$12.10",
			note: null,
		});
		expect(projectCost({ cost: 12.1, cost_has_unpriced: true }).note).toMatch(
			/no list price/,
		);
	});

	it("says there is no price rather than $0", () => {
		expect(projectCost({ cost: 0, cost_has_unpriced: true }).text).toBe(
			"No list price",
		);
	});
});

describe("formatShare", () => {
	it("rounds to a whole percent, and keeps a sliver visible", () => {
		expect(formatShare(0.614)).toBe("61%");
		expect(formatShare(1)).toBe("100%");
		expect(formatShare(0.001)).toBe("<1%");
		expect(formatShare(0)).toBe("0%");
	});
});

describe("modelName", () => {
	it("names a Claude model the way people say it", () => {
		expect(modelName("claude-opus-5-5")).toBe("Opus 5.5");
		expect(modelName("claude-haiku-4-5-20251001")).toBe("Haiku 4.5");
		expect(modelName("claude-opus-5")).toBe("Opus 5");
		expect(modelName("claude-sonnet-4-6")).toBe("Sonnet 4.6");
	});

	it("shows any other id as itself", () => {
		expect(modelName("claude-mystery-1")).toBe("claude-mystery-1");
		expect(modelName("<synthetic>")).toBe("<synthetic>");
		expect(modelName("unknown")).toBe("Unknown model");
	});
});

describe("calendar dates", () => {
	// The API counted the day in the reader's zone already; a zone west of
	// UTC must not move it back a day.
	it("writes the date it was given", () => {
		expect(shortDay("2026-12-09")).toBe("Wed 9");
		expect(longDay("2026-12-09")).toBe("Wednesday 9 December");
		expect(fullDate("2026-12-12")).toBe("12 December 2026");
	});
});
