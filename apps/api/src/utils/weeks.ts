/**
 * Weeks as the reader's calendar draws them, for the plugin pages (ONL-327).
 *
 * The browser sends its IANA zone, and a week starts at local midnight on
 * Monday there. That is the same rule apps/web's homeWindow uses for days, so
 * a week here and a day on the home page split at the same midnight. UTC
 * weeks would quietly disagree with every other page in the app.
 *
 * Worked in calendar dates rather than hour offsets: a zone's offset changes
 * at DST, and an offset taken from one instant misplaces sessions near the
 * change. Intl gives the local date directly.
 */

export const WINDOW_WEEKS = 12;

const DAY_MS = 24 * 3_600_000;

/** Days back from each weekday to its week's Monday. */
const BACK_TO_MONDAY: Record<string, number> = {
	Mon: 0,
	Tue: 1,
	Wed: 2,
	Thu: 3,
	Fri: 4,
	Sat: 5,
	Sun: 6,
};

export function isTimeZone(tz: string): boolean {
	if (!tz) return false;
	try {
		new Intl.DateTimeFormat("en-US", { timeZone: tz });
		return true;
	} catch {
		return false;
	}
}

// Constructing an Intl.DateTimeFormat per session row dominated the request's
// CPU (158 ms vs 14 ms over 5k rows), so each zone's formatter is built once.
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(tz: string): Intl.DateTimeFormat {
	let formatter = formatters.get(tz);
	if (!formatter) {
		formatter = new Intl.DateTimeFormat("en-US", {
			timeZone: tz,
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
			weekday: "short",
		});
		formatters.set(tz, formatter);
	}
	return formatter;
}

/** "2026-12-09": the calendar date `instant` falls on, in `tz`. */
export function dayOf(instant: Date, tz: string): string {
	const parts = formatterFor(tz).formatToParts(instant);
	const part = (type: Intl.DateTimeFormatPartTypes) =>
		parts.find((p) => p.type === type)?.value ?? "";
	return `${part("year")}-${part("month")}-${part("day")}`;
}

/** "2026-12-07": the Monday starting the week `instant` falls in, in `tz`. */
export function weekOf(instant: Date, tz: string): string {
	const parts = formatterFor(tz).formatToParts(instant);
	const part = (type: Intl.DateTimeFormatPartTypes) =>
		parts.find((p) => p.type === type)?.value ?? "";

	// The local calendar date, held as a UTC midnight so arithmetic on it is
	// whole days with no offset in play.
	const day = Date.UTC(
		Number(part("year")),
		Number(part("month")) - 1,
		Number(part("day")),
	);
	const back = BACK_TO_MONDAY[part("weekday")] ?? 0;
	return new Date(day - back * DAY_MS).toISOString().slice(0, 10);
}

/** The window's weeks, oldest first, ending with the week `now` falls in. */
export function windowWeeks(now: Date, tz: string): string[] {
	const last = Date.parse(`${weekOf(now, tz)}T00:00:00Z`);
	return Array.from({ length: WINDOW_WEEKS }, (_, i) =>
		new Date(last - (WINDOW_WEEKS - 1 - i) * 7 * DAY_MS)
			.toISOString()
			.slice(0, 10),
	);
}

/**
 * An instant no later than local midnight on `week` in any zone, for the
 * query's lower bound. UTC+14 is the furthest ahead a zone runs. The caller
 * drops whatever weekOf places before the window, so reading a few hours
 * early costs rows, never correctness.
 */
export function readFrom(week: string): string {
	return new Date(
		Date.parse(`${week}T00:00:00Z`) - 14 * 3_600_000,
	).toISOString();
}
