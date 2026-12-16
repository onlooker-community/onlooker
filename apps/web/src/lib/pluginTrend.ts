/**
 * Is a plugin getting better or worse (ONL-327)? The API sends weekly counts;
 * every rate, direction and sentence the plugin pages show is made here.
 *
 * Pure, so the thresholds below are pinned by tests rather than by eye.
 */

import { PERIOD_WEEKS } from "@onlooker/plugin-health";
import type { PluginHealth, PluginWeek } from "../api/pluginsApi";
import { plural } from "./sessionRollup";

/**
 * The recent period, and the one it's compared with, in weeks. Shared with
 * run times (ONL-368), so slow and failing are judged over the same weeks.
 */
export { PERIOD_WEEKS };
/** Below this many sessions in either period, no direction is claimed. */
export const MIN_SESSIONS = 5;
/** A change smaller than this, in percentage points, is flat. */
export const FLAT_POINTS = 5;

export interface Period {
	sessions: number;
	failed: number;
	rate: number | null;
}

export interface Trend {
	current: Period;
	previous: Period;
	direction: "worse" | "better" | "flat";
	/**
	 * Flat for want of evidence rather than because nothing changed. The page
	 * says "too few sessions to call" instead of "flat".
	 */
	thin: boolean;
}

export interface RankedPlugin extends PluginHealth {
	trend: Trend;
}

/** The browser's own zone, which the API buckets weeks in. */
export function readerTimeZone(): string {
	return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** Null for a week the plugin didn't run: "never ran" isn't "never failed". */
export function weeklyRates(weeks: PluginWeek[]): (number | null)[] {
	return weeks.map((w) =>
		w.sessions === 0 ? null : w.failed_sessions / w.sessions,
	);
}

/** Summed before dividing, so a one-session week can't swing the period. */
function period(weeks: PluginWeek[]): Period {
	const sessions = weeks.reduce((sum, w) => sum + w.sessions, 0);
	const failed = weeks.reduce((sum, w) => sum + w.failed_sessions, 0);
	return { sessions, failed, rate: sessions === 0 ? null : failed / sessions };
}

export function trendOf(weeks: PluginWeek[]): Trend {
	const current = period(weeks.slice(-PERIOD_WEEKS));
	const previous = period(weeks.slice(-2 * PERIOD_WEEKS, -PERIOD_WEEKS));
	if (
		current.rate === null ||
		previous.rate === null ||
		current.sessions < MIN_SESSIONS ||
		previous.sessions < MIN_SESSIONS
	) {
		return { current, previous, direction: "flat", thin: true };
	}
	// Rounded to six places before comparing: 0.15 - 0.10 is 4.999999999999999 in
	// binary floating point, so an exact five-point change would read as flat.
	const points = Math.round((current.rate - previous.rate) * 1e8) / 1e6;
	const direction =
		Math.abs(points) < FLAT_POINTS ? "flat" : points > 0 ? "worse" : "better";
	return { current, previous, direction, thin: false };
}

const ORDER: Record<Trend["direction"], number> = {
	worse: 0,
	flat: 1,
	better: 2,
};

/** Worse first, then flat, then better; highest current rate first within each. */
export function rankPlugins(plugins: PluginHealth[]): RankedPlugin[] {
	return plugins
		.map((plugin) => ({ ...plugin, trend: trendOf(plugin.weeks) }))
		.sort(
			(a, b) =>
				ORDER[a.trend.direction] - ORDER[b.trend.direction] ||
				(b.trend.current.rate ?? -1) - (a.trend.current.rate ?? -1) ||
				a.name.localeCompare(b.name),
		);
}

export function percent(rate: number): string {
	return `${Math.round(rate * 100)}%`;
}

/** The Plugins page's opening line: what got worse, if anything. */
export function overviewFinding(ranked: RankedPlugin[]): string {
	if (ranked.length === 0) return "No plugin events in the last 12 weeks.";
	const worse = ranked.filter((p) => p.trend.direction === "worse");
	if (worse.length === 0) {
		return `No plugin's failure rate rose over the last ${PERIOD_WEEKS} weeks.`;
	}
	const [first, ...rest] = worse;
	// Not thin, so both rates are numbers.
	const lead = `${first.name}'s failure rate rose from ${percent(first.trend.previous.rate ?? 0)} to ${percent(first.trend.current.rate ?? 0)} over the last ${PERIOD_WEEKS} weeks.`;
	return rest.length === 0
		? `${lead} Nothing else got worse.`
		: `${lead} ${rest.length} more ${rest.length === 1 ? "plugin" : "plugins"} got worse too.`;
}

/** A plugin page's opening line, in counts rather than percentages. */
export function detailFinding(trend: Trend): string {
	const { current, previous } = trend;
	if (current.sessions === 0) {
		return previous.sessions === 0
			? `No session ran it in the last ${2 * PERIOD_WEEKS} weeks.`
			: `Hasn't run in the last ${PERIOD_WEEKS} weeks.`;
	}
	const now = `Failed in ${current.failed} of ${plural(current.sessions, "session")} over the last ${PERIOD_WEEKS} weeks`;
	if (trend.thin) return `${now}. Too few sessions to call a trend.`;
	const was = `${previous.failed} of ${previous.sessions}`;
	if (trend.direction === "worse") return `${now}, up from ${was}.`;
	if (trend.direction === "better") return `${now}, down from ${was}.`;
	return `${now}, about the same as the ${was} before.`;
}
