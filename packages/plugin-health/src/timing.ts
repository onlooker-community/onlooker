/**
 * How long plugin runs take (ONL-368): the buckets runs are counted in, the
 * estimates read from them, and the rules that call a plugin slower.
 *
 * Shared by apps/api, which estimates from stored buckets, and apps/web, which
 * words the verdicts, so the two can't disagree about what "slower" means. The
 * rules apply on read, from the counts as stored, so changing a constant here
 * changes history too.
 *
 * Only successful runs are timed: no failed run carries a duration yet
 * (ONL-369). A failure verdict comes from the role counts, never from here.
 *
 * See docs/superpowers/specs/2026-12-15-plugin-timing-design.md.
 */

/**
 * Each bucket's upper edge in milliseconds; a bucket includes its lower edge.
 * Log-spaced and finer than the five bands the pages show, because most runs
 * of most plugins are under a second. The CLI's copy is in
 * apps/cli/src/plugin-timing.ts; scripts/source-guards.test.sh keeps the two
 * equal.
 */
export const BUCKET_UPPER_MS = [
	50, 100, 250, 500, 1000, 2500, 5000, 15_000, 30_000, 60_000, 120_000, 300_000,
	900_000,
] as const;

/** One bucket per edge, plus "15 minutes or more". */
export const BUCKETS = BUCKET_UPPER_MS.length + 1;

/**
 * The plugins whose runs report how long they took: the first segment of
 * each event in the CLI's RUN_EVENTS (apps/cli/src/plugin-timing.ts), which
 * scripts/source-guards.test.sh holds this to. Every other plugin is one the
 * pages say reports no durations, rather than one with timing turned off.
 */
export const TIMED_PLUGINS: ReadonlySet<string> = new Set([
	"assayer",
	"cartographer",
	"curator",
	"echo",
	"governor",
	"historian",
	"inspector",
	"librarian",
]);

/** The longest duration kept; anything longer is dropped as implausible. */
export const MAX_DURATION_MS = 3_600_000;

/**
 * The recent period, and the one it's compared with, in weeks. The plugin
 * pages' failure trend uses the same, so slow and failing are judged over the
 * same weeks.
 */
export const PERIOD_WEEKS = 4;

/** Fewer runs than this in a period: no typical run, no verdict. */
export const MIN_RUNS = 10;

/** Slower when the typical run is at least this many times what it was... */
export const SLOWER_FACTOR = 2;

/** ...and at least this many seconds longer. Faster is the mirror. */
export const SLOWER_MIN_SECONDS = 1;

/** Runs longer than this count as "over 15 seconds". */
export const LONG_RUN_MS = 15_000;

/**
 * The five display bands, as the fine buckets they sum: under 1s, 1-5s,
 * 5-15s, 15-60s, a minute or more. Each band starts on a bucket edge.
 */
export const BANDS: readonly (readonly number[])[] = [
	[0, 1, 2, 3, 4],
	[5, 6],
	[7],
	[8, 9],
	[10, 11, 12, 13],
];

export const BAND_LABELS = [
	"Under 1 second",
	"1 to 5 seconds",
	"5 to 15 seconds",
	"15 to 60 seconds",
	"Over a minute",
] as const;

/** Runs of one kind, folded: never the durations themselves. */
export interface Bucketed {
	runs: number;
	sum_ms: number;
	/** Meaningless while `runs` is 0. */
	min_ms: number;
	max_ms: number;
	/** `BUCKETS` counts that sum to `runs`. */
	buckets: number[];
}

export function emptyBucketed(): Bucketed {
	return {
		runs: 0,
		sum_ms: 0,
		min_ms: 0,
		max_ms: 0,
		buckets: Array.from({ length: BUCKETS }, () => 0),
	};
}

/** The bucket a duration falls in. */
export function bucketOf(ms: number): number {
	const i = BUCKET_UPPER_MS.findIndex((upper) => ms < upper);
	return i === -1 ? BUCKETS - 1 : i;
}

/** Two sets of runs as one. Neither argument is changed. */
export function merge(a: Bucketed, b: Bucketed): Bucketed {
	if (a.runs === 0) return { ...b, buckets: [...b.buckets] };
	if (b.runs === 0) return { ...a, buckets: [...a.buckets] };
	return {
		runs: a.runs + b.runs,
		sum_ms: a.sum_ms + b.sum_ms,
		min_ms: Math.min(a.min_ms, b.min_ms),
		max_ms: Math.max(a.max_ms, b.max_ms),
		buckets: a.buckets.map((n, i) => n + (b.buckets[i] ?? 0)),
	};
}

/** The five display bands' counts. */
export function bandsOf(buckets: readonly number[]): number[] {
	return BANDS.map((band) =>
		band.reduce((sum, i) => sum + (buckets[i] ?? 0), 0),
	);
}

/** Runs of 15 seconds or more: bucket 8 and every one after it. */
export function overFifteen(buckets: readonly number[]): number {
	return buckets.reduce(
		(sum, n, i) => (i >= bucketOf(LONG_RUN_MS) ? sum + n : sum),
		0,
	);
}

/**
 * The duration at quantile `q`, estimated from the buckets, or null with no
 * runs.
 *
 * Finds the bucket holding rank ceil(q * runs) and interpolates within it on a
 * log scale, between its edges narrowed to the observed min and max. The last
 * bucket has no upper edge, so the max is its bound. Accurate to the bucket by
 * construction; within it, see the design's "Percentile accuracy".
 */
export function estimate(h: Bucketed, q: number): number | null {
	if (h.runs <= 0) return null;
	const rank = Math.max(1, Math.ceil(q * h.runs));
	let before = 0;
	for (let i = 0; i < BUCKETS; i++) {
		const count = h.buckets[i] ?? 0;
		if (count === 0 || before + count < rank) {
			before += count;
			continue;
		}
		const edgeLo = i === 0 ? 1 : (BUCKET_UPPER_MS[i - 1] as number);
		const edgeHi = i === BUCKETS - 1 ? h.max_ms : BUCKET_UPPER_MS[i];
		const lo = Math.max(edgeLo, h.min_ms);
		const hi = Math.min(edgeHi as number, h.max_ms);
		if (hi <= lo) return Math.round(lo);
		// The rank's place among this bucket's runs, centered on each run.
		const f = Math.min(1, Math.max(0, (rank - before - 0.5) / count));
		return Math.round(lo * (hi / lo) ** f);
	}
	// The buckets summed to less than `runs`: a row the validator should have
	// refused. The max is the one bound that's still true.
	return h.max_ms;
}

/** One period's runs, as the pages show them. */
export interface PeriodTiming {
	runs: number;
	/** The typical run. Null below MIN_RUNS. */
	median_ms: number | null;
	/** The slowest typical run, the time 19 in 20 runs beat. Null below MIN_RUNS. */
	p95_ms: number | null;
	over_15s: number;
}

export function periodOf(h: Bucketed): PeriodTiming {
	const enough = h.runs >= MIN_RUNS;
	return {
		runs: h.runs,
		median_ms: enough ? estimate(h, 0.5) : null,
		p95_ms: enough ? estimate(h, 0.95) : null,
		over_15s: overFifteen(h.buckets),
	};
}

/** A period's runs, merged, and what the pages show of them. */
export interface Period {
	bucketed: Bucketed;
	period: PeriodTiming;
}

/**
 * The last PERIOD_WEEKS weeks and the PERIOD_WEEKS before them, from weekly
 * runs oldest first, the way the failure trend splits its weeks.
 */
export function periodsOf(weeks: readonly Bucketed[]): {
	current: Period;
	previous: Period;
} {
	const of = (slice: readonly Bucketed[]): Period => {
		const bucketed = slice.reduce(merge, emptyBucketed());
		return { bucketed, period: periodOf(bucketed) };
	};
	return {
		current: of(weeks.slice(-PERIOD_WEEKS)),
		previous: of(weeks.slice(-2 * PERIOD_WEEKS, -PERIOD_WEEKS)),
	};
}

export type Speed = "slower" | "faster" | "same" | "thin";

/**
 * The last period's typical run against the one before. Slower needs both:
 * at least SLOWER_FACTOR times as long and at least SLOWER_MIN_SECONDS longer,
 * so a 40 ms run doubling to 80 ms is not news.
 */
export function speedOf(current: PeriodTiming, previous: PeriodTiming): Speed {
	if (current.median_ms === null || previous.median_ms === null) return "thin";
	const now = current.median_ms;
	const was = previous.median_ms;
	const gap = SLOWER_MIN_SECONDS * 1000;
	if (now >= was * SLOWER_FACTOR && now - was >= gap) return "slower";
	if (was >= now * SLOWER_FACTOR && was - now >= gap) return "faster";
	return "same";
}

export type Verdict = "slower" | "failing" | "both" | "fine" | "thin";

/**
 * Slow and failing side by side, never one folded into the other. `speed` is
 * null for a plugin with no timing at all, which still gets its failure
 * verdict. `failingMore` is the plugin pages' existing "worse".
 */
export function verdictOf(speed: Speed | null, failingMore: boolean): Verdict {
	const slower = speed === "slower";
	if (slower && failingMore) return "both";
	if (slower) return "slower";
	if (failingMore) return "failing";
	return speed === "thin" ? "thin" : "fine";
}
