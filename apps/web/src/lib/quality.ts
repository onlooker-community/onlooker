/**
 * How tribunal and assayer judged work, in words (ONL-374). The API sends
 * weekly counts only; @onlooker/plugin-health reads percentiles from the
 * score buckets; this words what they found for the two plugin pages. Every
 * sentence and the four-week period live here, so they can change without an
 * API deploy, as gates.ts's do for the Gates page.
 *
 * Two rules from the design (docs/superpowers/specs/2026-12-17-quality-
 * category-design.md, sections 1 and 9) shape the copy:
 *
 * - assayer's `clean` verdict also covers "only unverified claims", so a clean
 *   audit may have verified nothing. The copy counts claims, never verdicts,
 *   and never calls anything verified. quality.test.ts holds that.
 * - tribunal's Stop gate decides from the judge's own pass and uses the
 *   threshold only as a fallback, so a score over the line isn't always an
 *   accept. Scores and outcomes are worded apart, never one from the other.
 *
 * Pure, so the sentences are pinned by tests rather than by eye.
 */

import {
	PERIOD_WEEKS,
	type QualityCounts,
	type QualityMetric,
	scoreBuckets,
	scorePercentile,
	TRIBUNAL_BLOCK_REASONS,
	TRIBUNAL_OUTCOMES,
} from "@onlooker/plugin-health";
import type { QualityWeek } from "../api/pluginsApi";
import { plural } from "./sessionRollup";

const PERIOD = `in the last ${PERIOD_WEEKS} weeks`;

/**
 * How two weeks' value of a metric combine. Most are counts and add up; the
 * API sends these three as the week's extreme, so adding them would put a
 * 0.75 threshold at 1.5 over two weeks.
 */
const COMBINE: Partial<
	Record<QualityMetric, (a: number, b: number) => number>
> = {
	"tribunal.iterations.max": Math.max,
	"tribunal.threshold.min": Math.min,
	"tribunal.threshold.max": Math.max,
};

/** Two sets of counts as one. A metric neither has stays absent, never 0. */
export function mergeQuality(
	a: QualityCounts,
	b: QualityCounts,
): QualityCounts {
	const merged: QualityCounts = { ...a };
	for (const [name, n] of Object.entries(b) as [QualityMetric, number][]) {
		const was = merged[name];
		const combine = COMBINE[name] ?? ((x: number, y: number) => x + y);
		merged[name] = was === undefined ? n : combine(was, n);
	}
	return merged;
}

export interface PeriodQuality {
	sessions: number;
	counts: QualityCounts;
}

/** The last PERIOD_WEEKS weeks, combined. */
export function periodQuality(weeks: QualityWeek[]): PeriodQuality {
	return weeks.slice(-PERIOD_WEEKS).reduce<PeriodQuality>(
		(total, week) => ({
			sessions: total.sessions + week.sessions,
			counts: mergeQuality(total.counts, week.counts),
		}),
		{ sessions: 0, counts: {} },
	);
}

/** A score to two places: 0.85, the midpoint of the bucket it was read from. */
export function formatScore(score: number): string {
	return score.toFixed(2);
}

export interface ScoreSpread {
	p25: number;
	median: number;
	p75: number;
	/** How many runs had a score in range: the buckets' total. */
	scored: number;
}

/**
 * The 25th, 50th and 75th percentile of these counts' final scores, each at
 * its bucket's midpoint, or null with no scored run. Null rather than zeros:
 * a week nothing was scored in is a gap, not a score of 0.
 */
export function scoreSpread(counts: QualityCounts): ScoreSpread | null {
	const buckets = scoreBuckets(counts);
	const p25 = scorePercentile(buckets, 0.25);
	const median = scorePercentile(buckets, 0.5);
	const p75 = scorePercentile(buckets, 0.75);
	if (p25 === null || median === null || p75 === null) return null;
	const scored = buckets.reduce((sum, n) => sum + n, 0);
	return { p25, median, p75, scored };
}

/**
 * The gate threshold the runs used, as scores, or null when none carried
 * one. Stored in thousandths, so 750 is 0.75.
 */
export function thresholdOf(
	counts: QualityCounts,
): { min: number; max: number } | null {
	const min = counts["tribunal.threshold.min"];
	const max = counts["tribunal.threshold.max"];
	if (min === undefined || max === undefined) return null;
	return { min: min / 1000, max: max / 1000 };
}

function thresholdWords(threshold: { min: number; max: number }): string {
	return threshold.min === threshold.max
		? formatScore(threshold.min)
		: `${formatScore(threshold.min)} to ${formatScore(threshold.max)}`;
}

const n = (counts: QualityCounts, metric: QualityMetric) => counts[metric] ?? 0;

/** tribunal's completions by outcome, and how many there were. */
export function tribunalRuns(counts: QualityCounts) {
	const by = Object.fromEntries(
		TRIBUNAL_OUTCOMES.map((outcome) => [
			outcome,
			n(counts, `tribunal.run.${outcome}`),
		]),
	) as Record<(typeof TRIBUNAL_OUTCOMES)[number], number>;
	const other = n(counts, "tribunal.run.other");
	const total = Object.values(by).reduce((sum, k) => sum + k, 0) + other;
	return { ...by, other, total };
}

/**
 * "Accepted 9 of 12 runs · 2 rejected · 1 ran out of iterations". Rejected
 * and out of iterations always, since each comes from one of tribunal's two
 * emitters; aborted and other only when there were some.
 */
export function tribunalCountsLine(counts: QualityCounts): string {
	const runs = tribunalRuns(counts);
	if (runs.total === 0) return "No runs";
	const parts = [
		`Accepted ${runs.accepted} of ${plural(runs.total, "run")}`,
		`${runs.rejected} rejected`,
		`${runs.exhausted_iterations} ran out of iterations`,
	];
	if (runs.aborted > 0) parts.push(`${runs.aborted} aborted`);
	if (runs.other > 0) parts.push(plural(runs.other, "other outcome"));
	return parts.join(" · ");
}

/** Why the gate sent a stop back, in words, in tribunal-gate.sh's order. */
const BLOCK_REASON: Record<
	(typeof TRIBUNAL_BLOCK_REASONS)[number] | "other",
	string
> = {
	low_score: "a low score",
	meta_override: "a meta-judge override",
	bias_detected: "detected bias",
	dissent_unresolved: "unresolved dissent",
	criterion_floor: "a criterion under its floor",
	other: "another reason",
};

function list(items: string[]): string {
	if (items.length <= 1) return items.join("");
	return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/**
 * "Sent back 3 stops: 2 for a low score and 1 for unresolved dissent.", or
 * null when nothing was. "Sent back" is the Gates page's verb for tribunal.
 */
export function blockedLine(counts: QualityCounts): string | null {
	const reasons = [...TRIBUNAL_BLOCK_REASONS, "other" as const]
		.map((reason) => ({
			reason,
			count: n(counts, `tribunal.blocked.${reason}`),
		}))
		.filter(({ count }) => count > 0);
	if (reasons.length === 0) return null;
	const total = reasons.reduce((sum, { count }) => sum + count, 0);
	const why = reasons.map(
		({ reason, count }) => `${count} for ${BLOCK_REASON[reason]}`,
	);
	return `Sent back ${plural(total, "stop")}: ${list(why)}.`;
}

export interface AssayerClaims {
	total: number;
	corroborated: number;
	contradicted: number;
	unverified: number;
	/** Claims under assayer's confidence floor, skipped before checking. */
	unchecked: number;
	audits: number;
}

export function assayerClaims(counts: QualityCounts): AssayerClaims {
	const total = n(counts, "assayer.claims.total");
	const corroborated = n(counts, "assayer.claims.corroborated");
	const contradicted = n(counts, "assayer.claims.contradicted");
	const unverified = n(counts, "assayer.claims.unverified");
	const audits =
		n(counts, "assayer.audit.clean") +
		n(counts, "assayer.audit.contradictions_found") +
		n(counts, "assayer.audit.nothing_to_verify") +
		n(counts, "assayer.audit.other");
	return {
		total,
		corroborated,
		contradicted,
		unverified,
		// The API refuses counts whose three exceed the total, so never below 0.
		unchecked: Math.max(0, total - corroborated - contradicted - unverified),
		audits,
	};
}

/** "9 of 14 claims corroborated · 1 contradicted · 3 unverified · 1 not checked" */
export function assayerCountsLine(counts: QualityCounts): string {
	const claims = assayerClaims(counts);
	if (claims.total === 0) {
		return claims.audits > 0
			? `No claims in ${plural(claims.audits, "audit")}`
			: "No audits";
	}
	const parts = [
		`${claims.corroborated} of ${plural(claims.total, "claim")} corroborated`,
		`${claims.contradicted} contradicted`,
		`${claims.unverified} unverified`,
	];
	if (claims.unchecked > 0) parts.push(`${claims.unchecked} not checked`);
	return parts.join(" · ");
}

const wasWere = (k: number) => `${k} ${k === 1 ? "was" : "were"}`;

function tribunalLead(counts: QualityCounts): string {
	const runs = tribunalRuns(counts);
	if (runs.total === 0) return `tribunal judged no runs ${PERIOD}.`;
	const accepted = `tribunal accepted ${runs.accepted} of ${plural(runs.total, "run")} ${PERIOD}.`;
	const spread = scoreSpread(counts);
	if (spread === null) return accepted;
	const threshold = thresholdOf(counts);
	const against =
		threshold === null
			? ""
			: threshold.min === threshold.max
				? `, against a threshold of ${formatScore(threshold.min)}`
				: `, against thresholds from ${thresholdWords(threshold)}`;
	return `${accepted} Their median final score was about ${formatScore(spread.median)}${against}.`;
}

function assayerLead(counts: QualityCounts): string {
	const claims = assayerClaims(counts);
	if (claims.total === 0) {
		return claims.audits > 0
			? `assayer audited ${plural(claims.audits, "time")} ${PERIOD} and found no claims to check.`
			: `assayer finished no audits ${PERIOD}.`;
	}
	const unchecked =
		claims.unchecked === 0
			? "every claim was checked"
			: `${claims.unchecked} ${claims.unchecked === 1 ? "wasn't" : "weren't"} checked`;
	return `assayer corroborated ${claims.corroborated} of ${plural(claims.total, "claim")} ${PERIOD}. ${wasWere(claims.contradicted)} contradicted, ${claims.unverified} stayed unverified and ${unchecked}.`;
}

/** The "How it judged" section's opening line, for the last PERIOD_WEEKS weeks. */
export function qualityLead(name: string, weeks: QualityWeek[]): string {
	const { counts } = periodQuality(weeks);
	return name === "assayer" ? assayerLead(counts) : tribunalLead(counts);
}

/**
 * The second half of the section's empty copy. The API sends null both when
 * the switch is off and when it's on with nothing judged in twelve weeks, and
 * the page can't tell which, so it names both rather than guessing.
 */
export function qualityEmpty(name: string): string {
	return name === "assayer"
		? "If it's on, assayer hasn't finished an audit in the last 12 weeks."
		: "If it's on, tribunal hasn't judged a run in the last 12 weeks.";
}

/**
 * The values the CLI couldn't check and dropped (the design's section 3), or
 * null when there were none. tribunal counts single values; assayer drops
 * whole audits.
 */
export function droppedNote(
	name: string,
	counts: QualityCounts,
): string | null {
	if (name === "assayer") {
		const dropped = n(counts, "assayer.dropped");
		if (dropped === 0) return null;
		return `${plural(dropped, "audit")} failed a check on the machine and ${dropped === 1 ? "wasn't" : "weren't"} counted.`;
	}
	const dropped = n(counts, "tribunal.dropped");
	if (dropped === 0) return null;
	return `${plural(dropped, "value")} from tribunal failed a check on the machine and ${dropped === 1 ? "wasn't" : "weren't"} counted.`;
}

/** What the score chart draws, and what it can't say. */
export function scoreExplainer(): string {
	return [
		"The dot is the median final score and the bar the middle half of scored runs, from the 25th to the 75th percentile.",
		"Scores are counted in tenths, so each is approximate to a tenth and placed at the middle of its tenth.",
		"The line is the threshold the runs were judged against, with a band when runs used different ones.",
		"A score over the line isn't always an accept: the judge decides, and the threshold is its fallback.",
	].join(" ");
}

/** One week of the score chart, for its hidden table. */
export function scoreWeekText(counts: QualityCounts): string {
	const spread = scoreSpread(counts);
	if (spread === null) return "No scored runs";
	const parts = [
		`Median about ${formatScore(spread.median)}`,
		`middle half ${formatScore(spread.p25)} to ${formatScore(spread.p75)}`,
	];
	const threshold = thresholdOf(counts);
	if (threshold !== null) parts.push(`threshold ${thresholdWords(threshold)}`);
	parts.push(plural(spread.scored, "scored run"));
	return parts.join(" · ");
}
