import { describe, expect, it } from "vitest";
import type { ToolsReport } from "../api/toolsApi";
import {
	MIN_CALLS,
	programNote,
	programRows,
	steeringStats,
	toolRows,
} from "./toolReport";

function report(over: Partial<ToolsReport> = {}): ToolsReport {
	return {
		days: 30,
		from: "2026-11-12",
		to: "2026-12-11",
		sessions_in_period: 10,
		sessions_with_tools: 8,
		tools: [],
		programs: { failures: [], bash_failed: 0, capped_sessions: 0 },
		steering: {
			per_call: {
				sessions: 0,
				prompts: 0,
				calls: 0,
				left_out: { no_tools: 0, spawned: 0, no_prompts: 0 },
			},
			per_commit: {
				sessions: 0,
				prompts: 0,
				commits: 0,
				left_out: {
					spawned: 0,
					no_prompts: 0,
					no_git: 0,
					commits_unknown: 0,
					other_repository: 0,
				},
			},
		},
		loops: [],
		...over,
	};
}

describe("toolRows", () => {
	it("gives a rate from MIN_CALLS calls, and counts below it", () => {
		expect(MIN_CALLS).toBe(20);
		const rows = toolRows(
			report({
				tools: [
					{ tool: "Read", calls: 20, failed: 1, sessions: 3 },
					{ tool: "Edit", calls: 19, failed: 2, sessions: 3 },
				],
			}),
		);
		expect(rows).toEqual([
			{
				tool: "Edit",
				label: "Edit",
				calls: 19,
				failed: 2,
				rate: null,
				text: "2 of 19, too few calls for a rate",
			},
			{
				tool: "Read",
				label: "Read",
				calls: 20,
				failed: 1,
				rate: 0.05,
				text: "5%",
			},
		]);
	});

	it("puts most failures first, then most calls, and (other) last", () => {
		const rows = toolRows(
			report({
				tools: [
					{ tool: "Read", calls: 900, failed: 0, sessions: 3 },
					{ tool: "(other)", calls: 500, failed: 50, sessions: 3 },
					{ tool: "Bash", calls: 100, failed: 9, sessions: 3 },
					{ tool: "mcp__linear__search", calls: 30, failed: 9, sessions: 3 },
				],
			}),
		);
		expect(rows.map((r) => r.label)).toEqual([
			"Bash",
			"linear · search",
			"Read",
			"Other tools",
		]);
	});
});

describe("programRows", () => {
	it("gives each program its share of Bash failures, and names the unlisted", () => {
		expect(
			programRows(
				report({
					programs: {
						failures: [
							{ program: "pnpm", failures: 6, sessions: 2 },
							{ program: null, failures: 2, sessions: 1 },
						],
						bash_failed: 10,
						capped_sessions: 0,
					},
				}),
			),
		).toEqual([
			{ label: "pnpm", failures: 6, sessions: 2, share: 0.6 },
			{
				label: "Programs not on the list",
				failures: 2,
				sessions: 1,
				share: 0.2,
			},
		]);
	});
});

describe("programNote", () => {
	it("says the counts run low when the CLI capped a session's marks", () => {
		expect(
			programNote(
				report({
					programs: { failures: [], bash_failed: 0, capped_sessions: 2 },
				}),
			),
		).toBe(
			"In 2 sessions the CLI kept only its first 100 marks, so these counts run low.",
		);
		expect(programNote(report())).toBeNull();
	});
});

describe("steeringStats", () => {
	it("shows calls per prompt, and prompts per commit", () => {
		const stats = steeringStats(
			report({
				steering: {
					per_call: {
						sessions: 6,
						prompts: 10,
						calls: 230,
						left_out: { no_tools: 0, spawned: 0, no_prompts: 0 },
					},
					per_commit: {
						sessions: 5,
						prompts: 12,
						commits: 4,
						left_out: {
							spawned: 0,
							no_prompts: 0,
							no_git: 0,
							commits_unknown: 0,
							other_repository: 0,
						},
					},
				},
			}),
		);
		expect(stats).toEqual([
			{ value: "23", label: "tool calls per prompt, over 6 sessions" },
			{ value: "3", label: "prompts per commit, over 5 sessions" },
		]);
	});

	it("rounds a figure under ten to one place", () => {
		const base = report();
		const [, perCommit] = steeringStats(
			report({
				steering: {
					...base.steering,
					per_commit: {
						...base.steering.per_commit,
						sessions: 5,
						prompts: 7,
						commits: 3,
					},
				},
			}),
		);
		expect(perCommit.value).toBe("2.3");
	});

	it("says too few, or no commits, rather than a figure", () => {
		const base = report();
		const stats = steeringStats(
			report({
				steering: {
					per_call: {
						...base.steering.per_call,
						sessions: 3,
						prompts: 3,
						calls: 9,
					},
					per_commit: { ...base.steering.per_commit, sessions: 5, prompts: 9 },
				},
			}),
		);
		expect(stats).toEqual([
			{
				value: "–",
				label: "tool calls per prompt: 3 sessions, too few to say",
			},
			{ value: "–", label: "prompts per commit: no commits from 5 sessions" },
		]);
	});
});
