import { describe, expect, it } from "vitest";
import {
	foldOverhead,
	MAX_OVERHEAD_CALLS,
	MAX_OVERHEAD_ROWS,
	OTHER,
	type OverheadRecord,
	overheadOf,
} from "../overhead";

const HAIKU = "claude-haiku-4-5-20251001";

/** A payload as the wrapper writes one: the cartographer call measured in §1. */
function payload(overrides: Record<string, unknown> = {}) {
	return {
		purpose: "scope_collision_scan",
		outcome: "ok",
		model: HAIKU,
		input: 3,
		cache_write_5m: 0,
		cache_write_1h: 9596,
		cache_read: 15799,
		output: 727,
		turns: 1,
		duration_ms: 8934,
		...overrides,
	};
}

const read = (
	type: string,
	overrides: Record<string, unknown> = {},
	plugin: string | undefined = "cartographer",
) => overheadOf(type, plugin, payload(overrides)) as OverheadRecord;

const completed = (overrides: Record<string, unknown> = {}, plugin?: string) =>
	read("onlooker.llm.completed", overrides, plugin);

describe("overheadOf", () => {
	it("reads nothing from an event that isn't a model call", () => {
		expect(overheadOf("cartographer.audit.complete", "x", payload())).toBe(
			null,
		);
	});

	it("keeps the counts and fixed names, and never the duration", () => {
		const call = completed({ prompt: "Summarize plan.md" });
		expect(call).toEqual({
			plugin: "cartographer",
			purpose: "scope_collision_scan",
			outcome: "ok",
			model: HAIKU,
			tokens: {
				input: 3,
				cache_write_5m: 0,
				cache_write_1h: 9596,
				cache_read: 15799,
				output: 727,
			},
			turns: 1,
		});
		expect(JSON.stringify(call)).not.toContain("8934");
		expect(JSON.stringify(call)).not.toContain("plan.md");
	});

	it("takes the outcome from the type, and only a timeout from the payload", () => {
		expect(completed({ outcome: "failed" }).outcome).toBe("ok");
		expect(read("onlooker.llm.failed", { outcome: "failed" }).outcome).toBe(
			"failed",
		);
		expect(read("onlooker.llm.failed", { outcome: "timed_out" }).outcome).toBe(
			"timed_out",
		);
		expect(read("onlooker.llm.failed", { outcome: "ok" }).outcome).toBe(
			"failed",
		);
		expect(read("onlooker.llm.skipped").outcome).toBe("skipped");
	});

	it("buckets a plugin or purpose outside the lists as (other)", () => {
		expect(completed({}, "echo").plugin).toBe(OTHER);
		expect(completed({}, "__proto__").plugin).toBe(OTHER);
		const unnamed = overheadOf("onlooker.llm.completed", undefined, payload());
		expect(unnamed?.plugin).toBe(OTHER);
		expect(completed({ purpose: "summarize this" }).purpose).toBe(OTHER);
	});

	it("keeps mixed and unknown, and makes anything else unknown", () => {
		expect(completed({ model: "mixed" }).model).toBe("mixed");
		expect(completed({ model: "Claude Haiku" }).model).toBe("unknown");
		expect(completed({ model: 4 }).model).toBe("unknown");
	});

	it("leaves a call unmeasured when any count isn't a whole number", () => {
		expect(completed({ output: null }).tokens).toBeNull();
		expect(completed({ input: -1 }).tokens).toBeNull();
		expect(completed({ cache_read: 1.5 }).tokens).toBeNull();
		expect(read("onlooker.llm.skipped").tokens).toBeNull();
	});

	it("reads a payload that isn't an object as one with nothing in it", () => {
		const call = overheadOf("onlooker.llm.completed", "compass", "oops");
		expect(call).toMatchObject({
			plugin: "compass",
			purpose: OTHER,
			model: "unknown",
			tokens: null,
		});
	});
});

describe("foldOverhead", () => {
	it("is null for a session with no call", () => {
		expect(foldOverhead([])).toBeNull();
	});

	it("counts a failed call's tokens, since it spent them", () => {
		const fold = foldOverhead([
			read("onlooker.llm.failed", { purpose: "contradiction_scan" }),
		]);
		expect(fold?.cartographer?.contradiction_scan?.[HAIKU]).toMatchObject({
			ok: 0,
			failed: 1,
			unmeasured: 0,
			cache_write_1h: 9596,
		});
	});

	it("counts a timed-out call as unmeasured, and a skipped one as neither", () => {
		const fold = foldOverhead([
			completed(),
			read("onlooker.llm.failed", { outcome: "timed_out", output: null }),
			read("onlooker.llm.skipped"),
		]);
		expect(fold?.cartographer?.scope_collision_scan?.[HAIKU]).toEqual({
			ok: 1,
			failed: 0,
			timed_out: 1,
			skipped: 1,
			unmeasured: 1,
			input: 3,
			cache_write_5m: 0,
			cache_write_1h: 9596,
			cache_read: 15799,
			output: 727,
		});
	});

	it("marks a prompt over 100,000 tokens a turn as long", () => {
		const big = { cache_read: 120_000 };
		const one = foldOverhead([
			completed({ ...big, model: "claude-haiku-5-5" }),
		]);
		expect(Object.keys(one?.cartographer?.scope_collision_scan ?? {})).toEqual([
			"claude-haiku-5-5@long",
		]);
		// Over four turns that is about 34,000 a turn, so not long.
		const four = foldOverhead([
			completed({ ...big, model: "claude-haiku-5-5", turns: 4 }),
		]);
		expect(Object.keys(four?.cartographer?.scope_collision_scan ?? {})).toEqual(
			["claude-haiku-5-5"],
		);
	});

	it("caps calls of one outcome at MAX_OVERHEAD_CALLS", () => {
		const record = completed({ output: null });
		const fold = foldOverhead(
			Array.from({ length: MAX_OVERHEAD_CALLS + 2 }, () => record),
		);
		const row = fold?.cartographer?.scope_collision_scan?.[HAIKU];
		expect(row?.ok).toBe(MAX_OVERHEAD_CALLS);
		expect(row?.unmeasured).toBe(MAX_OVERHEAD_CALLS);
	});

	it("merges the smallest rows past the cap and keeps every call and token", () => {
		const records = Array.from({ length: MAX_OVERHEAD_ROWS + 3 }, (_, i) =>
			completed({ model: `claude-model-${i}`, output: 1000 + i }),
		);
		const fold = foldOverhead(records);
		const rows = Object.values(fold ?? {}).flatMap((purposes) =>
			Object.values(purposes).flatMap((keys) => Object.values(keys)),
		);
		expect(rows).toHaveLength(MAX_OVERHEAD_ROWS);
		expect(rows.reduce((sum, row) => sum + row.ok, 0)).toBe(
			MAX_OVERHEAD_ROWS + 3,
		);
		expect(rows.reduce((sum, row) => sum + row.output, 0)).toBe(
			records.reduce((sum, r) => sum + (r.tokens?.output ?? 0), 0),
		);
		// The four smallest outputs, 1000 to 1003, are the ones merged.
		expect(fold?.[OTHER]?.[OTHER]?.["unknown@other"]).toMatchObject({
			ok: 4,
			output: 1000 + 1001 + 1002 + 1003,
		});
	});
});
