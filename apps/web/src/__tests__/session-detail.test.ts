import { describe, expect, it } from "vitest";
import {
	elapsedMs,
	failuresOf,
	kindBars,
	pluginRows,
	repoShares,
	times,
} from "../lib/sessionDetail";

const TYPES = {
	"historian.retrieval.surfaced": 1,
	"historian.embedder.failed": 2,
	"lineage.change.recorded": 6,
	"curator.scan.started": 1,
	"curator.scan.complete": 1,
	"tribunal.gate.skipped": 3,
	"governor.ledger.write_failed": 1,
	"tool.file.read": 18,
};

describe("pluginRows", () => {
	it("is null for a session synced before per-type counts", () => {
		expect(pluginRows({})).toBeNull();
	});

	it("says what each plugin did, most output first, harness left out", () => {
		const rows = pluginRows(TYPES);
		expect(rows).toEqual([
			{ plugin: "lineage", state: "produced", output: 6, failed: 0 },
			{ plugin: "historian", state: "produced", output: 1, failed: 2 },
			{ plugin: "governor", state: "failed-only", output: 0, failed: 1 },
			{ plugin: "curator", state: "idle", output: 0, failed: 0 },
			{ plugin: "tribunal", state: "skipped", output: 0, failed: 0 },
		]);
	});

	it("names a plugin the schema doesn't know", () => {
		expect(pluginRows({ "futureplugin.signal.raised": 2 })).toEqual([
			{ plugin: "futureplugin", state: "unclassified", output: 0, failed: 0 },
		]);
	});

	it("says only that a plugin failed when the rest of it is unknown, as the row does", () => {
		expect(
			pluginRows({
				"historian.embedder.failed": 1,
				"historian.someday.happened": 2,
			}),
		).toEqual([
			{ plugin: "historian", state: "failed-only", output: 0, failed: 1 },
		]);
	});
});

describe("failuresOf", () => {
	it("lists failing plugins, most failures first, with their output", () => {
		const rows = pluginRows(TYPES) ?? [];
		expect(failuresOf(rows)).toEqual([
			{ plugin: "historian", count: 2, output: 1 },
			{ plugin: "governor", count: 1, output: 0 },
		]);
	});
});

describe("kindBars", () => {
	it("is largest first, each bar relative to the largest", () => {
		expect(kindBars({ prompt: 6, tool: 112, plugin: 31 })).toEqual([
			{ kind: "tool", count: 112, widthPct: 100 },
			{ kind: "plugin", count: 31, widthPct: 28 },
			{ kind: "prompt", count: 6, widthPct: 5 },
		]);
	});

	// A bar too short to see would read as a missing bar.
	it("never draws a bar under 1%", () => {
		expect(kindBars({ tool: 1000, session: 1 })[1].widthPct).toBe(1);
	});

	it("is empty for no events", () => {
		expect(kindBars({})).toEqual([]);
	});
});

describe("repoShares", () => {
	it("gives each repository its share of the session's attributed events", () => {
		expect(
			repoShares(
				{
					aaaaaaaaaaaa: { basis: "remote", event_count: 41 },
					bbbbbbbbbbbb: { basis: "root", event_count: 6 },
				},
				"m1",
			),
		).toEqual([
			{ key: "aaaaaaaaaaaa", machineId: null, events: 41, sharePct: 87 },
			{ key: "bbbbbbbbbbbb", machineId: "m1", events: 6, sharePct: 13 },
		]);
	});

	it("is empty when the session carried no key", () => {
		expect(repoShares({}, "m1")).toEqual([]);
	});
});

describe("times", () => {
	it("says once, twice, then a number", () => {
		expect(times(1)).toBe("once");
		expect(times(2)).toBe("twice");
		expect(times(11)).toBe("11 times");
	});
});

describe("elapsedMs", () => {
	const now = new Date("2026-09-17T12:30:00.000Z");

	it("is the session's length once it has ended", () => {
		expect(
			elapsedMs(
				{
					started_at: "2026-09-17T12:00:00.000Z",
					ended_at: "2026-09-17T12:38:00.000Z",
				},
				now,
			),
		).toBe(38 * 60_000);
	});

	it("counts to now while it is running", () => {
		expect(
			elapsedMs(
				{ started_at: "2026-09-17T12:00:00.000Z", ended_at: null },
				now,
			),
		).toBe(30 * 60_000);
	});

	// Clocks disagree. A start in the future has no honest length.
	it("is null for a start after now", () => {
		expect(
			elapsedMs(
				{ started_at: "2026-09-17T13:00:00.000Z", ended_at: null },
				now,
			),
		).toBeNull();
	});
});
