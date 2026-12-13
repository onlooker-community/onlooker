import type { Cost, SessionUsage, UsageCounts } from "../api/spendApi";
import { formatUsd } from "./money";

// Reading token counts (ONL-343). Dollars are lib/money.ts's.

const COMPACT = new Intl.NumberFormat("en-US", {
	notation: "compact",
	maximumFractionDigits: 1,
});

/** "18.4M", "920K", "312": a token count at a glance. */
export function formatTokens(tokens: number): string {
	return COMPACT.format(Math.max(0, Math.round(tokens)));
}

export function totalTokens(counts: UsageCounts): number {
	return (
		counts.input +
		counts.cache_write_5m +
		counts.cache_write_1h +
		counts.cache_read +
		counts.output
	);
}

/**
 * A session's cost as one stat, or null with no usage on record, which shows
 * nothing rather than $0. Usage the price table doesn't cover is never priced
 * as something else: all of it unpriced shows its tokens instead, and some of
 * it says the figure leaves it out.
 */
export function sessionCostStat(
	usage: SessionUsage | null | undefined,
	cost: Cost | null | undefined,
): { value: string; label: string } | null {
	// Undefined too: a response from an API older than ONL-343 has neither.
	if (!usage || !cost) return null;
	const keys = Object.keys(usage);
	if (keys.length > 0 && cost.unpriced.length === keys.length) {
		const tokens = Object.values(usage).reduce(
			(sum, counts) => sum + totalTokens(counts),
			0,
		);
		return { value: formatTokens(tokens), label: "tokens, no list price" };
	}
	return {
		value: formatUsd(cost.usd),
		label:
			cost.unpriced.length > 0
				? "estimated cost, priced tokens only"
				: "estimated cost",
	};
}

/**
 * A project's estimated cost as Projects lists it. "—" with no usage on
 * record; "No list price" when none of its usage could be priced; and a note
 * when some of it was left out.
 */
export function projectCost(project: {
	cost: number | null;
	cost_has_unpriced: boolean;
}): { text: string; note: string | null } {
	if (project.cost === null) return { text: "—", note: null };
	if (project.cost === 0 && project.cost_has_unpriced) {
		return { text: "No list price", note: null };
	}
	return {
		text: formatUsd(project.cost),
		note: project.cost_has_unpriced
			? "Some usage has no list price and is left out."
			: null,
	};
}

/**
 * The share of input read from cache: cache reads over everything sent as
 * input, whether fresh, written to cache or read from it. Null with no input,
 * where a share would be 0/0.
 */
export function cacheShare(counts: UsageCounts): number | null {
	const input =
		counts.input +
		counts.cache_write_5m +
		counts.cache_write_1h +
		counts.cache_read;
	return input === 0 ? null : counts.cache_read / input;
}

/** "61%", and "<1%" for a share that isn't nothing but rounds to it. */
export function formatShare(share: number): string {
	if (share > 0 && share < 0.005) return "<1%";
	return `${Math.round(share * 100)}%`;
}

/**
 * A date the API already counted in the reader's zone, "2026-12-09", as a
 * calendar date: read at UTC midnight and written in UTC, so no zone moves it
 * to the day before.
 */
function calendar(date: string, options: Intl.DateTimeFormatOptions): string {
	const at = new Date(`${date}T00:00:00Z`);
	if (Number.isNaN(at.getTime())) return date;
	return at.toLocaleDateString("en-GB", { ...options, timeZone: "UTC" });
}

/** "Wed 9", under a day's bar. */
export function shortDay(date: string): string {
	return calendar(date, { weekday: "short", day: "numeric" });
}

/** "Wednesday 9 December", in a sentence. */
export function longDay(date: string): string {
	return calendar(date, { weekday: "long", day: "numeric", month: "long" });
}

/** "Mon 9 Nov": the reader's own day a session started on. */
export function sessionDay(iso: string): string {
	const at = new Date(iso);
	if (Number.isNaN(at.getTime())) return iso;
	return at.toLocaleDateString("en-GB", {
		weekday: "short",
		day: "numeric",
		month: "short",
	});
}

/** "12 December 2026", for the prices' date. */
export function fullDate(date: string): string {
	return calendar(date, { day: "numeric", month: "long", year: "numeric" });
}

const FAMILY =
	/^claude-(opus|sonnet|haiku|fable)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/;

/**
 * "Opus 5.5" for claude-opus-5-5, "Haiku 4.5" for claude-haiku-4-5-20251001.
 * Any other id is shown as itself, and the CLI's placeholder for a record
 * with no model as words.
 */
export function modelName(model: string): string {
	if (model === "unknown") return "Unknown model";
	const match = FAMILY.exec(model);
	if (!match) return model;
	const [, family, major, minor] = match;
	const name = family.charAt(0).toUpperCase() + family.slice(1);
	return minor === undefined ? `${name} ${major}` : `${name} ${major}.${minor}`;
}
