import { describe, expect, it } from "vitest";
import {
	isValidBucketed,
	isValidTiming,
	MAX_TIMING_COUNT,
	MAX_TIMING_KINDS,
} from "./session-timing.js";

/** Fourteen zeros with `n` at `index`. */
function only(index: number, n = 1): number[] {
	return Array.from({ length: 14 }, (_, i) => (i === index ? n : 0));
}

/** What the CLI sends for two runs of 640 and 700 ms. */
const OK = {
	runs: 2,
	sum_ms: 1340,
	min_ms: 640,
	max_ms: 700,
	buckets: only(4, 2),
};

describe("isValidBucketed", () => {
	it("accepts what the CLI sends", () => {
		expect(isValidBucketed(OK)).toBe(true);
	});

	it("refuses a key the CLI doesn't send", () => {
		expect(isValidBucketed({ ...OK, durations: [640, 700] })).toBe(false);
	});

	it("refuses buckets that don't sum to runs", () => {
		expect(isValidBucketed({ ...OK, buckets: only(4, 3) })).toBe(false);
	});

	it("refuses the wrong number of buckets", () => {
		expect(isValidBucketed({ ...OK, buckets: [0, 0, 0, 0, 2] })).toBe(false);
	});

	it("refuses a negative or fractional bucket", () => {
		const negative = only(4, 3);
		negative[0] = -1;
		expect(isValidBucketed({ ...OK, buckets: negative })).toBe(false);
		expect(isValidBucketed({ ...OK, buckets: only(4, 1.5) })).toBe(false);
	});

	it("refuses a min above the max, or outside a millisecond to an hour", () => {
		expect(isValidBucketed({ ...OK, min_ms: 701 })).toBe(false);
		expect(isValidBucketed({ ...OK, min_ms: 0 })).toBe(false);
		expect(
			isValidBucketed({
				runs: 1,
				sum_ms: 3_600_001,
				min_ms: 3_600_001,
				max_ms: 3_600_001,
				buckets: only(13),
			}),
		).toBe(false);
	});

	it("refuses a min or max that isn't in the first or last filled bucket", () => {
		expect(isValidBucketed({ ...OK, min_ms: 40, sum_ms: 740 })).toBe(false);
		expect(isValidBucketed({ ...OK, max_ms: 5000, sum_ms: 5640 })).toBe(false);
	});

	it("refuses a total no set of runs between the min and max could make", () => {
		expect(isValidBucketed({ ...OK, sum_ms: 1279 })).toBe(false);
		expect(isValidBucketed({ ...OK, sum_ms: 1401 })).toBe(false);
	});

	it("refuses no runs, and more than the count cap", () => {
		expect(
			isValidBucketed({ ...OK, runs: 0, sum_ms: 0, buckets: only(4, 0) }),
		).toBe(false);
		expect(
			isValidBucketed({
				runs: MAX_TIMING_COUNT + 1,
				sum_ms: (MAX_TIMING_COUNT + 1) * 640,
				min_ms: 640,
				max_ms: 640,
				buckets: only(4, MAX_TIMING_COUNT + 1),
			}),
		).toBe(false);
	});
});

describe("isValidTiming", () => {
	const KIND = "historian.retrieval.complete";

	it("accepts null, which clears", () => {
		expect(isValidTiming(null)).toBe(true);
	});

	it("accepts runs, a failed slot, skips and dropped values", () => {
		expect(
			isValidTiming({
				[KIND]: { ok: OK, failed: OK, skipped: 9, dropped: 2 },
			}),
		).toBe(true);
		expect(isValidTiming({ [KIND]: { skipped: 3 } })).toBe(true);
	});

	it("refuses a key the CLI doesn't send, at either level", () => {
		expect(isValidTiming({ [KIND]: { ok: OK, outcome: "surfaced" } })).toBe(
			false,
		);
		expect(isValidTiming([{ [KIND]: { ok: OK } }])).toBe(false);
	});

	it("refuses an empty map and an empty kind", () => {
		expect(isValidTiming({})).toBe(false);
		expect(isValidTiming({ [KIND]: {} })).toBe(false);
	});

	it("refuses a zero count, which the CLI leaves out", () => {
		expect(isValidTiming({ [KIND]: { skipped: 0 } })).toBe(false);
	});

	it("refuses a kind that isn't an event type with a plugin name", () => {
		for (const kind of [
			"historian",
			"Historian.retrieval.complete",
			"../etc.passwd",
			`${"a".repeat(65)}.x`,
			"__proto__.x",
		]) {
			expect(isValidTiming({ [kind]: { ok: OK } })).toBe(false);
		}
	});

	it("caps the kinds per session", () => {
		const at = (n: number) =>
			Object.fromEntries(
				Array.from({ length: n }, (_, i) => [`p${i}.run.complete`, { ok: OK }]),
			);
		expect(isValidTiming(at(MAX_TIMING_KINDS))).toBe(true);
		expect(isValidTiming(at(MAX_TIMING_KINDS + 1))).toBe(false);
	});
});
