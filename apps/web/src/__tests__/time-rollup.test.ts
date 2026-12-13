// Pinned to a zone with daylight saving, unlike the UTC the page tests pin:
// the rollup splits time at local hour boundaries, and the cases below need a
// day with 23 hours and a day with 25. US clocks changed on 2026-03-08 and
// 2026-11-01.
process.env.TZ = "America/New_York";

import { describe, expect, it } from "vitest";
import type { SessionSummary } from "../api/sessionsApi";
import {
	dayLevel,
	HEAT_HOURS,
	heatLevel,
	heatRows,
	hourLabel,
	hourShort,
	localDayKey,
	periodStart,
	rollupTime,
	timeRows,
} from "../lib/timeRollup";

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

function last<T>(items: T[]): T | undefined {
	return items[items.length - 1];
}

describe("periodStart", () => {
	it("is local midnight at the start of the oldest day in the period", () => {
		const start = periodStart(new Date(2026, 11, 9, 15, 30), 7);
		expect(start.getTime()).toBe(new Date(2026, 11, 3).getTime());
	});

	it("counts days, not 24-hour spans, across a clock change", () => {
		// Nov 1 had 25 hours. Seven days back from Nov 3 is still Oct 28.
		const start = periodStart(new Date(2026, 10, 3, 9), 7);
		expect(localDayKey(start)).toBe("2026-10-28");
		expect(start.getHours()).toBe(0);
	});
});

describe("rollupTime: splitting a session across hours", () => {
	const now = new Date(2026, 11, 9, 20);

	it("puts each slice of a session in the local hour it ran in", () => {
		const r = rollupTime(
			[
				session({
					started_at: local(2026, 12, 9, 9, 40),
					ended_at: local(2026, 12, 9, 11, 10),
				}),
			],
			now,
			7,
		);
		const today = last(r.days);
		expect(today?.key).toBe("2026-12-09");
		expect(today?.hourMs[9]).toBe(20 * MINUTE);
		expect(today?.hourMs[10]).toBe(60 * MINUTE);
		expect(today?.hourMs[11]).toBe(10 * MINUTE);
		expect(today?.totalMs).toBe(90 * MINUTE);
		expect(r.totalMs).toBe(90 * MINUTE);
	});

	it("splits a session that crosses midnight between the two days", () => {
		const r = rollupTime(
			[
				session({
					started_at: local(2026, 12, 8, 23, 30),
					ended_at: local(2026, 12, 9, 0, 45),
				}),
			],
			now,
			7,
		);
		const [yesterday, today] = r.days.slice(-2);
		expect(yesterday.hourMs[23]).toBe(30 * MINUTE);
		expect(today.hourMs[0]).toBe(45 * MINUTE);
		// It ran on both days, so both count it.
		expect(yesterday.sessions).toBe(1);
		expect(today.sessions).toBe(1);
		// But it is one session.
		expect(r.sessions).toBe(1);
	});

	it("counts a running session up to now", () => {
		const r = rollupTime(
			[session({ started_at: local(2026, 12, 9, 18, 30), ended_at: null })],
			now,
			7,
		);
		expect(last(r.days)?.hourMs[18]).toBe(30 * MINUTE);
		expect(last(r.days)?.hourMs[19]).toBe(60 * MINUTE);
		expect(r.totalMs).toBe(90 * MINUTE);
		// Not finished, so it has no length to be the longest.
		expect(r.longestMs).toBeNull();
	});

	it("leaves out the part of a session before the period starts", () => {
		const r = rollupTime(
			[
				session({
					started_at: local(2026, 12, 2, 23),
					ended_at: local(2026, 12, 3, 1),
				}),
			],
			now,
			7,
		);
		expect(r.days[0].key).toBe("2026-12-03");
		expect(r.days[0].hourMs[0]).toBe(60 * MINUTE);
		expect(r.totalMs).toBe(60 * MINUTE);
	});

	it("drops a session that ended before the period", () => {
		const r = rollupTime(
			[
				session({
					started_at: local(2026, 11, 20, 9),
					ended_at: local(2026, 11, 20, 10),
				}),
			],
			now,
			7,
		);
		expect(r.sessions).toBe(0);
		expect(r.totalMs).toBe(0);
	});

	it("has one entry per day, oldest first, empty days included", () => {
		const r = rollupTime([], now, 7);
		expect(r.days.map((d) => d.key)).toEqual([
			"2026-12-03",
			"2026-12-04",
			"2026-12-05",
			"2026-12-06",
			"2026-12-07",
			"2026-12-08",
			"2026-12-09",
		]);
		expect(r.busiestDay).toBeNull();
		expect(r.busiestHour).toBeNull();
	});
});

describe("rollupTime: daylight saving", () => {
	it("loses no time on the day the clocks go forward", () => {
		// 1:30 EST to 3:30 EDT is one real hour; 2 am never happens.
		const r = rollupTime(
			[
				session({
					started_at: local(2026, 3, 8, 1, 30),
					ended_at: local(2026, 3, 8, 3, 30),
				}),
			],
			new Date(2026, 2, 8, 12),
			7,
		);
		const day = last(r.days);
		expect(day?.hourMs[1]).toBe(30 * MINUTE);
		expect(day?.hourMs[2]).toBe(0);
		expect(day?.hourMs[3]).toBe(30 * MINUTE);
		expect(r.totalMs).toBe(60 * MINUTE);
	});

	it("counts both 1 am hours on the day the clocks go back", () => {
		// 00:30 EDT to 01:30 EST is two real hours, 90 minutes of them at 1 am.
		const r = rollupTime(
			[
				session({
					started_at: "2026-11-01T04:30:00Z",
					ended_at: "2026-11-01T06:30:00Z",
				}),
			],
			new Date(2026, 10, 1, 12),
			7,
		);
		const day = last(r.days);
		expect(day?.key).toBe("2026-11-01");
		expect(day?.hourMs[0]).toBe(30 * MINUTE);
		expect(day?.hourMs[1]).toBe(90 * MINUTE);
		expect(r.totalMs).toBe(120 * MINUTE);
	});
});

describe("rollupTime: what it counts", () => {
	const now = new Date(2026, 11, 9, 20);

	it("leaves spawned sessions out of the totals and says how many", () => {
		const r = rollupTime(
			[
				session({ session_id: "a", subordinate: false, compactions: 1 }),
				session({ session_id: "b", subordinate: true, compactions: 4 }),
				session({ session_id: "c", subordinate: null }),
			],
			now,
			7,
		);
		// Unknown counts, as it does on the list.
		expect(r.sessions).toBe(2);
		expect(r.subordinate).toBe(1);
		expect(r.compactions).toBe(1);
		expect(r.totalMs).toBe(120 * MINUTE);
	});

	it("splits who started the sessions, with unknown set apart", () => {
		const r = rollupTime(
			[
				session({ session_id: "a", subordinate: false }),
				session({
					session_id: "b",
					subordinate: true,
					started_at: local(2026, 12, 9, 10),
					ended_at: local(2026, 12, 9, 10, 30),
				}),
				session({ session_id: "c", subordinate: null }),
			],
			now,
			7,
		);
		expect(r.starters.you).toEqual({ sessions: 1, ms: 60 * MINUTE });
		expect(r.starters.agent).toEqual({ sessions: 1, ms: 30 * MINUTE });
		expect(r.starters.unknown).toBe(1);
	});

	it("finds the longest finished session", () => {
		const r = rollupTime(
			[
				session({
					session_id: "a",
					started_at: local(2026, 12, 9, 9),
					ended_at: local(2026, 12, 9, 9, 20),
				}),
				session({
					session_id: "b",
					started_at: local(2026, 12, 8, 9),
					ended_at: local(2026, 12, 8, 10, 12),
				}),
			],
			now,
			7,
		);
		expect(r.longestMs).toBe(72 * MINUTE);
	});

	it("buckets finished sessions by length, with their compactions", () => {
		const r = rollupTime(
			[
				session({
					session_id: "short",
					started_at: local(2026, 12, 9, 9),
					ended_at: local(2026, 12, 9, 9, 20),
					compactions: 0,
				}),
				session({
					session_id: "edge",
					started_at: local(2026, 12, 8, 9),
					ended_at: local(2026, 12, 8, 9, 30),
					compactions: 1,
				}),
				session({
					session_id: "long",
					started_at: local(2026, 12, 7, 9),
					ended_at: local(2026, 12, 7, 10, 30),
					compactions: 3,
				}),
				session({
					session_id: "running",
					started_at: local(2026, 12, 9, 19),
					ended_at: null,
					compactions: 2,
				}),
			],
			now,
			7,
		);
		expect(r.buckets).toEqual([
			{ label: "Under 30 minutes", sessions: 1, compactions: 0 },
			{ label: "30 to 60 minutes", sessions: 1, compactions: 1 },
			{ label: "Over an hour", sessions: 1, compactions: 3 },
		]);
		expect(r.stillRunning).toBe(1);
		// The running session's compactions still count in the period's total.
		expect(r.compactions).toBe(6);
	});

	it("names the busiest day and the busiest three hours", () => {
		const r = rollupTime(
			[
				session({
					session_id: "a",
					started_at: local(2026, 12, 8, 9),
					ended_at: local(2026, 12, 8, 12),
				}),
				session({
					session_id: "b",
					started_at: local(2026, 12, 9, 15),
					ended_at: local(2026, 12, 9, 16),
				}),
			],
			now,
			7,
		);
		expect(r.busiestDay?.key).toBe("2026-12-08");
		expect(r.busiestHour).toBe(9);
	});

	it("counts time outside the drawn hours", () => {
		const r = rollupTime(
			[
				session({
					started_at: local(2026, 12, 9, 6),
					ended_at: local(2026, 12, 9, 7, 30),
				}),
			],
			now,
			7,
		);
		expect(r.outsideMs).toBe(60 * MINUTE);
		expect(r.totalMs).toBe(90 * MINUTE);
	});
});

describe("heatLevel", () => {
	it.each([
		[0, 0],
		[1, 1],
		[15, 1],
		[16, 2],
		[30, 2],
		[31, 3],
		[45, 3],
		[46, 4],
		[90, 4],
	])("%i minutes is level %i", (minutes, level) => {
		expect(heatLevel(minutes)).toBe(level);
	});
});

describe("dayLevel", () => {
	it.each([
		[0, 0],
		[1, 1],
		[30, 1],
		[31, 2],
		[120, 2],
		[121, 3],
		[240, 3],
		[241, 4],
		[600, 4],
	])("%i minutes in a day is level %i", (minutes, level) => {
		expect(dayLevel(minutes)).toBe(level);
	});
});

describe("hour labels", () => {
	it("says hours the way a person does", () => {
		expect(hourLabel(0)).toBe("midnight");
		expect(hourLabel(9)).toBe("9 am");
		expect(hourLabel(12)).toBe("noon");
		expect(hourLabel(15)).toBe("3 pm");
		expect(hourLabel(24)).toBe("midnight");
	});

	it("shortens them for column headings", () => {
		expect(HEAT_HOURS.map(hourShort)).toEqual([
			"7a",
			"8a",
			"9a",
			"10a",
			"11a",
			"12p",
			"1p",
			"2p",
			"3p",
			"4p",
			"5p",
			"6p",
			"7p",
			"8p",
		]);
	});
});

describe("heatRows", () => {
	it("is one row per day for a week, oldest first", () => {
		const r = rollupTime(
			[
				session({
					started_at: local(2026, 12, 9, 9, 40),
					ended_at: local(2026, 12, 9, 10, 20),
				}),
			],
			new Date(2026, 11, 9, 20),
			7,
		);
		const rows = heatRows(r);
		expect(rows).toHaveLength(7);
		expect(rows[0].label).toBe("Thu 3");
		expect(rows[6].label).toBe("Wed 9");
		expect(rows[6].minutes).toHaveLength(HEAT_HOURS.length);
		// 9 am is the third drawn hour.
		expect(rows[6].minutes[2]).toBe(20);
		expect(rows[6].minutes[3]).toBe(20);
	});

	it("shows a few seconds as a minute, so an empty square means none", () => {
		const r = rollupTime(
			[
				session({
					started_at: local(2026, 12, 9, 9, 0),
					ended_at: new Date(
						new Date(2026, 11, 9, 9).getTime() + 20_000,
					).toISOString(),
				}),
			],
			new Date(2026, 11, 9, 20),
			7,
		);
		expect(heatRows(r)[6].minutes[2]).toBe(1);
	});

	it("averages each weekday over a longer period, Monday first", () => {
		// 2026-11-10 to 2026-12-09: Mondays are Nov 16, 23, 30 and Dec 7.
		const r = rollupTime(
			[
				session({
					started_at: local(2026, 11, 16, 9),
					ended_at: local(2026, 11, 16, 10),
				}),
				session({
					session_id: "s2",
					started_at: local(2026, 11, 23, 9),
					ended_at: local(2026, 11, 23, 10),
				}),
			],
			new Date(2026, 11, 9, 20),
			30,
		);
		const rows = heatRows(r);
		expect(rows.map((row) => row.label)).toEqual([
			"Mon",
			"Tue",
			"Wed",
			"Thu",
			"Fri",
			"Sat",
			"Sun",
		]);
		// 120 minutes over four Mondays.
		expect(rows[0].minutes[2]).toBe(30);
	});
});

describe("timeRows", () => {
	it("is one row per day for a week", () => {
		const r = rollupTime(
			[
				session({
					started_at: local(2026, 12, 9, 9),
					ended_at: local(2026, 12, 9, 10, 4),
				}),
			],
			new Date(2026, 11, 9, 20),
			7,
		);
		const rows = timeRows(r);
		expect(rows).toHaveLength(7);
		expect(rows[6]).toEqual({ label: "Wed 9", sessions: 1, ms: 64 * MINUTE });
		expect(rows[0]).toEqual({ label: "Thu 3", sessions: 0, ms: 0 });
	});

	it("is one row per week for a longer period, a session counted once", () => {
		// 2026-11-10 is a Tuesday, so the first week starts there rather than
		// on the Monday before the period.
		const r = rollupTime(
			[
				session({
					started_at: local(2026, 12, 7, 23),
					ended_at: local(2026, 12, 8, 1),
				}),
			],
			new Date(2026, 11, 9, 20),
			30,
		);
		const rows = timeRows(r);
		expect(rows[0].label).toBe("Week of Nov 10");
		expect(last(rows)?.label).toBe("Week of Dec 7");
		expect(last(rows)?.sessions).toBe(1);
		expect(last(rows)?.ms).toBe(120 * MINUTE);
	});
});
