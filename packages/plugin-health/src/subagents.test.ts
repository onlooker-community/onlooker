import { describe, expect, it } from "vitest";
import {
	isValidSubagentsShape,
	MAX_SUBAGENT_KEYS,
	MAX_SUBAGENT_MS,
	OTHER_AGENT,
	type SubagentCounts,
} from "./subagents";
import { BUCKETS, type Bucketed, bucketOf } from "./timing";

/** Two timed runs, 21 s and 280 s. */
function duration(overrides: Partial<Bucketed> = {}): Bucketed {
	const buckets = Array.from({ length: BUCKETS }, () => 0);
	buckets[bucketOf(21_000)] += 1;
	buckets[bucketOf(280_000)] += 1;
	return {
		runs: 2,
		sum_ms: 301_000,
		min_ms: 21_000,
		max_ms: 280_000,
		buckets,
		...overrides,
	};
}

const counts = {
	input: 10,
	cache_write_5m: 0,
	cache_write_1h: 0,
	cache_read: 5,
	output: 3,
};

/** Three runs: two finished and timed, one unfinished. */
function agent(overrides: Partial<SubagentCounts> = {}): SubagentCounts {
	return {
		runs: 3,
		finished: 2,
		unfinished: 1,
		duration: duration(),
		usage: { "claude-opus-5-5": counts },
		...overrides,
	};
}

describe("isValidSubagentsShape", () => {
	it("accepts known agents with counts that agree", () => {
		expect(
			isValidSubagentsShape({
				"general-purpose": agent(),
				"tribunal:tribunal-actor": agent({ duration: null, usage: null }),
				[OTHER_AGENT]: agent(),
			}),
		).toBe(true);
	});

	it("refuses an agent name off the list", () => {
		expect(isValidSubagentsShape({ "task6-impl": agent() })).toBe(false);
	});

	it("refuses an empty object, which a session with no agent sends as null", () => {
		expect(isValidSubagentsShape({})).toBe(false);
		expect(isValidSubagentsShape(null)).toBe(false);
	});

	it("refuses a missing or extra field", () => {
		const { usage: _, ...missing } = agent();
		expect(isValidSubagentsShape({ Explore: missing })).toBe(false);
		expect(
			isValidSubagentsShape({ Explore: { ...agent(), description: "x" } }),
		).toBe(false);
	});

	it("refuses more finished and unfinished than runs", () => {
		expect(isValidSubagentsShape({ Explore: agent({ runs: 2 }) })).toBe(false);
		expect(isValidSubagentsShape({ Explore: agent({ runs: 0 }) })).toBe(false);
	});

	it("accepts runs with no meta file, in neither finished nor unfinished", () => {
		expect(
			isValidSubagentsShape({
				[OTHER_AGENT]: agent({ runs: 5, finished: 2, unfinished: 0 }),
			}),
		).toBe(true);
	});

	it("refuses more timed runs than finished ones", () => {
		expect(
			isValidSubagentsShape({ Plan: agent({ finished: 1, unfinished: 0 }) }),
		).toBe(false);
	});

	it("refuses run times that can't be true", () => {
		const bad: Partial<Bucketed>[] = [
			{ sum_ms: 1000 },
			{ min_ms: 0 },
			{ max_ms: MAX_SUBAGENT_MS + 1 },
			{ buckets: duration().buckets.slice(1) },
			{ min_ms: 300_000 },
		];
		for (const over of bad) {
			expect(
				isValidSubagentsShape({ Plan: agent({ duration: duration(over) }) }),
			).toBe(false);
		}
	});

	it("keeps a run of up to a day", () => {
		const buckets = Array.from({ length: BUCKETS }, () => 0);
		buckets[BUCKETS - 1] = 1;
		const day = {
			runs: 1,
			sum_ms: MAX_SUBAGENT_MS,
			min_ms: MAX_SUBAGENT_MS,
			max_ms: MAX_SUBAGENT_MS,
			buckets,
		};
		expect(
			isValidSubagentsShape({
				Plan: agent({ runs: 1, finished: 1, unfinished: 0, duration: day }),
			}),
		).toBe(true);
	});

	it("refuses empty usage, and more keys than the cap", () => {
		expect(isValidSubagentsShape({ Plan: agent({ usage: {} }) })).toBe(false);
		const many = Object.fromEntries(
			Array.from({ length: MAX_SUBAGENT_KEYS + 1 }, (_, i) => [
				`m${i}`,
				counts,
			]),
		);
		expect(isValidSubagentsShape({ Plan: agent({ usage: many }) })).toBe(false);
	});
});
