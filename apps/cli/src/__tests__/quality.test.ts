import { describe, expect, it } from "vitest";
import {
	foldQuality,
	MAX_QUALITY_COUNT,
	QUALITY_EVENTS,
	QUALITY_METRICS,
	type QualityRecord,
	qualityOf,
	THRESHOLD_EVENT,
} from "../quality";

/**
 * The quality fold (ONL-374): every check in §3 of
 * docs/superpowers/specs/2026-12-17-quality-category-design.md, and that only
 * fixed names and counts come out of it.
 */

/** A task id as the Stop gate writes one. It must never leave the fold. */
const TASK = "01JF3K9QZ8M2X7V4R6T1N5B0CD";
/** A failed criterion's text, which the fold never reads. */
const CRITERION = "Handles the empty-cart case without throwing";

const read = (kind: string, payload: unknown): QualityRecord => {
	const record = qualityOf(kind, payload);
	if (record === null) throw new Error(`no record for ${kind}`);
	return record;
};

const start = (threshold: unknown, task_id: unknown = TASK) =>
	read(THRESHOLD_EVENT, {
		task_id,
		score_threshold: threshold,
		judge_types: ["standard"],
		gate_policy: "strict",
	});

const complete = (over: Record<string, unknown> = {}) =>
	read("tribunal.session.complete", {
		task_id: TASK,
		outcome: "accepted",
		final_score: 0.82,
		iterations_used: 1,
		total_cost_usd: 0.4321,
		total_duration_ms: 48_213,
		...over,
	});

const blocked = (reason: unknown) =>
	read("tribunal.gate.blocked", {
		task_id: TASK,
		iteration_id: "01JF3KA0000000000000000000",
		reason,
		failed_criterion: CRITERION,
		final_score: 0.41,
	});

const audit = (over: Record<string, unknown> = {}) =>
	read("assayer.audit.complete", {
		audit_id: "aud-7f3e",
		claim_count: 5,
		corroborated: 3,
		contradicted: 1,
		unverified: 1,
		verdict: "contradictions_found",
		duration_ms: 812,
		...over,
	});

/**
 * The API's rules (packages/plugin-health's isValidQuality), restated: the CLI
 * doesn't depend on plugin-health, so its tests can't import the validator.
 * scripts/source-guards.test.sh keeps the metric lists equal.
 */
function assertValid(value: unknown): void {
	expect(typeof value).toBe("object");
	expect(value).not.toBeNull();
	const counts = value as Record<string, number>;
	const entries = Object.entries(counts);
	expect(entries.length).toBeGreaterThan(0);
	for (const [name, n] of entries) {
		expect(QUALITY_METRICS as readonly string[]).toContain(name);
		const cap = name.startsWith("tribunal.threshold.")
			? 1000
			: MAX_QUALITY_COUNT;
		expect(Number.isInteger(n) && n >= 1 && n <= cap).toBe(true);
	}
	const sum = (prefix: string) =>
		entries
			.filter(([name]) => name.startsWith(prefix))
			.reduce((total, [, n]) => total + n, 0);
	expect(sum("tribunal.score.")).toBeLessThanOrEqual(sum("tribunal.run."));
	const iterSum = counts["tribunal.iterations.sum"];
	const iterMax = counts["tribunal.iterations.max"];
	expect(iterSum === undefined).toBe(iterMax === undefined);
	if (iterSum !== undefined) expect(iterMax).toBeLessThanOrEqual(iterSum);
	const low = counts["tribunal.threshold.min"];
	const high = counts["tribunal.threshold.max"];
	expect(low === undefined).toBe(high === undefined);
	if (low !== undefined) expect(low).toBeLessThanOrEqual(high as number);
	expect(
		(counts["assayer.claims.corroborated"] ?? 0) +
			(counts["assayer.claims.contradicted"] ?? 0) +
			(counts["assayer.claims.unverified"] ?? 0),
	).toBeLessThanOrEqual(counts["assayer.claims.total"] ?? 0);
}

describe("QUALITY_EVENTS", () => {
	it("names the two tribunal events and assayer's audit, nothing else", () => {
		expect([...QUALITY_EVENTS].sort()).toEqual([
			"assayer.audit.complete",
			"tribunal.gate.blocked",
			"tribunal.session.complete",
		]);
	});

	it("leaves echo out: nothing emits echo.suite.complete", () => {
		expect(QUALITY_EVENTS.has("echo.suite.complete")).toBe(false);
		expect(QUALITY_METRICS.some((m) => m.startsWith("echo."))).toBe(false);
	});

	it("reads tribunal.session.start for the threshold, but not as a quality event", () => {
		expect(THRESHOLD_EVENT).toBe("tribunal.session.start");
		expect(QUALITY_EVENTS.has(THRESHOLD_EVENT)).toBe(false);
	});
});

describe("QUALITY_METRICS", () => {
	it("holds the 35 names of the vocabulary", () => {
		expect(QUALITY_METRICS).toHaveLength(35);
		expect(new Set(QUALITY_METRICS).size).toBe(35);
	});
});

describe("qualityOf", () => {
	it("is null for an event it doesn't read, or a payload that isn't an object", () => {
		expect(qualityOf("tribunal.verdict.recorded", { score: 0.9 })).toBeNull();
		expect(qualityOf("tribunal.session.complete", undefined)).toBeNull();
		expect(qualityOf("tribunal.session.complete", "x")).toBeNull();
		expect(qualityOf("assayer.audit.complete", [1])).toBeNull();
	});

	it("never carries a criterion, an iteration id, an audit id, a cost or a duration", () => {
		const records = [
			complete(),
			blocked("criterion_floor"),
			audit(),
			start(0.75),
		];
		const text = JSON.stringify(records);
		expect(text).not.toContain(CRITERION);
		expect(text).not.toContain("01JF3KA");
		expect(text).not.toContain("aud-7f3e");
		expect(text).not.toContain("0.4321");
		expect(text).not.toContain("48213");
		expect(text).not.toContain("812");
		expect(text).not.toContain("strict");
	});
});

describe("foldQuality", () => {
	it("is null with no quality event, so none never reads as zero", () => {
		expect(foldQuality([])).toBeNull();
	});

	it("is null for a session with only a tribunal.session.start", () => {
		expect(foldQuality([start(0.75)])).toBeNull();
	});

	it("counts a run by outcome, buckets its score and sums its iterations", () => {
		const folded = foldQuality([
			complete({ final_score: 0.82, iterations_used: 1 }),
			complete({ outcome: "rejected", final_score: 0.41, iterations_used: 3 }),
		]);
		expect(folded).toEqual({
			"tribunal.run.accepted": 1,
			"tribunal.run.rejected": 1,
			"tribunal.score.b8": 1,
			"tribunal.score.b4": 1,
			"tribunal.iterations.sum": 4,
			"tribunal.iterations.max": 3,
		});
		assertValid(folded);
	});

	it("knows all four outcomes", () => {
		const folded = foldQuality(
			["accepted", "rejected", "exhausted_iterations", "aborted"].map(
				(outcome) => complete({ outcome }),
			),
		);
		expect(folded).toMatchObject({
			"tribunal.run.accepted": 1,
			"tribunal.run.rejected": 1,
			"tribunal.run.exhausted_iterations": 1,
			"tribunal.run.aborted": 1,
		});
	});

	it("counts an outcome outside the enum as other, never the string", () => {
		const folded = foldQuality([
			complete({ outcome: "accepted-ish (judge was unsure)" }),
			complete({ outcome: 7 }),
		]);
		expect(folded?.["tribunal.run.other"]).toBe(2);
		expect(JSON.stringify(folded)).not.toContain("unsure");
		assertValid(folded);
	});

	it("puts 1.0 in the top bucket and 0 in the bottom one", () => {
		const folded = foldQuality([
			complete({ final_score: 1 }),
			complete({ final_score: 0 }),
			complete({ final_score: 0.999 }),
		]);
		expect(folded?.["tribunal.score.b9"]).toBe(2);
		expect(folded?.["tribunal.score.b0"]).toBe(1);
	});

	it("drops an unclamped score of 1.4, still counting the run", () => {
		const folded = foldQuality([complete({ final_score: 1.4 })]);
		expect(folded).toEqual({
			"tribunal.run.accepted": 1,
			"tribunal.iterations.sum": 1,
			"tribunal.iterations.max": 1,
			"tribunal.dropped": 1,
		});
		assertValid(folded);
	});

	it("drops a score that is negative, not finite, not a number or absent", () => {
		const folded = foldQuality([
			complete({ final_score: -0.1 }),
			complete({ final_score: Number.NaN }),
			complete({ final_score: Number.POSITIVE_INFINITY }),
			complete({ final_score: "0.8" }),
			complete({ final_score: undefined }),
		]);
		expect(folded?.["tribunal.dropped"]).toBe(5);
		expect(
			Object.keys(folded ?? {}).filter((k) => k.startsWith("tribunal.score.")),
		).toEqual([]);
	});

	it("drops iterations outside 1..100 or not whole, and sums only valid ones", () => {
		const folded = foldQuality([
			complete({ iterations_used: 0 }),
			complete({ iterations_used: 101 }),
			complete({ iterations_used: 2.5 }),
			complete({ iterations_used: "3" }),
			complete({ iterations_used: 100 }),
		]);
		expect(folded?.["tribunal.dropped"]).toBe(4);
		expect(folded?.["tribunal.iterations.sum"]).toBe(100);
		expect(folded?.["tribunal.iterations.max"]).toBe(100);
		assertValid(folded);
	});

	it("leaves iterations out entirely when none was valid", () => {
		const folded = foldQuality([complete({ iterations_used: -1 })]);
		expect(folded).not.toHaveProperty("tribunal.iterations.sum");
		expect(folded).not.toHaveProperty("tribunal.iterations.max");
		assertValid(folded);
	});

	it("counts blocks by reason, and a free-text reason as other", () => {
		const folded = foldQuality([
			blocked("low_score"),
			blocked("low_score"),
			blocked("meta_override"),
			blocked("bias_detected"),
			blocked("dissent_unresolved"),
			blocked("criterion_floor"),
			blocked("the judge thought the tests were thin"),
			blocked(undefined),
		]);
		expect(folded).toEqual({
			"tribunal.blocked.low_score": 2,
			"tribunal.blocked.meta_override": 1,
			"tribunal.blocked.bias_detected": 1,
			"tribunal.blocked.dissent_unresolved": 1,
			"tribunal.blocked.criterion_floor": 1,
			"tribunal.blocked.other": 2,
		});
		expect(JSON.stringify(folded)).not.toContain("thin");
		assertValid(folded);
	});

	it("never lets a failed criterion or a task id into the output", () => {
		const folded = foldQuality([
			start(0.75),
			complete(),
			blocked("criterion_floor"),
		]);
		const text = JSON.stringify(folded);
		expect(text).not.toContain(CRITERION);
		expect(text).not.toContain(TASK);
		assertValid(folded);
	});

	describe("the threshold join", () => {
		it("joins a run to its start by task id, in thousandths", () => {
			const folded = foldQuality([start(0.75), complete()]);
			expect(folded).toMatchObject({
				"tribunal.threshold.min": 750,
				"tribunal.threshold.max": 750,
			});
			expect(JSON.stringify(folded)).not.toContain(TASK);
			assertValid(folded);
		});

		it("takes the lowest and highest over the session's runs", () => {
			const other = "01JF3M0000000000000000ZZZZ";
			const folded = foldQuality([
				start(0.75),
				start(0.8, other),
				complete(),
				complete({ task_id: other }),
			]);
			expect(folded).toMatchObject({
				"tribunal.threshold.min": 750,
				"tribunal.threshold.max": 800,
			});
			expect(JSON.stringify(folded)).not.toContain(other);
		});

		it("joins a start that arrives after its completion", () => {
			expect(foldQuality([complete(), start(0.9)])).toMatchObject({
				"tribunal.threshold.min": 900,
				"tribunal.threshold.max": 900,
			});
		});

		it("gives no threshold to a run whose task never started", () => {
			const folded = foldQuality([
				start(0.75, "01JF3M0000000000000000AAAA"),
				complete(),
				complete({ task_id: undefined }),
			]);
			expect(folded).not.toHaveProperty("tribunal.threshold.min");
			expect(folded).not.toHaveProperty("tribunal.dropped");
			assertValid(folded);
		});

		it("gives no threshold to a start whose run never completed", () => {
			const folded = foldQuality([
				start(0.6),
				start(0.9, "01JF3M0000000000000000BBBB"),
				complete(),
			]);
			expect(folded).toMatchObject({
				"tribunal.threshold.min": 600,
				"tribunal.threshold.max": 600,
			});
		});

		it("drops a joined threshold outside 0..1, keeping the run", () => {
			const folded = foldQuality([start(1.5), complete()]);
			expect(folded).not.toHaveProperty("tribunal.threshold.min");
			expect(folded?.["tribunal.dropped"]).toBe(1);
			expect(folded?.["tribunal.run.accepted"]).toBe(1);
			assertValid(folded);
		});

		// The API stores thousandths from 1 to 1000; a threshold that rounds to
		// 0 can't be stored, so it counts as dropped rather than sent invalid.
		it("drops a threshold that rounds to 0 thousandths", () => {
			const folded = foldQuality([start(0), complete()]);
			expect(folded).not.toHaveProperty("tribunal.threshold.min");
			expect(folded?.["tribunal.dropped"]).toBe(1);
			assertValid(folded);
		});

		it("rounds to the nearest thousandth, and keeps 1.0 at 1000", () => {
			const other = "01JF3M0000000000000000CCCC";
			expect(
				foldQuality([
					start(0.7499),
					start(1, other),
					complete(),
					complete({ task_id: other }),
				]),
			).toMatchObject({
				"tribunal.threshold.min": 750,
				"tribunal.threshold.max": 1000,
			});
		});
	});

	it("counts an audit's verdict and adds up its claims", () => {
		const folded = foldQuality([
			audit(),
			audit({
				claim_count: 4,
				corroborated: 2,
				contradicted: 0,
				unverified: 1,
				verdict: "clean",
			}),
		]);
		expect(folded).toEqual({
			"assayer.audit.contradictions_found": 1,
			"assayer.audit.clean": 1,
			"assayer.claims.total": 9,
			"assayer.claims.corroborated": 5,
			"assayer.claims.contradicted": 1,
			"assayer.claims.unverified": 2,
		});
		assertValid(folded);
	});

	it("knows nothing_to_verify, and counts any other verdict as other", () => {
		const folded = foldQuality([
			audit({
				claim_count: 0,
				corroborated: 0,
				contradicted: 0,
				unverified: 0,
				verdict: "nothing_to_verify",
			}),
			audit({ verdict: "mostly fine" }),
		]);
		expect(folded).toMatchObject({
			"assayer.audit.nothing_to_verify": 1,
			"assayer.audit.other": 1,
		});
		expect(JSON.stringify(folded)).not.toContain("mostly");
		assertValid(folded);
	});

	it("drops a whole audit whose counts aren't whole numbers in 0..1000", () => {
		const folded = foldQuality([
			audit({
				claim_count: 1001,
				corroborated: 1001,
				contradicted: 0,
				unverified: 0,
			}),
			audit({ corroborated: -1 }),
			audit({ unverified: 0.5 }),
			audit({ contradicted: "1" }),
			audit({ claim_count: undefined }),
		]);
		expect(folded).toEqual({ "assayer.dropped": 5 });
		assertValid(folded);
	});

	it("drops a whole audit whose checked claims exceed claim_count", () => {
		const folded = foldQuality([
			audit({
				claim_count: 4,
				corroborated: 3,
				contradicted: 1,
				unverified: 1,
			}),
			audit(),
		]);
		expect(folded).toMatchObject({
			"assayer.dropped": 1,
			"assayer.audit.contradictions_found": 1,
			"assayer.claims.total": 5,
		});
		assertValid(folded);
	});

	it("keeps claims below min_confidence: the three may sum to less than the total", () => {
		const folded = foldQuality([
			audit({
				claim_count: 10,
				corroborated: 2,
				contradicted: 0,
				unverified: 1,
			}),
		]);
		expect(folded?.["assayer.claims.total"]).toBe(10);
		assertValid(folded);
	});

	it("omits every zero count", () => {
		const folded = foldQuality([
			audit({
				claim_count: 2,
				corroborated: 2,
				contradicted: 0,
				unverified: 0,
				verdict: "clean",
			}),
		]);
		expect(Object.values(folded ?? {}).every((n) => n > 0)).toBe(true);
		expect(folded).not.toHaveProperty("assayer.claims.contradicted");
	});

	it("caps each count, and stops adding a run anywhere past the cap", () => {
		const runs = Array.from({ length: MAX_QUALITY_COUNT + 2 }, () =>
			complete({ outcome: "accepted", final_score: 0.5, iterations_used: 1 }),
		);
		const folded = foldQuality(runs);
		expect(folded?.["tribunal.run.accepted"]).toBe(MAX_QUALITY_COUNT);
		expect(folded?.["tribunal.score.b5"]).toBe(MAX_QUALITY_COUNT);
		expect(folded?.["tribunal.iterations.sum"]).toBe(MAX_QUALITY_COUNT);
		assertValid(folded);
	});

	it("satisfies the API's rules for a full session", () => {
		const folded = foldQuality([
			start(0.75),
			complete({ final_score: 0.71, iterations_used: 2 }),
			complete({ final_score: 1.4 }),
			blocked("low_score"),
			blocked("not a reason"),
			audit(),
			audit({ corroborated: 9 }),
		]);
		assertValid(folded);
	});
});
