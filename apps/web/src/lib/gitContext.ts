import type { TimelineBranch } from "../api/projectsApi";
import type { BranchState, BranchStatusView } from "../api/sessionsApi";
import { formatDurationMs, plural } from "./sessionRollup";

// Words and marks for git context (ONL-360), apart from the pages so each
// rule is tested once. Nothing here invents a number: a null count stays out
// of every sentence rather than reading as 0.

/** How long an open branch may go without a session before it's called out. */
export const STALE_DAYS = 10;

/** "3h 20m" from whole minutes, or "<1m". */
export function minutesText(minutes: number): string {
	return formatDurationMs(minutes * 60_000);
}

/** "Fri 20 Nov", in the reader's zone. */
export function dayLabel(iso: string, tz: string): string {
	return new Date(iso).toLocaleDateString("en-GB", {
		weekday: "short",
		day: "numeric",
		month: "short",
		timeZone: tz,
	});
}

/** "Week of 16 November", from the Monday the API names ("2026-11-16"). */
export function weekHeading(monday: string): string {
	const day = new Date(`${monday}T00:00:00.000Z`).toLocaleDateString("en-GB", {
		day: "numeric",
		month: "long",
		timeZone: "UTC",
	});
	return `Week of ${day}`;
}

/** A status plate: a glyph on a fill, and the badge's words. */
export interface StatusMark {
	glyph: string;
	/** A plate token, or null for the outlined plate unknown gets. */
	fill: string | null;
	label: string;
}

/**
 * One mark per state, each told apart by its glyph and words as well as its
 * fill. Unknown is outlined rather than filled: it is the absence of a
 * verdict, and must not read as open.
 */
export const STATUS_MARKS: Record<
	Exclude<BranchState, "default">,
	StatusMark
> = {
	merged: { glyph: "✓", fill: "var(--plate-teal)", label: "Merged" },
	open: { glyph: "…", fill: "var(--plate-gold)", label: "Open" },
	deleted: {
		glyph: "−",
		fill: "var(--plate-red)",
		label: "Deleted, not found on main",
	},
	unknown: { glyph: "?", fill: null, label: "Unknown" },
};

/** The default branch never gets a badge; anything else reads as itself. */
export function markOf(state: BranchState): StatusMark {
	return STATUS_MARKS[state === "default" ? "unknown" : state];
}

/** "Merged Fri 20 Nov", or the state's own words. */
export function badgeText(status: BranchStatusView, tz: string): string {
	const mark = markOf(status.state);
	return status.state === "merged" && status.merged_at
		? `${mark.label} ${dayLabel(status.merged_at, tz)}`
		: mark.label;
}

/**
 * "5 sessions, 12 commits, 3h 20m with an agent." The commits clause is left
 * out when nothing could count them.
 */
export function countsSentence(
	sessions: number,
	commits: number | null,
	minutes: number,
): string {
	const parts = [plural(sessions, "session")];
	if (commits !== null) parts.push(plural(commits, "commit"));
	parts.push(`${minutesText(minutes)} with an agent`);
	return `${parts.join(", ")}.`;
}

/** An open branch whose newest session is STALE_DAYS or more old. */
export function isStale(branch: TimelineBranch, now: Date): boolean {
	return (
		branch.state === "open" &&
		now.getTime() - Date.parse(branch.last_at) >= STALE_DAYS * 86_400_000
	);
}

/** "last session Tue 10 Nov" for an open or unknown branch, else its day. */
export function branchDate(branch: TimelineBranch, tz: string): string {
	if (branch.state === "merged" && branch.merged_at) {
		return dayLabel(branch.merged_at, tz);
	}
	return `last session ${dayLabel(branch.last_at, tz)}`;
}

/** "Last 30 days" for the period select. */
export function periodLabel(days: number): string {
	return `Last ${days} days`;
}
