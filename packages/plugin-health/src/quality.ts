/**
 * How tribunal and assayer judged work (ONL-374): the closed vocabulary of
 * the opt-in quality category, and the rules every stored value obeys.
 *
 * Shared by apps/api, which validates and sums these counts, and apps/web,
 * which reads medians from the score buckets, so the two can't disagree about
 * a name or a bucket. The CLI keeps its own copy of QUALITY_METRICS in
 * apps/cli/src/quality.ts; scripts/source-guards.test.sh keeps the two equal.
 *
 * Every name is a fixed string and every value a positive integer: scores
 * are counted in tenths and thresholds in thousandths. Nothing here can carry
 * free text or an identifier.
 *
 * echo is left out: nothing has emitted echo.suite.complete since its stop
 * gate was retired (ecosystem ADR-005). Reviving it means adding its names
 * here and in the CLI, not a migration.
 *
 * See docs/superpowers/specs/2026-12-17-quality-category-design.md.
 */

/** The plugins this category reports on. */
export const QUALITY_PLUGINS: ReadonlySet<string> = new Set([
	"assayer",
	"tribunal",
]);

/** tribunal.session.complete's outcomes, across both of its emitters. */
export const TRIBUNAL_OUTCOMES = [
	"accepted",
	"rejected",
	"exhausted_iterations",
	"aborted",
] as const;

/** tribunal.gate.blocked's reasons, as tribunal-gate.sh prints them. */
export const TRIBUNAL_BLOCK_REASONS = [
	"low_score",
	"meta_override",
	"bias_detected",
	"dissent_unresolved",
	"criterion_floor",
] as const;

/** assayer.audit.complete's verdicts. `clean` includes "only unverified". */
export const ASSAYER_VERDICTS = [
	"clean",
	"contradictions_found",
	"nothing_to_verify",
] as const;

/** Final scores are counted in tenths: b0 is 0.0..0.1, b9 is 0.9..1.0. */
export const SCORE_BUCKETS = 10;

/**
 * Every metric the category may carry. A literal list rather than one built
 * from the arrays above, so the source guard can compare it with the CLI's
 * copy as text.
 */
export const QUALITY_METRICS = [
	"tribunal.run.accepted",
	"tribunal.run.rejected",
	"tribunal.run.exhausted_iterations",
	"tribunal.run.aborted",
	"tribunal.run.other",
	"tribunal.score.b0",
	"tribunal.score.b1",
	"tribunal.score.b2",
	"tribunal.score.b3",
	"tribunal.score.b4",
	"tribunal.score.b5",
	"tribunal.score.b6",
	"tribunal.score.b7",
	"tribunal.score.b8",
	"tribunal.score.b9",
	"tribunal.iterations.sum",
	"tribunal.iterations.max",
	"tribunal.threshold.min",
	"tribunal.threshold.max",
	"tribunal.blocked.low_score",
	"tribunal.blocked.meta_override",
	"tribunal.blocked.bias_detected",
	"tribunal.blocked.dissent_unresolved",
	"tribunal.blocked.criterion_floor",
	"tribunal.blocked.other",
	"tribunal.dropped",
	"assayer.audit.clean",
	"assayer.audit.contradictions_found",
	"assayer.audit.nothing_to_verify",
	"assayer.audit.other",
	"assayer.claims.total",
	"assayer.claims.corroborated",
	"assayer.claims.contradicted",
	"assayer.claims.unverified",
	"assayer.dropped",
] as const;

export type QualityMetric = (typeof QUALITY_METRICS)[number];

/** One session's, or one week's, counts. Zero counts are left out. */
export type QualityCounts = Partial<Record<QualityMetric, number>>;

/** The largest count kept, as timing's MAX_TIMING_COUNT. */
export const MAX_QUALITY_COUNT = 1_000_000;

/** Thresholds are in thousandths of a score, so 0..1000. */
export const MAX_THRESHOLD = 1000;

const METRICS: ReadonlySet<string> = new Set(QUALITY_METRICS);

export function isQualityMetric(name: string): name is QualityMetric {
	return METRICS.has(name);
}

/** The bucket a final score counts in, or null for one outside 0..1. */
export function scoreBucketOf(score: number): number | null {
	if (!Number.isFinite(score) || score < 0 || score > 1) return null;
	return Math.min(SCORE_BUCKETS - 1, Math.floor(score * SCORE_BUCKETS));
}

/** The score buckets of some counts, b0 first. */
export function scoreBuckets(counts: QualityCounts): number[] {
	return Array.from(
		{ length: SCORE_BUCKETS },
		(_, b) => counts[`tribunal.score.b${b}` as QualityMetric] ?? 0,
	);
}

/**
 * A percentile of the scores in these buckets, at its bucket's midpoint, or
 * null when there are none. An approximation to a tenth; the pages say so.
 */
export function scorePercentile(
	buckets: readonly number[],
	p: number,
): number | null {
	const total = buckets.reduce((sum, n) => sum + n, 0);
	if (total === 0) return null;
	const rank = Math.max(1, Math.ceil(p * total));
	let seen = 0;
	for (let b = 0; b < buckets.length; b++) {
		seen += buckets[b];
		if (seen >= rank) return (b + 0.5) / SCORE_BUCKETS;
	}
	return (buckets.length - 0.5) / SCORE_BUCKETS;
}

const sum = (counts: QualityCounts, prefix: string) =>
	Object.entries(counts)
		.filter(([name]) => name.startsWith(prefix))
		.reduce((total, [, n]) => total + (n ?? 0), 0);

/**
 * Whether a session's `quality` is one the API stores: names from the
 * vocabulary only, positive integer counts, and counts that agree with each
 * other. The only write path goes through this, so the table never holds a
 * row the rules here refuse.
 */
export function isValidQuality(value: unknown): value is QualityCounts {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return false;
	}
	const entries = Object.entries(value);
	if (entries.length === 0) return false;
	for (const [name, n] of entries) {
		if (!isQualityMetric(name)) return false;
		const cap = name.startsWith("tribunal.threshold.")
			? MAX_THRESHOLD
			: MAX_QUALITY_COUNT;
		if (!Number.isInteger(n) || n < 1 || n > cap) return false;
	}
	const counts = value as QualityCounts;

	const runs = sum(counts, "tribunal.run.");
	if (sum(counts, "tribunal.score.") > runs) return false;

	const iterSum = counts["tribunal.iterations.sum"];
	const iterMax = counts["tribunal.iterations.max"];
	if ((iterSum === undefined) !== (iterMax === undefined)) return false;
	if (iterSum !== undefined && iterMax !== undefined && iterMax > iterSum) {
		return false;
	}

	const low = counts["tribunal.threshold.min"];
	const high = counts["tribunal.threshold.max"];
	if ((low === undefined) !== (high === undefined)) return false;
	if (low !== undefined && high !== undefined && low > high) return false;

	const checked =
		(counts["assayer.claims.corroborated"] ?? 0) +
		(counts["assayer.claims.contradicted"] ?? 0) +
		(counts["assayer.claims.unverified"] ?? 0);
	if (checked > (counts["assayer.claims.total"] ?? 0)) return false;

	return true;
}
