/**
 * How long a plugin's runs take, in words (ONL-368). The API sends weekly
 * bucket counts; @onlooker/plugin-health estimates and judges them; this
 * words what it found for the plugin pages.
 *
 * Slow and failing are kept apart. The failure trend is pluginTrend's,
 * unchanged, and a speed verdict never stands in for it.
 *
 * Pure, so the sentences are pinned by tests rather than by eye.
 */

import {
	MIN_RUNS,
	type Period,
	periodOf,
	periodsOf,
	SLOWER_FACTOR,
	SLOWER_MIN_SECONDS,
	type Speed,
	speedOf,
	type Verdict,
	verdictOf,
} from "@onlooker/plugin-health";
import type { MachineTiming, TimingWeek } from "../api/pluginsApi";
import {
	detailFinding,
	overviewFinding,
	PERIOD_WEEKS,
	type RankedPlugin,
	type Trend,
} from "./pluginTrend";
import { plural } from "./sessionRollup";

/**
 * One duration as the pages show it: 0.08s, 0.4s, 6.4s, 31s, 1m 24s.
 * Rounded at each step first, so 9.96s reads 10s rather than 10.0s.
 */
export function formatDuration(ms: number): string {
	const seconds = ms / 1000;
	// Below what one decimal can show without reading 0.1s or 0.0s.
	if (seconds < 0.095) {
		return `${(Math.round(seconds * 100) / 100).toFixed(2)}s`;
	}
	const tenths = Math.round(seconds * 10) / 10;
	if (tenths < 10) return `${tenths.toFixed(1)}s`;
	const whole = Math.round(seconds);
	if (whole < 60) return `${whole}s`;
	const minutes = Math.floor(whole / 60);
	const rest = whole % 60;
	return rest === 0 ? `${minutes}m` : `${minutes}m ${rest}s`;
}

/** A typical run, or a dash when there isn't one: never 0s. */
export function durationOrDash(ms: number | null): string {
	return ms === null ? "—" : formatDuration(ms);
}

export interface SpeedSummary {
	current: Period;
	previous: Period;
	speed: Speed;
}

/**
 * The two periods and which way the typical run moved, or null with no
 * timing. Absent reads as null too: an API older than ONL-368 sends no field.
 */
export function speedSummary(
	weeks: TimingWeek[] | null | undefined,
): SpeedSummary | null {
	if (weeks == null) return null;
	const { current, previous } = periodsOf(weeks);
	return { current, previous, speed: speedOf(current.period, previous.period) };
}

/**
 * Slow and failing side by side. A plugin with no timing still gets its
 * failure verdict, and one whose failure trend is too thin to call, with no
 * timing to go on either, gets "too few".
 */
export function speedVerdict(plugin: RankedPlugin): Verdict {
	const summary = speedSummary(plugin.timing);
	const speed = summary?.speed ?? (plugin.trend.thin ? "thin" : null);
	return verdictOf(speed, plugin.trend.direction === "worse");
}

export const VERDICT_LABELS: Record<Verdict, string> = {
	both: "Slower and failing more",
	slower: "Getting slower",
	failing: "Failing more",
	fine: "Fine",
	thin: "Too few runs to say",
};

const ORDER: Record<Verdict, number> = {
	both: 0,
	slower: 1,
	failing: 2,
	fine: 3,
	thin: 4,
};

/** The rows that need a look first, in pluginTrend's order within each verdict. */
export function byVerdict(ranked: RankedPlugin[]): RankedPlugin[] {
	return ranked
		.map((plugin, index) => ({ plugin, index, verdict: speedVerdict(plugin) }))
		.sort((a, b) => ORDER[a.verdict] - ORDER[b.verdict] || a.index - b.index)
		.map(({ plugin }) => plugin);
}

/**
 * The Plugins page's opening line: the plugin getting slower, then
 * pluginTrend's own sentence about failures. One getting slower without
 * failing comes first, since nothing else would say so; one that is also
 * failing more is still named, or the failure sentence would be all its row's
 * verdict gets.
 */
export function overviewLead(ranked: RankedPlugin[]): string {
	const failing = overviewFinding(ranked);
	const slower = [
		...ranked.filter((p) => speedVerdict(p) === "slower"),
		...ranked.filter((p) => speedVerdict(p) === "both"),
	];
	if (slower.length === 0) return failing;
	const [first, ...rest] = slower;
	const summary = speedSummary(first.timing);
	// Slower, so both medians are numbers.
	const was = formatDuration(summary?.previous.period.median_ms ?? 0);
	const now = formatDuration(summary?.current.period.median_ms ?? 0);
	const how =
		speedVerdict(first) === "both"
			? "as well as failing more"
			: "without failing";
	const lead = `${first.name} is getting slower ${how}: its typical run went from ${was} to ${now}.`;
	const more =
		rest.length === 0
			? ""
			: ` ${rest.length} more ${rest.length === 1 ? "plugin" : "plugins"} got slower too.`;
	return `${lead}${more} ${failing}`;
}

/** How many times as long, in words. */
function factorWords(factor: number): string {
	return factor === 2 ? "twice" : `${factor} times`;
}

/** The caption under the Plugins table, from the constants that decide it. */
export function speedCaption(): string {
	return [
		`The last ${PERIOD_WEEKS} weeks, compared with the ${PERIOD_WEEKS} before.`,
		"A typical run is the median, and slowest typical is the time 19 in 20 runs beat.",
		`A plugin is slower when its typical run is at least ${factorWords(SLOWER_FACTOR)} what it was and at least ${plural(SLOWER_MIN_SECONDS, "second")} longer.`,
		`Fewer than ${MIN_RUNS} runs in a period is too few to say.`,
	].join(" ");
}

/** The "Compared with before" cell. */
export function compared(summary: SpeedSummary | null): string {
	if (summary === null || summary.current.period.median_ms === null) {
		return "—";
	}
	const was = summary.previous.period.median_ms;
	if (was === null) return "Too few runs before";
	if (summary.speed === "slower") return `Up from ${formatDuration(was)}`;
	if (summary.speed === "faster") return `Down from ${formatDuration(was)}`;
	return `Same as before, ${formatDuration(was)}`;
}

/** "none of 31 sessions", "4 of 31 sessions". */
function failedIn(trend: Trend): string {
	const { failed, sessions } = trend.current;
	const of = plural(sessions, "session");
	return failed === 0 ? `none of ${of}` : `${failed} of ${of}`;
}

/**
 * A plugin page's opening line. Slower or faster only when the rule holds;
 * otherwise the failure finding as it always was, and what the typical run
 * is, or that there are too few runs to say.
 */
export function detailLead(
	name: string,
	trend: Trend,
	summary: SpeedSummary | null,
): string {
	const failure = detailFinding(trend);
	if (summary === null) return failure;
	const was = summary.previous.period.median_ms;
	const now = summary.current.period.median_ms;
	const moved = `Its typical run went from ${durationOrDash(was)} to ${durationOrDash(now)} over the last ${PERIOD_WEEKS} weeks`;
	const worse = trend.direction === "worse";

	if (summary.speed === "slower" && worse) {
		return `${name} is getting slower and failing more. ${moved}. ${failure}`;
	}
	if (summary.speed === "slower") {
		return `${name} is getting slower, not failing. ${moved}, and it failed in ${failedIn(trend)}.`;
	}
	if (summary.speed === "faster") {
		return `${name} is getting faster. ${moved}. ${failure}`;
	}
	if (summary.speed === "thin") {
		return `${failure} Too few runs to say whether it got slower.`;
	}
	return `${failure} Its typical run, ${durationOrDash(now)}, is about what it was.`;
}

/** What a run is and where the number comes from, for the plugin page. */
export function runExplainer(name: string, summary: SpeedSummary): string {
	return [
		"A typical run is the median. Slowest typical is the time 19 in 20 runs beat.",
		`A run is one time ${name} did its work and reported how long it took, measured on your machine.`,
		"Runs it skipped aren't counted, and neither are runs that failed, which don't report a time.",
		`Durations come from the runs this plugin reported, ${summary.current.bucketed.runs} in the last ${PERIOD_WEEKS} weeks.`,
	].join(" ");
}

function weekLabel(weekStart: string): string {
	// A local date, not an instant, as FailureRateChart reads it.
	return new Date(`${weekStart}T00:00:00`).toLocaleDateString(undefined, {
		day: "numeric",
		month: "short",
	});
}

/** The twelve-week chart's text alternative, naming every week. */
export function weeksAlt(weeks: TimingWeek[]): string {
	const each = weeks.map((week) => {
		const label = weekLabel(week.week_start);
		if (week.runs === 0) return `${label}: no runs`;
		const { median_ms, p95_ms } = periodOf(week);
		if (median_ms === null) return `${label}: too few runs`;
		return `${label}: ${formatDuration(median_ms)}, slowest typical ${durationOrDash(p95_ms)}`;
	});
	return `Typical run by week, from ${weekLabel(weeks[0]?.week_start ?? "")}: ${each.join("; ")}.`;
}

/** Runs over 15 seconds now and before, for "How long runs take". */
export function longRunsCaption(summary: SpeedSummary): string {
	const share = (n: number, of: number) =>
		of === 0 ? "" : ` (${Math.round((n / of) * 100)}%)`;
	const now = summary.current;
	const was = summary.previous;
	return `Runs over 15 seconds: ${now.period.over_15s} of ${now.bucketed.runs}${share(now.period.over_15s, now.bucketed.runs)} in the last ${PERIOD_WEEKS} weeks, against ${was.period.over_15s} of ${was.bucketed.runs}${share(was.period.over_15s, was.bucketed.runs)} in the ${PERIOD_WEEKS} before.`;
}

/**
 * The sentence under "Where it is slow" when the machines can't separate a
 * version from a machine: more than one machine, each on one version, all
 * different.
 */
export function machinesNote(machines: MachineTiming[]): string | null {
	if (machines.length < 2) return null;
	if (!machines.every((m) => m.versions.length === 1)) return null;
	const versions = new Set(machines.map((m) => m.versions[0]));
	if (versions.size !== machines.length) return null;
	return "Each machine runs a different version, so version and machine can't be told apart.";
}
