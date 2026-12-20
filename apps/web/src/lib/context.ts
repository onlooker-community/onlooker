import {
	CONTEXT_BUCKET_UPPER,
	RATIO_UPPER,
	type SessionContext,
} from "@onlooker/plugin-health";
import type { ContextReport } from "../api/contextApi";
import { formatDuration } from "./pluginSpeed";
import { plural } from "./sessionRollup";
import { formatShare, formatTokens } from "./spend";

// Reading how full a session's context got (ONL-380): the sentences and
// labels for the session page and Sessions › Context. The API sends sums and
// buckets; nothing here estimates a number the machine didn't count.
// See docs/superpowers/specs/2026-12-20-local-data-categories-design.md.

/** One label per context bucket: "Under 50K", "50K–100K", …, "800K or more". */
export function contextBucketLabels(): string[] {
	const edges = CONTEXT_BUCKET_UPPER.map(formatTokens);
	return [
		`Under ${edges[0]}`,
		...edges.slice(1).map((upper, i) => `${edges[i]}–${upper}`),
		`${edges[edges.length - 1]} or more`,
	];
}

/** One label per ratio bucket: "Under 0.5%", …, "5% or more". */
export function ratioBucketLabels(): string[] {
	const pct = (r: number) => `${r * 100}%`;
	return [
		`Under ${pct(RATIO_UPPER[0])}`,
		...RATIO_UPPER.slice(1).map(
			(upper, i) => `${pct(RATIO_UPPER[i])}–${pct(upper)}`,
		),
		`${pct(RATIO_UPPER[RATIO_UPPER.length - 1])} or more`,
	];
}

/** What a compaction kept, post over pre, or null without both sizes. */
export function keptOf(pre: number | null, post: number | null): number | null {
	return pre === null || post === null || pre <= 0 ? null : post / pre;
}

/** The middle value of `values`, by nearest rank, or null with none. */
function median(values: number[]): number | null {
	if (values.length === 0) return null;
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.ceil(sorted.length / 2) - 1];
}

/**
 * The session page's sentence, e.g. "Context peaked at 412.3K tokens. It
 * compacted 3 times, first after 14 prompts, and kept a median 1% each time."
 */
export function sessionContextLine(context: SessionContext): string {
	const peak = `Context peaked at ${formatTokens(context.peak_tokens)} tokens`;
	if (context.compactions_total === 0) {
		return `${peak} over ${plural(context.requests, "request")}, and it never compacted.`;
	}
	const times =
		context.compactions_total === 1
			? "once"
			: `${context.compactions_total} times`;
	const first =
		context.prompts_before_first_compaction === null
			? ""
			: `, ${context.compactions_total === 1 ? "" : "first "}after ${plural(context.prompts_before_first_compaction, "prompt")}`;
	const kept = median(
		context.compactions
			.map((c) => keptOf(c.pre_tokens, c.post_tokens))
			.filter((k): k is number => k !== null),
	);
	const keptClause =
		kept === null
			? ""
			: context.compactions_total === 1
				? `, and kept ${formatShare(kept)} of it`
				: `, and kept a median ${formatShare(kept)} each time`;
	return `${peak}. It compacted ${times}${first}${keptClause}.`;
}

/** The first bucket by which a share `p` of what was counted is reached. */
function bucketAt(buckets: number[], p: number): number | null {
	const total = buckets.reduce((a, b) => a + b, 0);
	if (total === 0) return null;
	let seen = 0;
	for (const [i, n] of buckets.entries()) {
		seen += n;
		if (seen >= p * total) return i;
	}
	return buckets.length - 1;
}

/**
 * Sessions › Context's lead: where the typical session's context peaked, and
 * how many sessions compacted, after how many prompts. Only drawn when at
 * least one session has context on record.
 */
export function contextLead(report: ContextReport): string {
	const middle = bucketAt(report.peak_buckets, 0.5) ?? 0;
	const band = contextBucketLabels()[middle];
	const peaked = `The typical session's context peaked ${
		middle === 0
			? `under ${formatTokens(CONTEXT_BUCKET_UPPER[0])}`
			: middle === CONTEXT_BUCKET_UPPER.length
				? `at ${band}`
				: `between ${band.replace("–", " and ")}`
	} tokens`;
	const of = `${report.compacted_sessions} of ${plural(report.sessions_with_context, "session")}`;
	const compacted =
		report.compacted_sessions === 0
			? `none of ${plural(report.sessions_with_context, "session")} compacted`
			: report.prompts_before_first === null
				? `${of} compacted`
				: `${of} compacted, the median after ${plural(report.prompts_before_first.median, "prompt")}`;
	return `${peaked}, and ${compacted}.`;
}

/**
 * The compactions panel's caption: the band the median compaction's kept
 * share falls in, and how long the median took. Null when no compaction is
 * on record.
 */
export function compactionCaption(report: ContextReport): string | null {
	const { compactions } = report;
	if (compactions.total === 0) return null;
	const middle = bucketAt(compactions.ratio_buckets, 0.5);
	const kept =
		middle === null
			? null
			: `The median compaction kept ${ratioBucketLabels()[middle].replace("Under", "under")} of the context`;
	const took =
		compactions.duration_ms === null
			? null
			: `${kept === null ? "The median compaction" : "it"} took ${formatDuration(compactions.duration_ms.median)}`;
	const sentence = [kept, took].filter((p) => p !== null).join(", and ");
	const unknown =
		compactions.ratio_unknown === 0
			? null
			: `${plural(compactions.ratio_unknown, "compaction")} had no size on record, so no share.`;
	return [sentence && `${sentence}.`, unknown].filter(Boolean).join(" ");
}

/** What one compaction kept, "1%", or a dash without both sizes. */
export function keptLabel(pre: number | null, post: number | null): string {
	const kept = keptOf(pre, post);
	return kept === null ? "–" : formatShare(kept);
}
