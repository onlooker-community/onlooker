/**
 * The reader's sessions back to the start of a period, for the Sessions
 * page's By time and By starter views (ONL-332, ONL-364). Moved here from
 * SessionsTimePage so both read the same sessions the same way.
 */

import { listSessions, type SessionSummary } from "../api/sessionsApi";
import { describeError } from "./apiErrors";

/** As many as the API returns in one page. */
const PAGE_SIZE = 200;

/**
 * Where the walk back stops, finished or not: 2,000 sessions. Past it the
 * page says "the most recent N" instead of claiming the whole period.
 */
const MAX_PAGES = 10;

export interface LoadedPeriod {
	sessions: SessionSummary[];
	/** False when the walk stopped before the period's start. */
	complete: boolean;
	/** Why it stopped early, when a later page failed. */
	olderError: string | null;
}

/**
 * Pages back through the reader's sessions, newest first, until one started
 * before the period did. That session and the rest of its page are kept: one
 * that began yesterday at 11 pm still ran into today.
 */
export async function loadPeriod(cutoff: number): Promise<LoadedPeriod> {
	const sessions: SessionSummary[] = [];
	let cursor: string | null = null;
	for (let page = 0; page < MAX_PAGES; page++) {
		let result: Awaited<ReturnType<typeof listSessions>>;
		try {
			result = await listSessions({
				limit: PAGE_SIZE,
				...(cursor ? { cursor } : {}),
			});
		} catch (error) {
			// The first page failing is the page failing. A later one costs only
			// the older sessions, and the wording says so.
			if (page === 0) throw error;
			return {
				sessions,
				complete: false,
				olderError: describeError(error, "Could not load older sessions."),
			};
		}
		sessions.push(...result.sessions);
		const oldest = result.sessions[result.sessions.length - 1];
		if (
			!result.has_more ||
			!oldest ||
			new Date(oldest.started_at).getTime() < cutoff
		) {
			return { sessions, complete: true, olderError: null };
		}
		cursor = result.cursor;
	}
	return { sessions, complete: false, olderError: null };
}
