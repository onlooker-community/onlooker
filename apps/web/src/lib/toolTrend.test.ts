import { describe, expect, it } from "vitest";
import type { LoopWeek, ToolsReport } from "../api/toolsApi";
import { trendOf } from "./pluginTrend";
import { loopFinding, loopWeeks, toolsLead } from "./toolTrend";

/** Eight weeks: four with `before`, then four with `after`, as [sessions, looped]. */
function weeks(before: [number, number], after: [number, number]): LoopWeek[] {
	return Array.from({ length: 8 }, (_, i) => {
		const [sessions, looped] = i < 4 ? before : after;
		return {
			week_start: `2026-10-${String(5 + i * 7).padStart(2, "0")}`,
			sessions,
			looped,
			unrecovered: 0,
		};
	});
}

const trendFrom = (w: LoopWeek[]) => trendOf(loopWeeks(w));

describe("loopWeeks", () => {
	it("reads looped sessions as the failed share, so trendOf and the chart apply", () => {
		expect(
			loopWeeks([
				{ week_start: "2026-12-07", sessions: 9, looped: 2, unrecovered: 1 },
			]),
		).toEqual([{ week_start: "2026-12-07", sessions: 9, failed_sessions: 2 }]);
	});
});

describe("loopFinding", () => {
	it("says the counts and the direction", () => {
		expect(loopFinding(trendFrom(weeks([10, 1], [10, 3])))).toBe(
			"Loops in 12 of 40 sessions over the last 4 weeks, up from 4 of 40.",
		);
		expect(loopFinding(trendFrom(weeks([10, 3], [10, 1])))).toBe(
			"Loops in 4 of 40 sessions over the last 4 weeks, down from 12 of 40.",
		);
		expect(loopFinding(trendFrom(weeks([10, 1], [10, 1])))).toBe(
			"Loops in 4 of 40 sessions over the last 4 weeks, about the same as the 4 of 40 before.",
		);
	});

	it("calls no trend on too few sessions", () => {
		expect(loopFinding(trendFrom(weeks([1, 0], [1, 1])))).toBe(
			"Loops in 4 of 4 sessions over the last 4 weeks. Too few sessions to call a trend.",
		);
	});

	it("says when no session had tool data", () => {
		expect(loopFinding(trendFrom(weeks([0, 0], [0, 0])))).toBe(
			"No session with tool data in the last 8 weeks.",
		);
		expect(loopFinding(trendFrom(weeks([5, 1], [0, 0])))).toBe(
			"No session with tool data in the last 4 weeks.",
		);
	});
});

describe("toolsLead", () => {
	function report(tools: ToolsReport["tools"], loops: LoopWeek[]) {
		return { days: 30, tools, loops } as ToolsReport;
	}

	it("names the tool with the most failures, and the loop direction", () => {
		expect(
			toolsLead(
				report(
					[
						{ tool: "Read", calls: 900, failed: 2, sessions: 9 },
						{ tool: "Bash", calls: 1940, failed: 212, sessions: 9 },
					],
					weeks([10, 1], [10, 3]),
				),
			),
		).toBe(
			"Bash failed 212 of 1,940 calls (11%) over the last 30 days, and loops rose from 4 of 40 sessions to 12 of 40.",
		);
	});

	it("leaves the loop clause out when the trend is thin", () => {
		expect(
			toolsLead(
				report(
					[{ tool: "Bash", calls: 100, failed: 5, sessions: 2 }],
					weeks([1, 0], [1, 1]),
				),
			),
		).toBe("Bash failed 5 of 100 calls (5%) over the last 30 days.");
	});

	it("says loops held when flat, and when nothing failed", () => {
		expect(
			toolsLead(
				report(
					[{ tool: "Read", calls: 100, failed: 0, sessions: 9 }],
					weeks([10, 1], [10, 1]),
				),
			),
		).toBe(
			"No tool call failed over the last 30 days, and loops held at about 4 of 40 sessions.",
		);
	});

	it("never leads with (other), and skips a tool below the rate minimum", () => {
		expect(
			toolsLead(
				report(
					[
						{ tool: "(other)", calls: 500, failed: 90, sessions: 9 },
						{ tool: "Edit", calls: 10, failed: 8, sessions: 9 },
						{ tool: "Bash", calls: 40, failed: 2, sessions: 9 },
					],
					[],
				),
			),
		).toBe("Bash failed 2 of 40 calls (5%) over the last 30 days.");
	});
});
