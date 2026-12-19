import type { PluginWeek } from "../api/pluginsApi";
import type { LoopWeek, ToolsReport } from "../api/toolsApi";
import { PERIOD_WEEKS, percent, type Trend, trendOf } from "./pluginTrend";
import { plural } from "./sessionRollup";
import { MIN_CALLS, toolRows } from "./toolReport";

// Are repeated-failure loops getting more or less common (ONL-377)? Weeks of
// loops read as a plugin's weeks, so trendOf's thresholds, weeklyRates and
// FailureRateChart apply unchanged: a "failed" session is one that looped.

export function loopWeeks(loops: LoopWeek[]): PluginWeek[] {
	return loops.map((week) => ({
		week_start: week.week_start,
		sessions: week.sessions,
		failed_sessions: week.looped,
	}));
}

export function loopTrend(loops: LoopWeek[]): Trend {
	return trendOf(loopWeeks(loops));
}

/** The loop chart's line, in counts, as detailFinding is. */
export function loopFinding(trend: Trend): string {
	const { current, previous } = trend;
	if (current.sessions === 0) {
		return `No session with tool data in the last ${
			previous.sessions === 0 ? 2 * PERIOD_WEEKS : PERIOD_WEEKS
		} weeks.`;
	}
	const now = `Loops in ${current.failed} of ${plural(current.sessions, "session")} over the last ${PERIOD_WEEKS} weeks`;
	if (trend.thin) return `${now}. Too few sessions to call a trend.`;
	const was = `${previous.failed} of ${previous.sessions}`;
	if (trend.direction === "worse") return `${now}, up from ${was}.`;
	if (trend.direction === "better") return `${now}, down from ${was}.`;
	return `${now}, about the same as the ${was} before.`;
}

/** The lead's loop clause, or null when the trend is too thin to call. */
function loopClause(trend: Trend): string | null {
	if (trend.thin) return null;
	const { current, previous } = trend;
	const now = `${current.failed} of ${current.sessions}`;
	const was = `${previous.failed} of ${plural(previous.sessions, "session")}`;
	if (trend.direction === "worse") return `loops rose from ${was} to ${now}`;
	if (trend.direction === "better") return `loops fell from ${was} to ${now}`;
	return `loops held at about ${now} sessions`;
}

/**
 * The By tool page's opening line: the named tool with the most failures,
 * among those with enough calls for a rate, and where loops are heading.
 */
export function toolsLead(report: ToolsReport): string {
	const worst = toolRows(report).find(
		(row) => row.tool !== "(other)" && row.calls >= MIN_CALLS && row.failed > 0,
	);
	const tools = worst
		? `${worst.label} failed ${worst.failed.toLocaleString()} of ${worst.calls.toLocaleString()} calls (${percent(worst.failed / worst.calls)}) over the last ${report.days} days`
		: `No tool call failed over the last ${report.days} days`;
	const loops = loopClause(loopTrend(report.loops));
	return loops ? `${tools}, and ${loops}.` : `${tools}.`;
}
