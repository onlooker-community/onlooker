import { BUCKETS, bucketOf } from "@onlooker/plugin-health";
import { describe, expect, it } from "vitest";
import type {
	MachineTiming,
	PluginHealth,
	PluginWeek,
	TimingWeek,
} from "../api/pluginsApi";
import {
	byVerdict,
	compared,
	detailLead,
	formatDuration,
	machinesNote,
	overviewLead,
	speedCaption,
	speedSummary,
	speedVerdict,
	weeksAlt,
} from "../lib/pluginSpeed";
import { rankPlugins, trendOf } from "../lib/pluginTrend";

/** `runs` runs of `ms` each in one week. */
function week(i: number, ms: number | null, runs = 12): TimingWeek {
	const buckets = Array.from({ length: BUCKETS }, () => 0);
	if (ms === null) {
		return {
			week_start: `2026-09-${String(14 + i).padStart(2, "0")}`,
			runs: 0,
			sum_ms: 0,
			min_ms: 0,
			max_ms: 0,
			buckets,
		};
	}
	buckets[bucketOf(ms)] = runs;
	return {
		week_start: `2026-09-${String(14 + i).padStart(2, "0")}`,
		runs,
		sum_ms: ms * runs,
		min_ms: ms,
		max_ms: ms,
		buckets,
	};
}

/** Twelve weeks: nothing, then `before` for four, then `now` for four. */
function timing(
	before: number | null,
	now: number | null,
	runs = 12,
): TimingWeek[] {
	return Array.from({ length: 12 }, (_, i) =>
		week(i, i < 4 ? null : i < 8 ? before : now, runs),
	);
}

/** Failure weeks: ten sessions a week, `before` then `now` failing. */
function failures(before: number, now: number, sessions = 10): PluginWeek[] {
	return Array.from({ length: 12 }, (_, i) => ({
		week_start: `2026-09-${String(14 + i).padStart(2, "0")}`,
		sessions: i < 4 ? 0 : sessions,
		failed_sessions: i < 4 ? 0 : i < 8 ? before : now,
	}));
}

function plugin(
	name: string,
	weeks: PluginWeek[],
	t: TimingWeek[] | null,
): PluginHealth {
	return { name, weeks, installed_machines: 1, timing: t };
}

describe("formatDuration", () => {
	it("words a run the way the pages show it", () => {
		expect(formatDuration(400)).toBe("0.4s");
		expect(formatDuration(80)).toBe("0.08s");
		expect(formatDuration(6400)).toBe("6.4s");
		expect(formatDuration(9960)).toBe("10s");
		expect(formatDuration(31_000)).toBe("31s");
		expect(formatDuration(59_600)).toBe("1m");
		expect(formatDuration(84_000)).toBe("1m 24s");
		expect(formatDuration(120_000)).toBe("2m");
	});
});

describe("speedSummary", () => {
	it("is null with no timing, so no timing never reads as 0s", () => {
		expect(speedSummary(null)).toBeNull();
	});

	it("is thin below MIN_RUNS in either period", () => {
		expect(speedSummary(timing(3000, 6400, 2))?.speed).toBe("thin");
	});

	it("compares the last four weeks with the four before", () => {
		const summary = speedSummary(timing(3100, 6400));
		expect(summary?.speed).toBe("slower");
		expect(summary?.current.period.median_ms).toBe(6400);
		expect(summary?.previous.period.median_ms).toBe(3100);
	});
});

describe("speedVerdict", () => {
	const at = (weeks: PluginWeek[], t: TimingWeek[] | null) =>
		speedVerdict(rankPlugins([plugin("p", weeks, t)])[0]);

	it("keeps slow and failing apart", () => {
		expect(at(failures(0, 0), timing(3100, 6400))).toBe("slower");
		expect(at(failures(0, 3), timing(2000, 2100))).toBe("failing");
		expect(at(failures(0, 3), timing(3100, 6400))).toBe("both");
		expect(at(failures(0, 0), timing(2000, 2100))).toBe("fine");
	});

	it("says too few when there's too little to go on", () => {
		expect(at(failures(0, 0), timing(3100, 6400, 2))).toBe("thin");
		expect(at(failures(0, 0, 1), null)).toBe("thin");
	});

	it("still gives a plugin with no timing its failure verdict", () => {
		expect(at(failures(0, 3), null)).toBe("failing");
		expect(at(failures(0, 0), null)).toBe("fine");
	});
});

describe("byVerdict", () => {
	it("puts the rows that need a look first", () => {
		const ranked = rankPlugins([
			plugin("fine", failures(0, 0), timing(2000, 2100)),
			plugin("few", failures(0, 0), timing(2000, 2100, 2)),
			plugin("failing", failures(0, 3), timing(2000, 2100)),
			plugin("slower", failures(0, 0), timing(3100, 6400)),
			plugin("both", failures(0, 3), timing(3100, 6400)),
		]);
		expect(byVerdict(ranked).map((r) => r.name)).toEqual([
			"both",
			"slower",
			"failing",
			"fine",
			"few",
		]);
	});
});

describe("overviewLead", () => {
	it("names the plugin that is slower but not failing, then the failing one", () => {
		const ranked = rankPlugins([
			plugin("curator", failures(0, 3), timing(2000, 2100)),
			plugin("historian", failures(0, 0), timing(3100, 6400)),
		]);
		expect(overviewLead(ranked)).toBe(
			"historian is getting slower without failing: its typical run went from 3.1s to 6.4s. curator's failure rate rose from 0% to 30% over the last 4 weeks. Nothing else got worse.",
		);
	});

	it("keeps the failure sentence as it was when nothing got slower", () => {
		const ranked = rankPlugins([
			plugin("curator", failures(0, 3), timing(2000, 2100)),
		]);
		expect(overviewLead(ranked)).toBe(
			"curator's failure rate rose from 0% to 30% over the last 4 weeks. Nothing else got worse.",
		);
	});

	it("says a plugin that is failing more is slower too", () => {
		const ranked = rankPlugins([
			plugin("librarian", failures(0, 3), timing(13_000, 27_000)),
		]);
		expect(overviewLead(ranked)).toBe(
			"librarian is getting slower as well as failing more: its typical run went from 13s to 27s. librarian's failure rate rose from 0% to 30% over the last 4 weeks. Nothing else got worse.",
		);
	});

	it("counts the other plugins that got slower too", () => {
		const ranked = rankPlugins([
			plugin("historian", failures(0, 0), timing(3100, 6400)),
			plugin("librarian", failures(0, 0), timing(20_000, 60_000)),
		]);
		expect(overviewLead(ranked)).toMatch(
			/^historian is getting slower without failing: .* 1 more plugin got slower too\./,
		);
	});
});

describe("speedCaption", () => {
	it("defines slower from the constants", () => {
		expect(speedCaption()).toBe(
			"The last 4 weeks, compared with the 4 before. A typical run is the median, and slowest typical is the time 19 in 20 runs beat. A plugin is slower when its typical run is at least twice what it was and at least 1 second longer. Fewer than 10 runs in a period is too few to say.",
		);
	});
});

describe("compared", () => {
	it("says which way the typical run moved, and only then", () => {
		expect(compared(speedSummary(timing(3100, 6400)))).toBe("Up from 3.1s");
		expect(compared(speedSummary(timing(6400, 3100)))).toBe("Down from 6.4s");
		expect(compared(speedSummary(timing(2000, 2100)))).toBe(
			"Same as before, 2.0s",
		);
		expect(compared(speedSummary(timing(null, 2100)))).toBe(
			"Too few runs before",
		);
		expect(compared(null)).toBe("—");
	});
});

describe("detailLead", () => {
	const lead = (weeks: PluginWeek[], t: TimingWeek[] | null) =>
		detailLead("historian", trendOf(weeks), speedSummary(t));

	it("says slower, not failing, with both numbers", () => {
		expect(lead(failures(0, 0), timing(3100, 6400))).toBe(
			"historian is getting slower, not failing. Its typical run went from 3.1s to 6.4s over the last 4 weeks, and it failed in none of 40 sessions.",
		);
	});

	it("says slower and failing more as two facts", () => {
		expect(lead(failures(0, 3), timing(3100, 6400))).toBe(
			"historian is getting slower and failing more. Its typical run went from 3.1s to 6.4s over the last 4 weeks. Failed in 12 of 40 sessions over the last 4 weeks, up from 0 of 40.",
		);
	});

	it("says failing more without claiming a speed change", () => {
		expect(lead(failures(0, 3), timing(2000, 2100))).toBe(
			"Failed in 12 of 40 sessions over the last 4 weeks, up from 0 of 40. Its typical run, 2.1s, is about what it was.",
		);
	});

	it("says neither when neither holds", () => {
		expect(lead(failures(0, 0), timing(2000, 2100))).toBe(
			"Failed in 0 of 40 sessions over the last 4 weeks, about the same as the 0 of 40 before. Its typical run, 2.1s, is about what it was.",
		);
	});

	it("says faster only when the rule holds", () => {
		expect(lead(failures(0, 0), timing(6400, 3100))).toMatch(
			/^historian is getting faster\. Its typical run went from 6\.4s to 3\.1s/,
		);
	});

	it("says too few runs rather than guessing", () => {
		expect(lead(failures(0, 0), timing(3100, 6400, 2))).toBe(
			"Failed in 0 of 40 sessions over the last 4 weeks, about the same as the 0 of 40 before. Too few runs to say whether it got slower.",
		);
	});

	it("is the failure finding alone with no timing", () => {
		expect(lead(failures(0, 0), null)).toBe(
			"Failed in 0 of 40 sessions over the last 4 weeks, about the same as the 0 of 40 before.",
		);
	});
});

describe("weeksAlt", () => {
	it("names every week, and says which had no runs or too few", () => {
		const alt = weeksAlt(timing(3100, 6400));
		expect(alt).toMatch(/^Typical run by week, from /);
		expect(alt.match(/;/g)).toHaveLength(11);
		expect(alt).toContain("no runs");
		expect(alt).toContain("6.4s, slowest typical 6.4s");
		expect(weeksAlt(timing(3100, 6400, 3))).toContain("too few runs");
	});
});

describe("machinesNote", () => {
	const machine = (name: string, versions: string[]): MachineTiming => ({
		...week(0, 1000),
		machine_id: name,
		machine_name: name,
		versions,
	});

	it("says version and machine can't be told apart when each has one version", () => {
		expect(
			machinesNote([
				machine("laptop", ["2.3.1"]),
				machine("studio", ["2.2.0"]),
			]),
		).toBe(
			"Each machine runs a different version, so version and machine can't be told apart.",
		);
	});

	it("says nothing when the versions overlap or there's one machine", () => {
		expect(
			machinesNote([
				machine("laptop", ["2.3.1"]),
				machine("studio", ["2.3.1"]),
			]),
		).toBeNull();
		expect(machinesNote([machine("laptop", ["2.3.1"])])).toBeNull();
		expect(
			machinesNote([
				machine("laptop", ["2.3.1", "2.2.0"]),
				machine("studio", ["2.2.0"]),
			]),
		).toBeNull();
	});
});
