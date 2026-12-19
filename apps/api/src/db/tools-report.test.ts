import { describe, expect, it } from "vitest";
import { MAX_TOOL_MARKS, OTHER_TOOL } from "./session-tools.js";
import {
	type LoopRow,
	MAX_REPORT_TOOLS,
	type PeriodRow,
	toolsReport,
} from "./tools-report.js";

const TZ = "America/New_York";
const FP = "aaaaaaaaaaaaaaaa";
// Twelve Mondays ending 2026-12-07.
const WEEKS = Array.from({ length: 12 }, (_, i) =>
	new Date(Date.parse("2026-12-07T00:00:00Z") - (11 - i) * 7 * 86_400_000)
		.toISOString()
		.slice(0, 10),
);

function period(partial: Partial<PeriodRow>): PeriodRow {
	return {
		machine_id: "m1",
		prompts: 2,
		subordinate: 0,
		git: null,
		tools: [{ tool: "Bash", calls: 10, failed: 2 }],
		bash_programs: [],
		marks: 0,
		...partial,
	};
}

function git(commits_during: number | null, project_key = "aaaaaaaaaaaa") {
	return {
		project_key,
		project_machine_id: null,
		branch: "main",
		commits_during,
		ahead_of_default: 0,
	};
}

/** `failed` failing marks of one call, then a pass when `passed`. */
function loop(
	started_at: string,
	failed: number,
	passed = false,
	has_tools = true,
): LoopRow {
	const marks: LoopRow["marks"] = Array.from({ length: failed }, (_, i) => [
		i,
		"Bash",
		FP,
		1,
	]);
	if (passed) marks.push([failed, "Bash", FP, 0]);
	return { started_at, has_tools, marks };
}

function report(rows: PeriodRow[], loops: LoopRow[] = [], projects = []) {
	return toolsReport({ period: rows, loops, weeks: WEEKS, tz: TZ, projects });
}

describe("toolsReport tools", () => {
	it("sums calls and failures per tool, and counts the sessions", () => {
		const r = report([
			period({
				tools: [
					{ tool: "Bash", calls: 10, failed: 2 },
					{ tool: "Read", calls: 5, failed: 0 },
				],
			}),
			period({ tools: [{ tool: "Bash", calls: 4, failed: 1 }] }),
			period({ tools: null }),
		]);
		expect(r.sessions_in_period).toBe(3);
		expect(r.sessions_with_tools).toBe(2);
		expect(r.tools).toEqual([
			{ tool: "Bash", calls: 14, failed: 3, sessions: 2 },
			{ tool: "Read", calls: 5, failed: 0, sessions: 1 },
		]);
	});

	it(`keeps the top ${MAX_REPORT_TOOLS} by calls and folds the rest into (other), with sessions' own`, () => {
		const tools = Array.from({ length: MAX_REPORT_TOOLS + 2 }, (_, i) => ({
			tool: `mcp__s__t${String(i).padStart(2, "0")}`,
			calls: 100 - i,
			failed: 1,
		}));
		const r = report([
			period({ tools: [...tools, { tool: OTHER_TOOL, calls: 1, failed: 1 }] }),
			period({ tools: [tools[0]] }),
		]);
		expect(r.tools).toHaveLength(MAX_REPORT_TOOLS + 1);
		expect(r.tools.at(-1)).toEqual({
			tool: OTHER_TOOL,
			calls: 100 - MAX_REPORT_TOOLS + (100 - MAX_REPORT_TOOLS - 1) + 1,
			failed: 3,
			sessions: 1,
		});
		expect(r.tools[0]).toMatchObject({ calls: 200, sessions: 2 });
	});

	it("never ranks (other) among the named tools", () => {
		const r = report([
			period({
				tools: [
					{ tool: OTHER_TOOL, calls: 500, failed: 0 },
					{ tool: "Read", calls: 1, failed: 0 },
				],
			}),
		]);
		expect(r.tools.map((t) => t.tool)).toEqual(["Read", OTHER_TOOL]);
	});
});

describe("toolsReport programs", () => {
	it("counts failing Bash marks by program, null for off the list", () => {
		const r = report([
			period({ bash_programs: ["pnpm", "pnpm", null] }),
			period({ bash_programs: ["pnpm", "git"], marks: MAX_TOOL_MARKS }),
		]);
		expect(r.programs.failures).toEqual([
			{ program: "pnpm", failures: 3, sessions: 2 },
			{ program: "git", failures: 1, sessions: 1 },
			{ program: null, failures: 1, sessions: 1 },
		]);
		expect(r.programs.bash_failed).toBe(4);
		expect(r.programs.capped_sessions).toBe(1);
	});
});

describe("toolsReport steering", () => {
	it("sums prompts over calls and over commits, and names what it left out", () => {
		const rows = [
			period({ prompts: 3, git: git(2) }),
			period({ prompts: 1, git: git(0) }),
			period({ prompts: 2, tools: null, git: git(null) }),
			period({ subordinate: 1, git: git(1) }),
			period({ prompts: 0 }),
		];
		const r = report(rows);
		expect(r.steering.per_call).toEqual({
			sessions: 2,
			prompts: 4,
			calls: 20,
			left_out: { no_tools: 1, spawned: 1, no_prompts: 1 },
		});
		expect(r.steering.per_commit).toEqual({
			sessions: 2,
			prompts: 4,
			commits: 2,
			left_out: {
				spawned: 1,
				no_prompts: 1,
				no_git: 0,
				commits_unknown: 1,
				other_repository: 0,
			},
		});
	});

	it("under a project filter, leaves out commits in another repository", () => {
		const r = toolsReport({
			period: [period({ git: git(3, "bbbbbbbbbbbb") })],
			loops: [],
			weeks: WEEKS,
			tz: TZ,
			projects: [{ key: "aaaaaaaaaaaa", machineId: null }],
		});
		expect(r.steering.per_commit.left_out.other_repository).toBe(1);
	});
});

describe("toolsReport loops", () => {
	it("buckets sessions with tool data by local week, and counts loops", () => {
		const r = report(
			[],
			[
				// Monday 7 December, 1am in New York.
				loop("2026-12-07T06:00:00.000Z", 3),
				loop("2026-12-08T15:00:00.000Z", 3, true),
				loop("2026-12-09T15:00:00.000Z", 2),
				loop("2026-12-09T16:00:00.000Z", 0, false, false),
				// Sunday 6 December, 11pm in New York: the week before.
				loop("2026-12-07T04:00:00.000Z", 4),
			],
		);
		expect(r.loops).toHaveLength(12);
		expect(r.loops.at(-1)).toEqual({
			week_start: "2026-12-07",
			sessions: 3,
			looped: 2,
			unrecovered: 1,
		});
		expect(r.loops.at(-2)).toEqual({
			week_start: "2026-11-30",
			sessions: 1,
			looped: 1,
			unrecovered: 1,
		});
	});

	it("reads marks in seq order whatever order they came in", () => {
		const r = report(
			[],
			[
				{
					started_at: "2026-12-08T15:00:00.000Z",
					has_tools: true,
					marks: [
						[3, "Bash", FP, 0],
						[0, "Bash", FP, 1],
						[2, "Bash", FP, 1],
						[1, "Bash", FP, 1],
					],
				},
			],
		);
		expect(r.loops.at(-1)).toMatchObject({ looped: 1, unrecovered: 0 });
	});

	it("drops a session read early that falls before the window", () => {
		const r = report([], [loop("2026-09-01T12:00:00.000Z", 3)]);
		expect(r.loops.every((w) => w.sessions === 0)).toBe(true);
	});
});
