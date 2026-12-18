import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
	isValidOverhead,
	MAX_OVERHEAD_CALLS,
	MAX_OVERHEAD_ROWS,
	MAX_OVERHEAD_TOKENS,
	OTHER,
	OVERHEAD_PLUGINS,
	OVERHEAD_PURPOSES,
	type OverheadCounts,
} from "./overhead";

function row(overrides: Partial<OverheadCounts> = {}): OverheadCounts {
	return {
		ok: 1,
		failed: 0,
		timed_out: 0,
		skipped: 0,
		unmeasured: 0,
		input: 3,
		cache_write_5m: 0,
		cache_write_1h: 9596,
		cache_read: 15799,
		output: 727,
		...overrides,
	};
}

/** A row with no tokens, for calls that never ran or timed out. */
function empty(overrides: Partial<OverheadCounts>): OverheadCounts {
	return row({
		ok: 0,
		input: 0,
		cache_write_1h: 0,
		cache_read: 0,
		output: 0,
		...overrides,
	});
}

const HAIKU = "claude-haiku-4-5-20251001";

function one(
	counts: unknown,
	key = HAIKU,
	plugin = "compass",
	purpose = "intent_eval",
) {
	return { [plugin]: { [purpose]: { [key]: counts } } };
}

function valid(counts: unknown, key?: string) {
	return isValidOverhead(one(counts, key));
}

describe("the vocabularies", () => {
	// The schema is the source of the purposes; a purpose added there and not
	// here would be counted as (other) until this list caught up.
	it("OVERHEAD_PURPOSES is every onlooker.llm.* type's purpose enum", () => {
		const path = new URL(
			"../../schema/schemas/payload/plugins-ops.json",
			import.meta.url,
		);
		const ops = JSON.parse(readFileSync(path, "utf8")) as {
			$defs: Record<string, { properties: { purpose: { enum: string[] } } }>;
		};
		for (const type of [
			"onlooker.llm.completed",
			"onlooker.llm.failed",
			"onlooker.llm.skipped",
		]) {
			expect([...ops.$defs[type].properties.purpose.enum].sort()).toEqual(
				[...OVERHEAD_PURPOSES].sort(),
			);
		}
	});

	it("leaves echo out: it calls the wrapper with no emitter", () => {
		expect(OVERHEAD_PLUGINS).not.toContain("echo");
		expect(OVERHEAD_PLUGINS).toHaveLength(9);
	});
});

describe("isValidOverhead", () => {
	it("accepts a measured row, a failed call with tokens, and other keys", () => {
		expect(valid(row())).toBe(true);
		expect(valid(row({ ok: 0, failed: 1 }))).toBe(true);
		expect(valid(row(), "mixed")).toBe(true);
		expect(valid(row(), "claude-haiku-5-5@long")).toBe(true);
		const other = one(row(), "unknown@other", OTHER, OTHER);
		expect(isValidOverhead(other)).toBe(true);
	});

	it("accepts a skipped call, which has no tokens and is not unmeasured", () => {
		expect(valid(empty({ skipped: 2 }), "unknown")).toBe(true);
	});

	it("refuses an unknown plugin or purpose: exact lists, not patterns", () => {
		expect(isValidOverhead(one(row(), HAIKU, "echo"))).toBe(false);
		const purpose = one(row(), HAIKU, "compass", "summarize");
		expect(isValidOverhead(purpose)).toBe(false);
	});

	it("refuses a key with a flag no call carries", () => {
		expect(valid(row(), `${HAIKU}@fast`)).toBe(false);
		expect(valid(row(), `${HAIKU}@us`)).toBe(false);
		expect(valid(row(), "Claude Haiku")).toBe(false);
	});

	it("refuses a row with a missing, extra or out-of-range field", () => {
		const { output: _, ...missing } = row();
		expect(valid(missing)).toBe(false);
		expect(valid({ ...row(), prompt: 1 })).toBe(false);
		expect(valid(row({ ok: -1 }))).toBe(false);
		expect(valid(row({ ok: 1.5 }))).toBe(false);
		expect(valid(row({ ok: MAX_OVERHEAD_CALLS + 1 }))).toBe(false);
		expect(valid(row({ input: MAX_OVERHEAD_TOKENS + 1 }))).toBe(false);
		expect(valid(row({ ok: MAX_OVERHEAD_CALLS }))).toBe(true);
	});

	it("refuses a row with no call", () => {
		expect(valid(row({ ok: 0 }))).toBe(false);
	});

	it("refuses more unmeasured calls than calls that ran", () => {
		expect(valid(row({ unmeasured: 2 }))).toBe(false);
		expect(valid(empty({ skipped: 1, unmeasured: 1 }), "unknown")).toBe(false);
	});

	it("refuses tokens when every call that ran was unmeasured", () => {
		expect(valid(row({ ok: 0, timed_out: 1, unmeasured: 1 }))).toBe(false);
		expect(valid(empty({ timed_out: 1, unmeasured: 1 }))).toBe(true);
	});

	it("refuses an empty object at any level, and non-objects", () => {
		expect(isValidOverhead({})).toBe(false);
		expect(isValidOverhead({ compass: {} })).toBe(false);
		expect(isValidOverhead({ compass: { intent_eval: {} } })).toBe(false);
		expect(isValidOverhead(null)).toBe(false);
		expect(isValidOverhead([])).toBe(false);
	});

	it("allows MAX_OVERHEAD_ROWS rows and refuses one more", () => {
		const rows = (n: number) => ({
			compass: {
				intent_eval: Object.fromEntries(
					Array.from({ length: n }, (_, i) => [`claude-model-${i}`, row()]),
				),
			},
		});
		expect(isValidOverhead(rows(MAX_OVERHEAD_ROWS))).toBe(true);
		expect(isValidOverhead(rows(MAX_OVERHEAD_ROWS + 1))).toBe(false);
	});
});
