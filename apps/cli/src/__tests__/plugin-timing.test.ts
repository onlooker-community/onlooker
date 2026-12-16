import { describe, expect, it } from "vitest";
import {
	BUCKET_UPPER_MS,
	foldTiming,
	MAX_DURATION_MS,
	RUN_EVENTS,
	runOf,
	type TimingRecord,
} from "../plugin-timing";

const KIND = "historian.retrieval.complete";

const run = (duration: unknown, kind = KIND): TimingRecord => ({
	kind,
	duration,
	skipped: false,
});

/** Fourteen zeros with `n` at `index`. */
function only(index: number, n = 1): number[] {
	return Array.from({ length: BUCKET_UPPER_MS.length + 1 }, (_, i) =>
		i === index ? n : 0,
	);
}

describe("runOf", () => {
	it("reads the duration and whether the run was a skip, nothing else", () => {
		const read = runOf({
			duration_ms: 640,
			outcome: "surfaced",
			candidates_above_floor: 3,
			file_path: "/Users/someone/secret/plan.md",
			error_summary: "boom",
		});
		expect(read).toEqual({ duration: 640, skipped: false });
		expect(Object.keys(read ?? {})).toEqual(["duration", "skipped"]);
	});

	it("calls a completion with outcome skipped a skip", () => {
		expect(runOf({ duration_ms: 129, outcome: "skipped" })).toEqual({
			duration: 129,
			skipped: true,
		});
	});

	it("calls a completion with a skip_reason a skip", () => {
		expect(runOf({ duration_ms: 1044, skip_reason: "no_changes" })).toEqual({
			duration: 1044,
			skipped: true,
		});
	});

	it("is null for a payload that is not an object", () => {
		expect(runOf(undefined)).toBeNull();
		expect(runOf("x")).toBeNull();
		expect(runOf([1])).toBeNull();
	});
});

describe("RUN_EVENTS", () => {
	it("names the completions that report a duration, and no sub-step", () => {
		expect([...RUN_EVENTS].sort()).toEqual([
			"assayer.audit.complete",
			"cartographer.audit.complete",
			"curator.scan.complete",
			"echo.suite.complete",
			"governor.session.complete",
			"historian.indexing.complete",
			"historian.retrieval.complete",
			"inspector.run.completed",
			"librarian.scan.complete",
		]);
		expect(RUN_EVENTS.has("inspector.check.passed")).toBe(false);
	});
});

describe("foldTiming", () => {
	it("is null with no run events, so no timing never reads as zero", () => {
		expect(foldTiming([])).toBeNull();
	});

	it("folds a run into counts, never the duration list", () => {
		expect(foldTiming([run(640), run(700)])).toEqual({
			[KIND]: {
				ok: {
					runs: 2,
					sum_ms: 1340,
					min_ms: 640,
					max_ms: 700,
					buckets: only(4, 2),
				},
			},
		});
	});

	it("counts a skip without giving it a duration", () => {
		const folded = foldTiming([
			{ kind: KIND, duration: 129, skipped: true },
			run(2000),
		]);
		expect(folded?.[KIND]?.skipped).toBe(1);
		expect(folded?.[KIND]?.ok?.runs).toBe(1);
		expect(folded?.[KIND]?.ok?.min_ms).toBe(2000);
	});

	it("drops and counts 0, which a plugin sends when it didn't measure", () => {
		expect(foldTiming([run(0), run(0)])).toEqual({ [KIND]: { dropped: 2 } });
	});

	it("drops and counts a negative duration", () => {
		expect(foldTiming([run(-5), run(300)])?.[KIND]).toEqual({
			ok: {
				runs: 1,
				sum_ms: 300,
				min_ms: 300,
				max_ms: 300,
				buckets: only(3),
			},
			dropped: 1,
		});
	});

	it("drops and counts a duration over the cap, keeping one at it", () => {
		const folded = foldTiming([
			run(MAX_DURATION_MS + 1),
			run(38_848_000),
			run(MAX_DURATION_MS),
		]);
		expect(folded?.[KIND]?.dropped).toBe(2);
		expect(folded?.[KIND]?.ok?.max_ms).toBe(MAX_DURATION_MS);
	});

	it("drops and counts a duration that isn't a finite number", () => {
		const folded = foldTiming([
			run("640"),
			run(Number.NaN),
			run(Number.POSITIVE_INFINITY),
			run(null),
			run(undefined),
		]);
		expect(folded).toEqual({ [KIND]: { dropped: 5 } });
	});

	it("rounds a fractional duration to the millisecond", () => {
		expect(foldTiming([run(49.6)])?.[KIND]?.ok).toEqual({
			runs: 1,
			sum_ms: 50,
			min_ms: 50,
			max_ms: 50,
			buckets: only(1),
		});
	});

	it("keeps each kind apart, and leaves out a plugin that never reports", () => {
		const folded = foldTiming([
			run(80, "assayer.audit.complete"),
			run(75_000, "cartographer.audit.complete"),
		]);
		expect(Object.keys(folded ?? {}).sort()).toEqual([
			"assayer.audit.complete",
			"cartographer.audit.complete",
		]);
		expect(folded?.["cartographer.audit.complete"]?.ok?.buckets).toEqual(
			only(10),
		);
	});

	it("ignores a record of a kind that isn't a run event", () => {
		expect(foldTiming([run(500, "inspector.check.passed")])).toBeNull();
	});

	// A start with no end is a run event that never arrived: the fold only
	// ever sees completions, so it has nothing to time and nothing to guess.
	it("gives a session whose runs never completed no timing", () => {
		expect(foldTiming([run(500, "historian.retrieval.started")])).toBeNull();
	});

	it("never produces a failed slot: no failed run reports a duration", () => {
		const folded = foldTiming([run(640)]);
		expect(folded?.[KIND]).not.toHaveProperty("failed");
	});
});
