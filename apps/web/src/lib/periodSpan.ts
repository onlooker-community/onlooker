/**
 * Where a session's time falls in a period, shared by the Sessions page's By
 * time and By starter views (ONL-332, ONL-364).
 *
 * A period ends now and starts at local midnight on its oldest day, in the
 * reader's own zone. A session's time inside it runs from whichever is later,
 * its start or the period's, to whichever is earlier, its end or now. So a
 * session that began before the period counts only from that midnight, and
 * one still running counts up to now.
 */

import type { SessionSummary } from "../api/sessionsApi";

/** Local midnight at the start of the oldest day in a period ending today. */
export function periodStart(now: Date, days: number): Date {
	return new Date(now.getFullYear(), now.getMonth(), now.getDate() - days + 1);
}

/**
 * A session's time inside [from, to] in epoch ms, or null when it has none
 * there: it ended before the period, starts after it, or its timestamps
 * don't parse.
 */
export function spanInPeriod(
	session: Pick<SessionSummary, "started_at" | "ended_at">,
	from: number,
	to: number,
): [number, number] | null {
	const begin = Math.max(new Date(session.started_at).getTime(), from);
	const end = Math.min(
		session.ended_at ? new Date(session.ended_at).getTime() : to,
		to,
	);
	return Number.isFinite(begin) && Number.isFinite(end) && end > begin
		? [begin, end]
		: null;
}
