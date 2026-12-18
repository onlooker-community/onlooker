import { OVERHEAD_PURPOSES } from "@onlooker/plugin-health";
import { describe, expect, it } from "vitest";
import type { SpendOverhead } from "../api/spendApi";
import {
	overheadNotes,
	overheadShare,
	PURPOSE_LABELS,
	pluginName,
	purposeName,
} from "./overhead";

function overhead(over: Partial<SpendOverhead> = {}): SpendOverhead {
	return {
		sessions_with_overhead: 3,
		usd: 5,
		tokens: {
			input: 0,
			cache_write_5m: 0,
			cache_write_1h: 0,
			cache_read: 0,
			output: 0,
		},
		calls: { ok: 10, failed: 0, timed_out: 0, skipped: 0, unmeasured: 0 },
		paired: { sessions: 2, session_usd: 15, overhead_usd: 5 },
		by_plugin: [],
		by_purpose: [],
		unpriced_models: [],
		...over,
	};
}

describe("purpose names", () => {
	it("label every purpose the schema has, plus the other bucket", () => {
		for (const purpose of OVERHEAD_PURPOSES) {
			expect(PURPOSE_LABELS[purpose]).toMatch(/^[A-Z]/);
		}
		expect(Object.keys(PURPOSE_LABELS)).toHaveLength(
			OVERHEAD_PURPOSES.length + 1,
		);
		expect(purposeName("(other)")).toBe("Other calls");
	});

	it("show an unknown purpose as itself", () => {
		expect(purposeName("summarize")).toBe("summarize");
	});

	it("name the other bucket of plugins in words", () => {
		expect(pluginName("(other)")).toBe("Other plugins");
		expect(pluginName("compass")).toBe("compass");
	});
});

describe("overheadShare", () => {
	it("is overhead over the paired sessions' whole cost", () => {
		expect(overheadShare(overhead())).toBe(0.25);
	});

	it("is null with no session carrying both, never all or none", () => {
		expect(
			overheadShare(
				overhead({ paired: { sessions: 0, session_usd: 0, overhead_usd: 0 } }),
			),
		).toBeNull();
		expect(
			overheadShare(
				overhead({ paired: { sessions: 1, session_usd: 0, overhead_usd: 0 } }),
			),
		).toBeNull();
	});
});

describe("overheadNotes", () => {
	it("says nothing when every call ran, was counted and was priced", () => {
		expect(overheadNotes(overhead())).toEqual([]);
	});

	it("says failed calls still cost, and unmeasured ones make it run low", () => {
		const notes = overheadNotes(
			overhead({
				calls: { ok: 4, failed: 1, timed_out: 2, skipped: 0, unmeasured: 2 },
			}),
		);
		expect(notes).toEqual([
			"3 calls failed or timed out. A failed call still used tokens, and they are counted.",
			"2 calls reported no token counts, most of them timed out, so this total runs low.",
		]);
	});

	it("names the models with no list price", () => {
		const [note] = overheadNotes(overhead({ unpriced_models: ["mixed"] }));
		expect(note).toMatch(/no list price here \(mixed\)/);
	});
});
