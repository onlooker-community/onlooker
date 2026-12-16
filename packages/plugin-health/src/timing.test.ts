import { describe, expect, it } from "vitest";
import {
	BUCKET_UPPER_MS,
	BUCKETS,
	type Bucketed,
	bandsOf,
	bucketOf,
	emptyBucketed,
	estimate,
	MIN_RUNS,
	merge,
	overFifteen,
	PERIOD_WEEKS,
	periodOf,
	periodsOf,
	SLOWER_FACTOR,
	SLOWER_MIN_SECONDS,
	speedOf,
	verdictOf,
} from "./timing";

/** Folds raw durations the way the CLI does, for tests only. */
function fold(durations: number[]): Bucketed {
	const out = emptyBucketed();
	for (const ms of durations) {
		out.runs += 1;
		out.sum_ms += ms;
		out.min_ms = out.runs === 1 ? ms : Math.min(out.min_ms, ms);
		out.max_ms = Math.max(out.max_ms, ms);
		out.buckets[bucketOf(ms)] += 1;
	}
	return out;
}

const exactQuantile = (sorted: number[], q: number) =>
	sorted[Math.max(1, Math.ceil(q * sorted.length)) - 1] as number;

describe("bucketOf", () => {
	it("puts each edge in the bucket it starts", () => {
		expect(bucketOf(1)).toBe(0);
		expect(bucketOf(49)).toBe(0);
		expect(bucketOf(50)).toBe(1);
		expect(bucketOf(999)).toBe(4);
		expect(bucketOf(1000)).toBe(5);
		expect(bucketOf(14_999)).toBe(7);
		expect(bucketOf(15_000)).toBe(8);
		expect(bucketOf(59_999)).toBe(9);
		expect(bucketOf(60_000)).toBe(10);
		expect(bucketOf(899_999)).toBe(12);
		expect(bucketOf(900_000)).toBe(13);
		expect(bucketOf(3_600_000)).toBe(13);
	});

	it("has one more bucket than edges", () => {
		expect(BUCKETS).toBe(BUCKET_UPPER_MS.length + 1);
		expect(BUCKETS).toBe(14);
	});
});

describe("bandsOf", () => {
	it("sums the fine buckets into the five display bands", () => {
		const h = fold([
			10, 900, 1000, 4999, 5000, 14_999, 15_000, 59_999, 60_000, 3_600_000,
		]);
		expect(bandsOf(h.buckets)).toEqual([2, 2, 2, 2, 2]);
		expect(overFifteen(h.buckets)).toBe(4);
	});
});

describe("merge", () => {
	it("adds counts and keeps the smallest min and largest max", () => {
		const merged = merge(fold([100, 200]), fold([50, 3000]));
		expect(merged).toEqual(fold([100, 200, 50, 3000]));
	});

	it("leaves an empty side out of min", () => {
		expect(merge(emptyBucketed(), fold([300]))).toEqual(fold([300]));
		expect(merge(fold([300]), emptyBucketed())).toEqual(fold([300]));
	});
});

describe("estimate", () => {
	it("is null with no runs", () => {
		expect(estimate(emptyBucketed(), 0.5)).toBeNull();
	});

	it("is the run itself when there is one", () => {
		expect(estimate(fold([1234]), 0.5)).toBe(1234);
		expect(estimate(fold([1234]), 0.95)).toBe(1234);
	});

	it("stays inside the observed min and max", () => {
		const h = fold([5100, 5200, 5300]);
		const median = estimate(h, 0.5) as number;
		expect(median).toBeGreaterThanOrEqual(5100);
		expect(median).toBeLessThanOrEqual(5300);
	});

	it("bounds the open last bucket by the max", () => {
		const h = fold([61_000, 62_000, 90_000]);
		expect(estimate(h, 0.95)).toBeLessThanOrEqual(90_000);
	});

	// Spread across buckets the way a real plugin's runs are: the estimate has
	// to land in the same display band as the exact value.
	it("lands in the exact value's band for a spread of runs", () => {
		const durations: number[] = [];
		for (let i = 0; i < 400; i++) durations.push(Math.round(80 * 1.012 ** i));
		const sorted = [...durations].sort((a, b) => a - b);
		const h = fold(durations);
		for (const q of [0.5, 0.95]) {
			const exact = exactQuantile(sorted, q);
			const est = estimate(h, q) as number;
			expect(bucketOf(est)).toBe(bucketOf(exact));
		}
	});
});

describe("periodOf", () => {
	it("gives no typical run below MIN_RUNS", () => {
		const h = fold(Array.from({ length: MIN_RUNS - 1 }, () => 2000));
		expect(periodOf(h)).toEqual({
			runs: MIN_RUNS - 1,
			median_ms: null,
			p95_ms: null,
			over_15s: 0,
		});
	});

	it("gives both estimates at MIN_RUNS", () => {
		const h = fold(Array.from({ length: MIN_RUNS }, () => 2000));
		expect(periodOf(h)).toEqual({
			runs: MIN_RUNS,
			median_ms: 2000,
			p95_ms: 2000,
			over_15s: 0,
		});
	});
});

describe("periodsOf", () => {
	it("merges the last PERIOD_WEEKS weeks and the ones before them", () => {
		expect(PERIOD_WEEKS).toBe(4);
		const weeks = [
			...Array.from({ length: 4 }, () => fold([9999])),
			...Array.from({ length: 4 }, () => fold([1000, 1000, 1000])),
			...Array.from({ length: 4 }, () => fold([3000, 3000, 3000])),
		];
		const { current, previous } = periodsOf(weeks);
		expect(current.bucketed.runs).toBe(12);
		expect(previous.bucketed.runs).toBe(12);
		expect(current.period.median_ms).toBe(3000);
		expect(previous.period.median_ms).toBe(1000);
	});

	it("counts an empty week as no runs, not as a zero-second one", () => {
		const weeks = Array.from({ length: 12 }, () => emptyBucketed());
		const { current } = periodsOf(weeks);
		expect(current.period).toEqual({
			runs: 0,
			median_ms: null,
			p95_ms: null,
			over_15s: 0,
		});
	});
});

describe("speedOf", () => {
	const at = (median_ms: number | null, runs = MIN_RUNS) => ({
		runs,
		median_ms,
		p95_ms: median_ms,
		over_15s: 0,
	});

	it("is thin when either period has too few runs", () => {
		expect(speedOf(at(null, 3), at(1000))).toBe("thin");
		expect(speedOf(at(6000), at(null, 9))).toBe("thin");
	});

	it("is slower at exactly the factor and exactly the extra second", () => {
		expect(SLOWER_FACTOR).toBe(2);
		expect(SLOWER_MIN_SECONDS).toBe(1);
		expect(speedOf(at(2000), at(1000))).toBe("slower");
	});

	it("needs both the factor and the extra second", () => {
		// Twice as long, but only 0.4s longer.
		expect(speedOf(at(800), at(400))).toBe("same");
		// A second longer, but not twice as long.
		expect(speedOf(at(2999), at(1500))).toBe("same");
		expect(speedOf(at(1999), at(1000))).toBe("same");
	});

	it("is faster at the mirror of the slower rule", () => {
		expect(speedOf(at(1000), at(2000))).toBe("faster");
		expect(speedOf(at(400), at(800))).toBe("same");
	});
});

describe("verdictOf", () => {
	it("keeps slow and failing apart", () => {
		expect(verdictOf("slower", false)).toBe("slower");
		expect(verdictOf("same", true)).toBe("failing");
		expect(verdictOf("slower", true)).toBe("both");
		expect(verdictOf("same", false)).toBe("fine");
		expect(verdictOf("faster", false)).toBe("fine");
	});

	it("still names a failure when speed is too thin to call", () => {
		expect(verdictOf("thin", true)).toBe("failing");
		expect(verdictOf("thin", false)).toBe("thin");
	});

	it("gives a plugin with no timing its failure verdict alone", () => {
		expect(verdictOf(null, true)).toBe("failing");
		expect(verdictOf(null, false)).toBe("fine");
	});
});
