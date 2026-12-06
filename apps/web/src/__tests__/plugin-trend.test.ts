import { describe, expect, it } from "vitest";
import type { PluginWeek } from "../api/pluginsApi";
import {
	detailFinding,
	overviewFinding,
	rankPlugins,
	trendOf,
	weeklyRates,
} from "../lib/pluginTrend";

/** Twelve weeks: four quiet, four `before`, four `after`, as [sessions, failed]. */
function weeks(
	before: [number, number],
	after: [number, number],
): PluginWeek[] {
	return Array.from({ length: 12 }, (_, i) => {
		const [sessions, failed] = i < 4 ? [0, 0] : i < 8 ? before : after;
		return {
			week_start: `2026-09-${String(14 + i).padStart(2, "0")}`,
			sessions,
			failed_sessions: failed,
		};
	});
}

describe("weeklyRates", () => {
	// "Never ran" is a different claim from "never failed".
	it("is null for a week with no sessions, not zero", () => {
		expect(weeklyRates(weeks([4, 1], [4, 0])).slice(3, 5)).toEqual([
			null,
			0.25,
		]);
	});
});

describe("trendOf", () => {
	it("calls a rise of five points or more worse", () => {
		// 4/40 = 10% before, 12/40 = 30% after.
		const trend = trendOf(weeks([10, 1], [10, 3]));
		expect(trend.direction).toBe("worse");
		expect(trend.thin).toBe(false);
		expect(trend.current).toEqual({ sessions: 40, failed: 12, rate: 0.3 });
	});

	it("calls a fall of five points or more better", () => {
		expect(trendOf(weeks([10, 3], [10, 1])).direction).toBe("better");
	});

	it("calls a change under five points flat", () => {
		// 10% before, 12.5% after.
		expect(trendOf(weeks([10, 1], [8, 1])).direction).toBe("flat");
	});

	// Two sessions failing out of four is 50%; that's noise, not a trend.
	it("won't call a trend on fewer than five sessions either side", () => {
		const trend = trendOf(weeks([1, 0], [1, 1]));
		expect(trend.direction).toBe("flat");
		expect(trend.thin).toBe(true);
	});
});

/** Twelve weeks from explicit [sessions, failed] pairs, one per week. */
function byWeek(pairs: [number, number][]): PluginWeek[] {
	return pairs.map(([sessions, failed], i) => ({
		week_start: `2026-09-${String(14 + i).padStart(2, "0")}`,
		sessions,
		failed_sessions: failed,
	}));
}

const QUIET: [number, number][] = [
	[0, 0],
	[0, 0],
	[0, 0],
	[0, 0],
];

describe("trend thresholds", () => {
	// 0.15 - 0.10 and 0.20 - 0.15 are not exact in binary floating point, so an
	// unrounded comparison reads one of these as five points and the other as
	// four and a bit. Both are five points, and both are a trend.
	it("calls an exact five-point rise worse", () => {
		// 2/20 = 10% before, 3/20 = 15% after.
		const trend = trendOf(
			byWeek([
				...QUIET,
				[5, 1],
				[5, 1],
				[5, 0],
				[5, 0],
				[5, 1],
				[5, 1],
				[5, 1],
				[5, 0],
			]),
		);
		expect(trend.current).toEqual({ sessions: 20, failed: 3, rate: 0.15 });
		expect(trend.previous).toEqual({ sessions: 20, failed: 2, rate: 0.1 });
		expect(trend.direction).toBe("worse");
	});

	it("calls an exact five-point fall better", () => {
		// 3/20 = 15% before, 2/20 = 10% after.
		const trend = trendOf(
			byWeek([
				...QUIET,
				[5, 1],
				[5, 1],
				[5, 1],
				[5, 0],
				[5, 1],
				[5, 1],
				[5, 0],
				[5, 0],
			]),
		);
		expect(trend.direction).toBe("better");
	});

	it("calls an exact five-point fall from 20% to 15% better", () => {
		// 4/20 = 20% before, 3/20 = 15% after.
		const trend = trendOf(
			byWeek([
				...QUIET,
				[5, 1],
				[5, 1],
				[5, 1],
				[5, 1],
				[5, 1],
				[5, 1],
				[5, 1],
				[5, 0],
			]),
		);
		expect(trend.direction).toBe("better");
	});

	it("calls a four-point change flat", () => {
		// 4/25 = 16% before, 5/25 = 20% after.
		const trend = trendOf(
			byWeek([
				...QUIET,
				[6, 1],
				[6, 1],
				[6, 1],
				[7, 1],
				[6, 1],
				[6, 1],
				[6, 1],
				[7, 2],
			]),
		);
		expect(trend.current.sessions).toBe(25);
		expect(trend.direction).toBe("flat");
		expect(trend.thin).toBe(false);
	});

	it("has a trend at exactly MIN_SESSIONS sessions a period", () => {
		// 5 sessions each period: enough to call it.
		const trend = trendOf(
			byWeek([
				...QUIET,
				[1, 0],
				[1, 0],
				[1, 0],
				[2, 1],
				[1, 0],
				[1, 0],
				[1, 0],
				[2, 1],
			]),
		);
		expect(trend.current.sessions).toBe(5);
		expect(trend.previous.sessions).toBe(5);
		expect(trend.thin).toBe(false);
	});

	it("is thin at one session under MIN_SESSIONS in either period", () => {
		// 4 sessions before, 5 after: the 4 is one short.
		const trend = trendOf(
			byWeek([
				...QUIET,
				[1, 0],
				[1, 0],
				[1, 0],
				[1, 0],
				[1, 0],
				[1, 0],
				[1, 0],
				[2, 1],
			]),
		);
		expect(trend.previous.sessions).toBe(4);
		expect(trend.thin).toBe(true);
	});
});

describe("rankPlugins", () => {
	it("puts worse first, then flat, then better, highest rate first within each", () => {
		const ranked = rankPlugins([
			{ name: "better", weeks: weeks([10, 5], [10, 1]), installed_machines: 1 },
			{
				name: "flat-low",
				weeks: weeks([10, 0], [10, 0]),
				installed_machines: 1,
			},
			{ name: "worse", weeks: weeks([10, 0], [10, 3]), installed_machines: 1 },
			{
				name: "flat-high",
				weeks: weeks([10, 5], [10, 5]),
				installed_machines: 1,
			},
		]);
		expect(ranked.map((p) => p.name)).toEqual([
			"worse",
			"flat-high",
			"flat-low",
			"better",
		]);
	});
});

describe("overviewFinding", () => {
	it("names the worst plugin and how far it rose", () => {
		const ranked = rankPlugins([
			{
				name: "librarian",
				weeks: weeks([10, 0], [10, 3]),
				installed_machines: 1,
			},
			{
				name: "curator",
				weeks: weeks([10, 1], [10, 1]),
				installed_machines: 1,
			},
		]);
		expect(overviewFinding(ranked)).toBe(
			"librarian's failure rate rose from 0% to 30% over the last 4 weeks. Nothing else got worse.",
		);
	});

	it("counts the others that got worse too", () => {
		const ranked = rankPlugins([
			{ name: "a", weeks: weeks([10, 0], [10, 3]), installed_machines: 1 },
			{ name: "b", weeks: weeks([10, 0], [10, 2]), installed_machines: 1 },
		]);
		expect(overviewFinding(ranked)).toMatch(/1 more plugin got worse too\.$/);
	});

	it("says so when nothing got worse", () => {
		const ranked = rankPlugins([
			{ name: "a", weeks: weeks([10, 1], [10, 1]), installed_machines: 1 },
		]);
		expect(overviewFinding(ranked)).toBe(
			"No plugin's failure rate rose over the last 4 weeks.",
		);
	});

	it("says so when there's nothing at all", () => {
		expect(overviewFinding([])).toBe("No plugin events in the last 12 weeks.");
	});
});

describe("detailFinding", () => {
	it("says how often it failed and which way it moved", () => {
		expect(detailFinding(trendOf(weeks([10, 1], [10, 3])))).toBe(
			"Failed in 12 of 40 sessions over the last 4 weeks, up from 4 of 40.",
		);
		expect(detailFinding(trendOf(weeks([10, 3], [10, 1])))).toBe(
			"Failed in 4 of 40 sessions over the last 4 weeks, down from 12 of 40.",
		);
		expect(detailFinding(trendOf(weeks([10, 1], [10, 1])))).toBe(
			"Failed in 4 of 40 sessions over the last 4 weeks, about the same as the 4 of 40 before.",
		);
	});

	it("declines to call a trend on too few sessions", () => {
		expect(detailFinding(trendOf(weeks([1, 0], [1, 1])))).toBe(
			"Failed in 4 of 4 sessions over the last 4 weeks. Too few sessions to call a trend.",
		);
	});

	it("says when it hasn't run recently, or at all", () => {
		expect(detailFinding(trendOf(weeks([10, 1], [0, 0])))).toBe(
			"Hasn't run in the last 4 weeks.",
		);
		expect(detailFinding(trendOf(weeks([0, 0], [0, 0])))).toBe(
			"No session ran it in the last 8 weeks.",
		);
	});
});
