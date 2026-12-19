import { describe, expect, it } from "vitest";
import type { UsageCounts } from "../api/spendApi";
import {
	cacheSaving,
	judge,
	leftOutNote,
	MIN_SESSIONS,
	ratioStat,
	readsPerWrite,
} from "./efficiency";

function tokens(partial: Partial<UsageCounts>): UsageCounts {
	return {
		input: 0,
		cache_write_5m: 0,
		cache_write_1h: 0,
		cache_read: 0,
		output: 0,
		...partial,
	};
}

describe("judge", () => {
	it("is unknown with no basis, thin below MIN_SESSIONS, none with no denominator", () => {
		expect(MIN_SESSIONS).toBe(5);
		expect(judge(0, 0)).toBe("unknown");
		expect(judge(4, 10)).toBe("thin");
		expect(judge(5, 0)).toBe("none");
		expect(judge(5, 10)).toBe("figure");
	});
});

describe("ratioStat", () => {
	it("gives dollars per item over the sessions it covers", () => {
		expect(ratioStat({ sessions: 12, usd: 30, count: 8 }, "commit")).toEqual({
			value: "$3.75",
			label: "per commit, over 12 sessions",
		});
	});

	it("says too few sessions rather than a figure below the minimum", () => {
		expect(ratioStat({ sessions: 4, usd: 30, count: 8 }, "prompt")).toEqual({
			value: "–",
			label: "per prompt: 4 sessions, too few to say",
		});
	});

	it("says no commits came of the spend, and what it cost, never $∞", () => {
		expect(ratioStat({ sessions: 6, usd: 12.5, count: 0 }, "commit")).toEqual({
			value: "–",
			label: "per commit: no commits from 6 sessions that cost $12.50",
		});
	});

	it("says nothing is on record with no basis", () => {
		expect(ratioStat({ sessions: 0, usd: 0, count: 0 }, "commit")).toEqual({
			value: "–",
			label: "per commit: nothing on record",
		});
	});
});

describe("leftOutNote", () => {
	it("is null when nothing was left out", () => {
		expect(leftOutNote({ no_usage: 0, spawned: 0 })).toBeNull();
	});

	it("names the reasons, largest first", () => {
		expect(leftOutNote({ no_git: 5, no_usage: 9, spawned: 0 })).toBe(
			"Leaves out 14 sessions: 9 without token counts and 5 without git context.",
		);
	});

	it("names two and groups the rest", () => {
		expect(
			leftOutNote({ no_usage: 9, no_git: 5, spawned: 2, partly_priced: 1 }),
		).toBe(
			"Leaves out 17 sessions: 9 without token counts, 5 without git context and 3 for other reasons.",
		);
	});

	it("says one session in the singular", () => {
		expect(leftOutNote({ spawned: 1 })).toBe(
			"Leaves out 1 session: 1 started by another session or a script.",
		);
	});
});

describe("cacheSaving", () => {
	it("is null when the cache did nothing", () => {
		expect(cacheSaving({ saved_usd: 0, premium_usd: 0 })).toBeNull();
	});

	it("says what reads saved, what writes cost, and the net", () => {
		expect(cacheSaving({ saved_usd: 40, premium_usd: 12.5 })).toBe(
			"Reading from the cache saved about $40.00 at list prices. Writing to it cost $12.50 more than plain input, so the cache came out $27.50 ahead.",
		);
	});

	it("says behind when writes cost more than reads saved", () => {
		expect(cacheSaving({ saved_usd: 1, premium_usd: 3 })).toBe(
			"Reading from the cache saved about $1.00 at list prices. Writing to it cost $3.00 more than plain input, so the cache came out $2.00 behind.",
		);
	});

	it("leaves out the write clause when nothing was written", () => {
		expect(cacheSaving({ saved_usd: 2, premium_usd: 0 })).toBe(
			"Reading from the cache saved about $2.00 at list prices.",
		);
	});
});

describe("readsPerWrite", () => {
	it("is cache reads over tokens written to the cache, both lifetimes", () => {
		expect(
			readsPerWrite(
				tokens({ cache_read: 90, cache_write_5m: 5, cache_write_1h: 5 }),
			),
		).toBe(9);
	});

	it("is null when nothing was written", () => {
		expect(readsPerWrite(tokens({ cache_read: 90 }))).toBeNull();
	});
});
