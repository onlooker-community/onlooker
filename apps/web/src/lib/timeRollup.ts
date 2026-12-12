/**
 * When a person's sessions ran, for the Sessions page's "By time" view
 * (ONL-332).
 *
 * Pure: the page hands it the sessions it loaded and the moment it is now,
 * and everything here is arithmetic on those. Time is split at the reader's
 * own local hour boundaries, so a session from 9:40 to 11:10 is 20 minutes of
 * 9 am, 60 of 10 am and 10 of 11 am. Boundaries come from the Date
 * constructor rather than adding 3,600,000 ms, so a day the clocks change on
 * keeps its 23 or 25 hours: the hour that never happens gets nothing, and the
 * hour that happens twice gets both.
 *
 * Counts the same sessions the List tab's headline counts (ONL-305):
 * everything but those another session or a script started, which run beside
 * the session that started them and would count its time twice. "Who started
 * them" is the one figure that reads every session.
 */

import type { SessionSummary } from "../api/sessionsApi";
import { countedSessions, durationMsOf } from "./sessionRollup";

/** The periods the page offers. The server keeps 180 days. */
export const PERIODS = [7, 30, 180] as const;
export type Period = (typeof PERIODS)[number];

/** The hours the heatmap draws, 7 am to 8 pm. The rest still count. */
export const HEAT_HOURS: readonly number[] = Array.from(
	{ length: 14 },
	(_, i) => i + 7,
);

export type HeatLevel = 0 | 1 | 2 | 3 | 4;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export interface DayTime {
	/** "2026-12-09", in the reader's zone. */
	key: string;
	/** Local midnight. */
	start: Date;
	/** Milliseconds of session time in each local hour, 0 to 23. */
	hourMs: number[];
	totalMs: number;
	/** Sessions with any time on this day. One past midnight counts on both. */
	sessions: number;
	/** Which sessions those were, so a week can count each once. */
	ids: Set<string>;
}

export interface Bucket {
	label: string;
	sessions: number;
	compactions: number;
}

export interface Starter {
	sessions: number;
	ms: number;
}

export interface TimeRollup {
	/** One per day of the period, oldest first, empty days included. */
	days: DayTime[];
	/** Counted sessions with any time in the period. */
	sessions: number;
	/** Sessions in the period left out because another session started them. */
	subordinate: number;
	totalMs: number;
	/** The longest finished session, or null if none has finished. */
	longestMs: number | null;
	compactions: number;
	/** The day with the most time, or null with no time at all. */
	busiestDay: DayTime | null;
	/** The first hour of the three in a row that held the most time. */
	busiestHour: number | null;
	/** Time before 7 am or from 9 pm, which the heatmap doesn't draw. */
	outsideMs: number;
	/** Finished sessions by length. */
	buckets: Bucket[];
	/** Sessions still running, left out of the buckets: their length isn't known. */
	stillRunning: number;
	/** Every session in the period, by who started it. */
	starters: { you: Starter; agent: Starter; unknown: number };
}

/** Local midnight at the start of the oldest day in a period ending today. */
export function periodStart(now: Date, days: number): Date {
	return new Date(now.getFullYear(), now.getMonth(), now.getDate() - days + 1);
}

/** "2026-12-09" for the local day `at` falls on. */
export function localDayKey(at: Date): string {
	const month = String(at.getMonth() + 1).padStart(2, "0");
	const day = String(at.getDate()).padStart(2, "0");
	return `${at.getFullYear()}-${month}-${day}`;
}

/** None, up to 15, 30 or 45 minutes, or more. Whole minutes, as shown. */
export function heatLevel(minutes: number): HeatLevel {
	if (minutes <= 0) return 0;
	if (minutes <= 15) return 1;
	if (minutes <= 30) return 2;
	if (minutes <= 45) return 3;
	return 4;
}

/**
 * The same five levels for a whole day: none, up to half an hour, two hours,
 * four hours, or more. heatLevel's bands are an hour's worth and would put
 * nearly every working day at the top.
 */
export function dayLevel(minutes: number): HeatLevel {
	if (minutes <= 0) return 0;
	if (minutes <= 30) return 1;
	if (minutes <= 120) return 2;
	if (minutes <= 240) return 3;
	return 4;
}

/** "9 am", "noon", "3 pm", "midnight". 24 is the midnight a day ends on. */
export function hourLabel(hour: number): string {
	const h = hour % 24;
	if (h === 0) return "midnight";
	if (h === 12) return "noon";
	return h < 12 ? `${h} am` : `${h - 12} pm`;
}

/** "9a", "12p": a column heading. */
export function hourShort(hour: number): string {
	return `${hour % 12 || 12}${hour < 12 ? "a" : "p"}`;
}

/**
 * Whole minutes as a cell shows them. Any time at all is at least one, so an
 * empty square always means no session was running.
 */
function shownMinutes(ms: number): number {
	return ms > 0 ? Math.max(1, Math.round(ms / MINUTE)) : 0;
}

/** "Thu 3". */
function dayLabel(day: Date): string {
	return `${day.toLocaleDateString(undefined, { weekday: "short" })} ${day.getDate()}`;
}

/** The start of the next local hour after `at`. */
function nextHour(at: Date): number {
	const next = new Date(
		at.getFullYear(),
		at.getMonth(),
		at.getDate(),
		at.getHours() + 1,
	).getTime();
	// Can't happen with a sane zone table; a stuck loop would hang the page.
	return next > at.getTime() ? next : at.getTime() + HOUR;
}

export function rollupTime(
	sessions: SessionSummary[],
	now: Date,
	days: number,
): TimeRollup {
	const start = periodStart(now, days);
	const dayList: DayTime[] = [];
	const byKey = new Map<string, DayTime>();
	for (let i = 0; i < days; i++) {
		const day = new Date(
			start.getFullYear(),
			start.getMonth(),
			start.getDate() + i,
		);
		const entry: DayTime = {
			key: localDayKey(day),
			start: day,
			hourMs: new Array(24).fill(0),
			totalMs: 0,
			sessions: 0,
			ids: new Set(),
		};
		dayList.push(entry);
		byKey.set(entry.key, entry);
	}

	const from = start.getTime();
	const to = now.getTime();
	// A session's time inside the period, or null when it has none there.
	const span = (s: SessionSummary): [number, number] | null => {
		const begin = Math.max(new Date(s.started_at).getTime(), from);
		const end = Math.min(s.ended_at ? new Date(s.ended_at).getTime() : to, to);
		return Number.isFinite(begin) && Number.isFinite(end) && end > begin
			? [begin, end]
			: null;
	};

	const starters = {
		you: { sessions: 0, ms: 0 },
		agent: { sessions: 0, ms: 0 },
		unknown: 0,
	};
	let subordinate = 0;
	for (const s of sessions) {
		const inside = span(s);
		if (!inside) continue;
		const ms = inside[1] - inside[0];
		if (s.subordinate === true) {
			subordinate += 1;
			starters.agent.sessions += 1;
			starters.agent.ms += ms;
		} else if (s.subordinate === false) {
			starters.you.sessions += 1;
			starters.you.ms += ms;
		} else {
			starters.unknown += 1;
		}
	}

	const buckets: Bucket[] = [
		{ label: "Under 30 minutes", sessions: 0, compactions: 0 },
		{ label: "30 to 60 minutes", sessions: 0, compactions: 0 },
		{ label: "Over an hour", sessions: 0, compactions: 0 },
	];
	let counted = 0;
	let totalMs = 0;
	let longestMs: number | null = null;
	let compactions = 0;
	let stillRunning = 0;
	let outsideMs = 0;

	for (const s of countedSessions(sessions)) {
		const inside = span(s);
		if (!inside) continue;
		counted += 1;
		compactions += s.compactions;

		let t = inside[0];
		while (t < inside[1]) {
			const at = new Date(t);
			const stop = Math.min(nextHour(at), inside[1]);
			const day = byKey.get(localDayKey(at));
			if (day) {
				const hour = at.getHours();
				day.hourMs[hour] += stop - t;
				day.totalMs += stop - t;
				day.ids.add(`${s.machine_id}:${s.session_id}`);
				if (hour < HEAT_HOURS[0] || hour > HEAT_HOURS[HEAT_HOURS.length - 1]) {
					outsideMs += stop - t;
				}
			}
			totalMs += stop - t;
			t = stop;
		}

		const length = durationMsOf(s);
		if (length === null) {
			stillRunning += 1;
			continue;
		}
		if (longestMs === null || length > longestMs) longestMs = length;
		const bucket =
			length < 30 * MINUTE
				? buckets[0]
				: length <= HOUR
					? buckets[1]
					: buckets[2];
		bucket.sessions += 1;
		bucket.compactions += s.compactions;
	}

	for (const day of dayList) day.sessions = day.ids.size;

	let busiestDay: DayTime | null = null;
	for (const day of dayList) {
		if (day.totalMs > (busiestDay?.totalMs ?? 0)) busiestDay = day;
	}

	const byHour = new Array(24).fill(0);
	for (const day of dayList) {
		day.hourMs.forEach((ms, hour) => {
			byHour[hour] += ms;
		});
	}
	let busiestHour: number | null = null;
	let best = 0;
	for (let h = 0; h <= 21; h++) {
		const ms = byHour[h] + byHour[h + 1] + byHour[h + 2];
		if (ms > best) {
			best = ms;
			busiestHour = h;
		}
	}

	return {
		days: dayList,
		sessions: counted,
		subordinate,
		totalMs,
		longestMs,
		compactions,
		busiestDay,
		busiestHour,
		outsideMs,
		buckets,
		stillRunning,
		starters,
	};
}

export interface HeatRow {
	label: string;
	/** Whole minutes for each of HEAT_HOURS. */
	minutes: number[];
}

/**
 * The heatmap's rows. A week is a row per day, oldest first. A longer period
 * is a row per weekday, Monday first, each hour the average over every such
 * day in the period, empty ones included: 180 rows would be a scroll, not a
 * picture, and an average keeps each square on the same 0-60 scale.
 */
export function heatRows(rollup: TimeRollup): HeatRow[] {
	if (rollup.days.length <= 7) {
		return rollup.days.map((day) => ({
			label: dayLabel(day.start),
			minutes: HEAT_HOURS.map((hour) => shownMinutes(day.hourMs[hour])),
		}));
	}

	// getDay() is 0 for Sunday; Monday first reads as a working week.
	const order = [1, 2, 3, 4, 5, 6, 0];
	return order.map((weekday) => {
		const matching = rollup.days.filter(
			(day) => day.start.getDay() === weekday,
		);
		const label = (matching[0]?.start ?? new Date()).toLocaleDateString(
			undefined,
			{ weekday: "short" },
		);
		return {
			label,
			minutes: HEAT_HOURS.map((hour) => {
				if (matching.length === 0) return 0;
				const sum = matching.reduce((acc, day) => acc + day.hourMs[hour], 0);
				return shownMinutes(sum / matching.length);
			}),
		};
	});
}

export interface TimeRow {
	label: string;
	sessions: number;
	ms: number;
}

/**
 * "Time by day", oldest first to match the heatmap above it. A longer period
 * is a row per week, starting Monday, or the period's first day for a first
 * week cut short. A session across a week's days counts once in that week.
 */
export function timeRows(rollup: TimeRollup): TimeRow[] {
	if (rollup.days.length <= 7) {
		return rollup.days.map((day) => ({
			label: dayLabel(day.start),
			sessions: day.sessions,
			ms: day.totalMs,
		}));
	}

	const weeks: { start: Date; ids: Set<string>; ms: number }[] = [];
	for (const day of rollup.days) {
		const current = weeks[weeks.length - 1];
		if (!current || day.start.getDay() === 1) {
			weeks.push({ start: day.start, ids: new Set(day.ids), ms: day.totalMs });
		} else {
			for (const id of day.ids) current.ids.add(id);
			current.ms += day.totalMs;
		}
	}
	return weeks.map((week) => ({
		label: `Week of ${week.start.toLocaleDateString(undefined, {
			month: "short",
			day: "numeric",
		})}`,
		sessions: week.ids.size,
		ms: week.ms,
	}));
}
