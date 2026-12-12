/**
 * "2 hours ago", for a page that wants to say how long it has been rather
 * than which date it was. English and hand-rolled rather than
 * Intl.RelativeTimeFormat, because every sentence around it is English and the
 * Intl output would make an assertion about it depend on the runner's locale -
 * the reason When renders a <time> as well.
 *
 * A time in the future reads "just now": the likeliest cause is a machine
 * whose clock runs a little ahead, and the thing has already happened.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function ago(n: number, unit: string): string {
	return `${n} ${unit}${n === 1 ? "" : "s"} ago`;
}

export function relativeTime(iso: string, now: Date): string {
	const at = new Date(iso).getTime();
	if (Number.isNaN(at)) return "";
	const ms = now.getTime() - at;
	if (ms < MINUTE) return "just now";
	if (ms < HOUR) return ago(Math.floor(ms / MINUTE), "minute");
	if (ms < DAY) return ago(Math.floor(ms / HOUR), "hour");
	const days = Math.floor(ms / DAY);
	if (days === 1) return "yesterday";
	if (days < 30) return ago(days, "day");
	const months = Math.floor(days / 30);
	// Twelve 30-day months is 360 days, so "12 months ago" would show for the
	// five days before a year. Those read as a year.
	if (months < 12) return ago(months, "month");
	return ago(Math.max(1, Math.floor(days / 365)), "year");
}
