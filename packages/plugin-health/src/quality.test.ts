import { describe, expect, it } from "vitest";
import {
	ASSAYER_VERDICTS,
	isValidQuality,
	MAX_QUALITY_COUNT,
	QUALITY_METRICS,
	QUALITY_PLUGINS,
	type QualityCounts,
	SCORE_BUCKETS,
	scoreBucketOf,
	scorePercentile,
	TRIBUNAL_BLOCK_REASONS,
	TRIBUNAL_OUTCOMES,
} from "./quality";

describe("QUALITY_METRICS", () => {
	// The category's whole vocabulary: every name a fixed string, so nothing
	// that reaches the API can be free text or an identifier.
	it("is 26 tribunal names and 9 assayer names, with no duplicates", () => {
		expect(QUALITY_METRICS).toHaveLength(35);
		expect(new Set(QUALITY_METRICS).size).toBe(35);
		const plugins = QUALITY_METRICS.map((m) => m.split(".")[0]);
		expect(plugins.filter((p) => p === "tribunal")).toHaveLength(26);
		expect(plugins.filter((p) => p === "assayer")).toHaveLength(9);
	});

	it("names only plugins in QUALITY_PLUGINS", () => {
		for (const metric of QUALITY_METRICS) {
			expect(QUALITY_PLUGINS.has(metric.split(".")[0])).toBe(true);
		}
	});

	// Echo is left out: nothing emits echo.suite.complete (ADR-005).
	it("has no echo metric", () => {
		expect(QUALITY_PLUGINS.has("echo")).toBe(false);
	});

	it("covers every outcome, reason and verdict, plus other", () => {
		for (const outcome of [...TRIBUNAL_OUTCOMES, "other"]) {
			expect(QUALITY_METRICS).toContain(`tribunal.run.${outcome}`);
		}
		for (const reason of [...TRIBUNAL_BLOCK_REASONS, "other"]) {
			expect(QUALITY_METRICS).toContain(`tribunal.blocked.${reason}`);
		}
		for (const verdict of [...ASSAYER_VERDICTS, "other"]) {
			expect(QUALITY_METRICS).toContain(`assayer.audit.${verdict}`);
		}
		for (let b = 0; b < SCORE_BUCKETS; b++) {
			expect(QUALITY_METRICS).toContain(`tribunal.score.b${b}`);
		}
	});
});

describe("scoreBucketOf", () => {
	it("puts each tenth in its own bucket, and 1.0 in the top one", () => {
		expect(scoreBucketOf(0)).toBe(0);
		expect(scoreBucketOf(0.09)).toBe(0);
		expect(scoreBucketOf(0.1)).toBe(1);
		expect(scoreBucketOf(0.75)).toBe(7);
		expect(scoreBucketOf(0.99)).toBe(9);
		expect(scoreBucketOf(1)).toBe(9);
	});

	// The Stop gate passes the judge's raw score, unclamped.
	it("refuses a score outside 0..1 or not a finite number", () => {
		for (const bad of [-0.1, 1.4, Number.NaN, Number.POSITIVE_INFINITY]) {
			expect(scoreBucketOf(bad)).toBeNull();
		}
	});
});

describe("scorePercentile", () => {
	const buckets = (counts: Record<number, number>) =>
		Array.from({ length: SCORE_BUCKETS }, (_, b) => counts[b] ?? 0);

	it("reads a percentile at its bucket's midpoint", () => {
		expect(scorePercentile(buckets({ 7: 4 }), 0.5)).toBeCloseTo(0.75);
		expect(scorePercentile(buckets({ 2: 1, 8: 3 }), 0.25)).toBeCloseTo(0.25);
		expect(scorePercentile(buckets({ 2: 1, 8: 3 }), 0.5)).toBeCloseTo(0.85);
	});

	it("has nothing to say about a week with no scores", () => {
		expect(scorePercentile(buckets({}), 0.5)).toBeNull();
	});
});

describe("isValidQuality", () => {
	const valid: QualityCounts = {
		"tribunal.run.accepted": 3,
		"tribunal.run.rejected": 1,
		"tribunal.score.b7": 2,
		"tribunal.score.b8": 2,
		"tribunal.iterations.sum": 5,
		"tribunal.iterations.max": 2,
		"tribunal.threshold.min": 750,
		"tribunal.threshold.max": 750,
		"tribunal.blocked.low_score": 1,
		"assayer.audit.clean": 2,
		"assayer.claims.total": 14,
		"assayer.claims.corroborated": 9,
		"assayer.claims.contradicted": 1,
		"assayer.claims.unverified": 3,
	};

	it("accepts the spec's example", () => {
		expect(isValidQuality(valid)).toBe(true);
	});

	it.each([
		["not an object", 3],
		["an array", []],
		["null", null],
		["an empty object", {}],
		["a name outside the vocabulary", { "tribunal.task_id": 1 }],
		["an echo name", { "echo.suite.drift": 1 }],
		["a zero", { "tribunal.run.accepted": 0 }],
		["a fraction", { "tribunal.run.accepted": 1.5 }],
		["a string", { "tribunal.run.accepted": "1" }],
		[
			"a count over the cap",
			{ "tribunal.run.accepted": MAX_QUALITY_COUNT + 1 },
		],
		["a threshold over 1000", { ...valid, "tribunal.threshold.max": 1001 }],
	])("refuses %s", (_, value) => {
		expect(isValidQuality(value)).toBe(false);
	});

	it("refuses more scores than runs", () => {
		expect(isValidQuality({ ...valid, "tribunal.score.b9": 1 })).toBe(false);
	});

	it("refuses a largest iteration count above the sum", () => {
		expect(isValidQuality({ ...valid, "tribunal.iterations.max": 6 })).toBe(
			false,
		);
	});

	it("refuses a threshold without its pair, or min above max", () => {
		const { "tribunal.threshold.max": _, ...onlyMin } = valid;
		expect(isValidQuality(onlyMin)).toBe(false);
		expect(
			isValidQuality({
				...valid,
				"tribunal.threshold.min": 800,
				"tribunal.threshold.max": 700,
			}),
		).toBe(false);
	});

	it("refuses more checked claims than claims", () => {
		expect(isValidQuality({ ...valid, "assayer.claims.unverified": 5 })).toBe(
			false,
		);
	});

	it("refuses an object with a prototype-shaped key", () => {
		expect(isValidQuality(JSON.parse('{"__proto__": 1}'))).toBe(false);
	});
});
