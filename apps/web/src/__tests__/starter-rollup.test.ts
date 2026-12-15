// Pinned to a zone with daylight saving and an offset from UTC, as
// time-rollup.test.ts is: weeks start at the reader's own local Monday, and a
// session across Sunday midnight in New York sits inside one UTC day.
process.env.TZ = "America/New_York";

import { describe, expect, it } from "vitest";
import { type LabelMap, labelIdentity } from "../api/labelsApi";
import type { SessionSummary } from "../api/sessionsApi";
import {
	agentShare,
	rollupStarters,
	type StarterRow,
	shareLabel,
	starterTotals,
	topRow,
	weekTrend,
} from "../lib/starterRollup";

function session(overrides: Partial<SessionSummary>): SessionSummary {
	return {
		session_id: "s1",
		machine_id: "m1",
		started_at: "2026-12-09T14:00:00Z",
		ended_at: "2026-12-09T15:00:00Z",
		event_count: 10,
		counts_by_prefix: {},
		counts_by_type: {},
		counts_by_project: {},
		plugins: [],
		prompts: 1,
		compactions: 0,
		subordinate: false,
		title: null,
		usage: null,
		cost: null,
		...overrides,
	};
}

/** A local wall-clock time in the pinned zone, as the ISO string the API sends. */
function local(y: number, m: number, d: number, h: number, min = 0): string {
	return new Date(y, m - 1, d, h, min).toISOString();
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
// Wednesday, 9 December 2026, 3 pm in New York. 30 days back is local
// midnight on Tuesday 10 November.
const NOW = new Date(local(2026, 12, 9, 15));
const NO_LABELS: LabelMap = new Map();

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

describe("shareLabel", () => {
	it.each([
		[0.3, "30%"],
		[0.296, "30%"],
		[0, "0%"],
		[1, "100%"],
		[0.004, "less than 1%"],
		[0.0099, "less than 1%"],
		[0.01, "1%"],
		[0.995, "more than 99%"],
	])("%s reads %s", (fraction, label) => {
		expect(shareLabel(fraction)).toBe(label);
	});
});

describe("agentShare", () => {
	it("is agent time over agent and your time", () => {
		expect(
			agentShare({
				you: { sessions: 52, ms: 1300 * MINUTE },
				agent: { sessions: 28, ms: 560 * MINUTE },
			}),
		).toBeCloseTo(560 / 1860);
	});

	it("is null with no time whose starter is known, never 0", () => {
		expect(
			agentShare({
				you: { sessions: 0, ms: 0 },
				agent: { sessions: 0, ms: 0 },
			}),
		).toBeNull();
	});
});

describe("starterTotals", () => {
	it("counts a null starter only as unknown", () => {
		const from = new Date(local(2026, 12, 9, 0)).getTime();
		const t = starterTotals(
			[
				session({ session_id: "a", subordinate: false }),
				session({ session_id: "b", subordinate: true }),
				session({ session_id: "c", subordinate: null }),
			],
			from,
			NOW.getTime(),
		);
		expect(t.you).toEqual({ sessions: 1, ms: HOUR });
		expect(t.agent).toEqual({ sessions: 1, ms: HOUR });
		expect(t.unknown).toBe(1);
	});
});

describe("rollupStarters", () => {
	it("clips a session at the period's start", () => {
		// 10 pm the night before the period to 2 am on its first day.
		const r = rollupStarters(
			[
				session({
					started_at: local(2026, 11, 9, 22),
					ended_at: local(2026, 11, 10, 2),
				}),
			],
			NOW,
			30,
			NO_LABELS,
		);
		expect(r.you).toEqual({ sessions: 1, ms: 2 * HOUR });
	});

	it("counts a running session up to now", () => {
		const r = rollupStarters(
			[
				session({
					subordinate: true,
					started_at: local(2026, 12, 9, 13),
					ended_at: null,
				}),
			],
			NOW,
			30,
			NO_LABELS,
		);
		expect(r.agent).toEqual({ sessions: 1, ms: 2 * HOUR });
	});

	it("leaves a session with no time in the period out of everything", () => {
		const r = rollupStarters(
			[
				session({
					started_at: local(2026, 11, 1, 9),
					ended_at: local(2026, 11, 1, 10),
					subordinate: null,
				}),
			],
			NOW,
			30,
			NO_LABELS,
		);
		expect(r.unknown).toBe(0);
		expect(r.you.sessions + r.agent.sessions).toBe(0);
	});

	it("weeks start on the reader's Monday, the first cut short at the period", () => {
		const r = rollupStarters([], NOW, 30, NO_LABELS);
		expect(r.weeks.map((w) => w.start.toISOString())).toEqual([
			local(2026, 11, 10, 0),
			local(2026, 11, 16, 0),
			local(2026, 11, 23, 0),
			local(2026, 11, 30, 0),
			local(2026, 12, 7, 0),
		]);
	});

	it("splits a session across Sunday midnight in the reader's zone", () => {
		// 11 pm Sunday 22 November to 1 am Monday in New York: one UTC day,
		// two local weeks.
		const r = rollupStarters(
			[
				session({
					subordinate: true,
					started_at: local(2026, 11, 22, 23),
					ended_at: local(2026, 11, 23, 1),
				}),
			],
			NOW,
			30,
			NO_LABELS,
		);
		expect(r.weeks[1].agent).toEqual({ sessions: 1, ms: HOUR });
		expect(r.weeks[2].agent).toEqual({ sessions: 1, ms: HOUR });
	});

	const remote = (event_count: number) => ({
		basis: "remote" as const,
		event_count,
	});
	const MIXED = [
		// Most of its events in aaaa..., some in bbbb...: counts under aaaa.
		session({
			session_id: "a",
			counts_by_project: {
				aaaaaaaaaaaa: remote(8),
				bbbbbbbbbbbb: remote(2),
			},
		}),
		session({
			session_id: "b",
			subordinate: true,
			machine_id: "m2",
			started_at: local(2026, 11, 20, 9),
			ended_at: local(2026, 11, 20, 11),
			counts_by_project: { bbbbbbbbbbbb: remote(5) },
		}),
		session({
			session_id: "c",
			subordinate: true,
			started_at: local(2026, 11, 22, 23),
			ended_at: local(2026, 11, 23, 1, 30),
		}),
		session({
			session_id: "d",
			subordinate: null,
			counts_by_project: { aaaaaaaaaaaa: remote(3) },
		}),
		session({
			session_id: "e",
			started_at: local(2026, 12, 9, 13),
			ended_at: null,
			machine_id: "m2",
		}),
	];

	it("adds every split up to the totals, and never counts an unknown starter", () => {
		const r = rollupStarters(MIXED, NOW, 30, NO_LABELS);
		expect(r.unknown).toBe(1);
		const total = r.you.ms + r.agent.ms;
		expect(total).toBe((1 + 2 + 2.5 + 2) * HOUR);
		for (const rows of [r.repositories, r.machines]) {
			expect(sum(rows.map((row) => row.you.ms + row.agent.ms))).toBe(total);
			expect(sum(rows.map((row) => row.you.sessions))).toBe(r.you.sessions);
			expect(sum(rows.map((row) => row.agent.sessions))).toBe(r.agent.sessions);
		}
		expect(sum(r.weeks.map((w) => w.you.ms + w.agent.ms))).toBe(total);
	});

	it("puts a session under the repository with most of its events", () => {
		const labels: LabelMap = new Map([
			[labelIdentity("aaaaaaaaaaaa", null), "api-server"],
		]);
		const r = rollupStarters(MIXED, NOW, 30, labels);
		expect(
			r.repositories.map((row) => [
				row.name,
				row.you.ms / HOUR,
				row.agent.ms / HOUR,
			]),
		).toEqual([
			// Most time first, with no repository last whatever its time.
			["bbbbbbbbbbbb", 0, 2],
			["api-server", 1, 0],
			[null, 2, 2.5],
		]);
		expect(r.repositories[1].link).toEqual({
			key: "aaaaaaaaaaaa",
			machineId: null,
		});
		expect(r.repositories[2].link).toBeNull();
	});

	it("keeps a root key's machine, for its link", () => {
		const r = rollupStarters(
			[
				session({
					machine_id: "m9",
					counts_by_project: {
						cccccccccccc: { basis: "root", event_count: 4 },
					},
				}),
			],
			NOW,
			30,
			NO_LABELS,
		);
		expect(r.repositories[0].link).toEqual({
			key: "cccccccccccc",
			machineId: "m9",
		});
	});

	it("groups machines by id, most time first", () => {
		const r = rollupStarters(MIXED, NOW, 30, NO_LABELS);
		expect(r.machines.map((row) => row.key)).toEqual(["m2", "m1"]);
	});
});

function row(
	name: string,
	youSessions: number,
	agentSessions: number,
	agentShareOfTime: number,
): StarterRow {
	return {
		key: name,
		name,
		link: null,
		you: { sessions: youSessions, ms: (1 - agentShareOfTime) * 100 * HOUR },
		agent: { sessions: agentSessions, ms: agentShareOfTime * 100 * HOUR },
	};
}

describe("topRow", () => {
	it("names the highest share among rows of at least five sessions", () => {
		const top = topRow([
			row("busy", 4, 2, 0.32),
			// Higher, but four sessions: too few to name.
			row("tiny", 1, 3, 0.9),
			row("quiet", 9, 1, 0.1),
		]);
		expect(top?.name).toBe("busy");
	});

	it("names nothing when no row has five sessions", () => {
		expect(topRow([row("tiny", 1, 3, 0.9), row("other", 2, 2, 0.5)])).toBe(
			null,
		);
	});

	it("names nothing when no agent time is anywhere", () => {
		expect(topRow([row("busy", 9, 0, 0)])).toBe(null);
	});
});

function week(youMs: number, agentMs: number) {
	return {
		start: new Date(),
		you: { sessions: youMs > 0 ? 1 : 0, ms: youMs },
		agent: { sessions: agentMs > 0 ? 1 : 0, ms: agentMs },
	};
}

describe("weekTrend", () => {
	it("says nothing with fewer than three weeks of data", () => {
		expect(weekTrend([week(0, 0), week(3, 1), week(3, 1), week(0, 0)])).toBe(
			null,
		);
	});

	it("reads the first and last week with data", () => {
		expect(
			weekTrend([week(0, 0), week(77, 23), week(71, 29), week(62, 38)]),
		).toEqual({ first: 0.23, last: 0.38, weeks: 3, change: "grown" });
	});

	it("never calls a change under five points growth", () => {
		expect(weekTrend([week(77, 23), week(70, 30), week(73, 27)])?.change).toBe(
			"held",
		);
	});

	it("calls a fall of five points or more a fall", () => {
		expect(weekTrend([week(62, 38), week(70, 30), week(67, 33)])?.change).toBe(
			"fallen",
		);
	});
});
