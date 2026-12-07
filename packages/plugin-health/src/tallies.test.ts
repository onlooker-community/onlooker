import { describe, expect, it } from "vitest";
import { pluginOf, pluginTallies } from "./tallies";

describe("pluginOf", () => {
	it("is the type's first segment", () => {
		expect(pluginOf("curator.scan.complete")).toBe("curator");
	});

	it("is the whole type when there is no dot", () => {
		expect(pluginOf("orphan")).toBe("orphan");
	});
});

describe("pluginTallies", () => {
	// The week's rollup sums these across sessions, so they must be the raw
	// counts per role, not the per-session strings pluginActivity formats.
	it("counts each plugin's events by role, leaving observed out", () => {
		const tallies = pluginTallies({
			"historian.retrieval.surfaced": 3,
			"historian.retrieval.started": 5,
			"historian.embedder.failed": 2,
			"tribunal.gate.skipped": 4,
			"tool.file.read": 40,
			"someplugin.new.thing": 1,
		});

		expect(Object.fromEntries(tallies)).toEqual({
			historian: { output: 3, skipped: 0, failed: 2, lifecycle: 5, unknown: 0 },
			tribunal: { output: 0, skipped: 4, failed: 0, lifecycle: 0, unknown: 0 },
			someplugin: {
				output: 0,
				skipped: 0,
				failed: 0,
				lifecycle: 0,
				unknown: 1,
			},
		});
	});

	it("is empty for a session with no per-type counts", () => {
		expect(pluginTallies({}).size).toBe(0);
	});

	// The plugin segment is whatever the event log carried. A plain object
	// would read "__proto__" through Object.prototype and corrupt the tally.
	it("keeps a plugin named like an inherited key as its own entry", () => {
		const tallies = pluginTallies({ "__proto__.thing": 2 });

		expect(tallies.get("__proto__")).toEqual({
			output: 0,
			skipped: 0,
			failed: 0,
			lifecycle: 0,
			unknown: 2,
		});
	});
});
