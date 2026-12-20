/**
 * How full a session's context got and what each compaction kept (ONL-380):
 * the buckets, limits and rules of the opt-in context category.
 *
 * Read from Claude Code's main transcript, never the event log: the log's
 * `session.prompt` carries no `context_tokens`, and `session.compact`'s
 * `tokens_before` is the transcript file's size over four, not a context.
 *
 * Shared by apps/api, which validates and stores a session's context, and
 * apps/web, which buckets compaction ratios. The CLI keeps its own copies of
 * CONTEXT_BUCKET_UPPER and the limits in apps/cli/src/context.ts;
 * scripts/source-guards.test.sh keeps them equal.
 *
 * See docs/superpowers/specs/2026-12-20-local-data-categories-design.md.
 */

/**
 * Each bucket's upper edge in tokens; a bucket includes its lower edge.
 * 200,000 is the standard window; the edges past it are for 1M models.
 */
export const CONTEXT_BUCKET_UPPER = [
	50_000, 100_000, 150_000, 200_000, 300_000, 400_000, 600_000, 800_000,
] as const;

/** One bucket per edge, plus "800,000 or more". */
export const CONTEXT_BUCKETS = CONTEXT_BUCKET_UPPER.length + 1;

/** The largest context, or compaction size, kept; anything larger is dropped. */
export const MAX_CONTEXT_TOKENS = 10_000_000;

/** Compactions listed per session; the busiest measured had 10. */
export const MAX_COMPACTIONS = 64;

/** The most requests, prompts or compactions one count may hold. */
export const MAX_CONTEXT_COUNT = 1_000_000;

/** The longest compaction kept; a longer one is recorded without a time. */
export const MAX_COMPACTION_MS = 3_600_000;

/** What started a compaction. Anything Claude Code adds later is `other`. */
export const COMPACTION_TRIGGERS = ["auto", "manual", "other"] as const;

export type CompactionTrigger = (typeof COMPACTION_TRIGGERS)[number];

/** One compaction. A number out of range is null, never a reason to drop it. */
export interface Compaction {
	trigger: CompactionTrigger;
	pre_tokens: number | null;
	post_tokens: number | null;
	duration_ms: number | null;
}

/**
 * One session's context. `compactions` lists the first MAX_COMPACTIONS;
 * `compactions_total` counts them all. `prompts_before_first_compaction` is
 * null exactly when the session never compacted.
 */
export interface SessionContext {
	requests: number;
	dropped: number;
	peak_tokens: number;
	buckets: number[];
	prompts_before_first_compaction: number | null;
	compactions: Compaction[];
	compactions_total: number;
}

const FIELDS = [
	"requests",
	"dropped",
	"peak_tokens",
	"buckets",
	"prompts_before_first_compaction",
	"compactions",
	"compactions_total",
] as const;

const COMPACTION_FIELDS = [
	"trigger",
	"pre_tokens",
	"post_tokens",
	"duration_ms",
] as const;

const TRIGGERS: ReadonlySet<string> = new Set(COMPACTION_TRIGGERS);

/** The bucket a context of `tokens` falls in. */
export function contextBucketOf(tokens: number): number {
	const i = CONTEXT_BUCKET_UPPER.findIndex((upper) => tokens < upper);
	return i === -1 ? CONTEXT_BUCKET_UPPER.length : i;
}

/**
 * Upper edges of the compaction-ratio buckets: how much of the context a
 * compaction kept, as post over pre. Applied on read, so changing them
 * changes history too. Measured on one machine, every ratio was under 1%.
 */
export const RATIO_UPPER = [0.005, 0.01, 0.02, 0.05] as const;

/** The ratio bucket of one compaction, or null when either size is unknown. */
export function ratioBucketOf(
	pre: number | null,
	post: number | null,
): number | null {
	if (pre === null || post === null || pre <= 0) return null;
	const ratio = post / pre;
	const i = RATIO_UPPER.findIndex((upper) => ratio < upper);
	return i === -1 ? RATIO_UPPER.length : i;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCount(value: unknown, cap: number): value is number {
	return (
		Number.isSafeInteger(value) &&
		(value as number) >= 0 &&
		(value as number) <= cap
	);
}

function hasExactly(value: Record<string, unknown>, fields: readonly string[]) {
	const keys = Object.keys(value);
	return keys.length === fields.length && fields.every((f) => f in value);
}

function isValidCompaction(value: unknown): boolean {
	if (!isRecord(value) || !hasExactly(value, COMPACTION_FIELDS)) return false;
	if (typeof value.trigger !== "string" || !TRIGGERS.has(value.trigger)) {
		return false;
	}
	const sized = (v: unknown) => v === null || isCount(v, MAX_CONTEXT_TOKENS);
	return (
		sized(value.pre_tokens) &&
		sized(value.post_tokens) &&
		(value.duration_ms === null ||
			isCount(value.duration_ms, MAX_COMPACTION_MS))
	);
}

/**
 * Whether `value` is one session's context: exactly the seven fields, the
 * buckets summing to `requests`, the peak in the last bucket that holds a
 * request, and the compaction list agreeing with its total. A session with
 * no request sends null, so `requests` is at least one.
 */
export function isValidContext(value: unknown): value is SessionContext {
	if (!isRecord(value) || !hasExactly(value, FIELDS)) return false;
	const {
		requests,
		dropped,
		peak_tokens,
		buckets,
		prompts_before_first_compaction: before,
		compactions,
		compactions_total: total,
	} = value;
	if (!isCount(requests, MAX_CONTEXT_COUNT) || requests < 1) return false;
	if (!isCount(dropped, MAX_CONTEXT_COUNT)) return false;
	if (!isCount(peak_tokens, MAX_CONTEXT_TOKENS)) return false;

	if (!Array.isArray(buckets) || buckets.length !== CONTEXT_BUCKETS) {
		return false;
	}
	let sum = 0;
	let last = -1;
	for (const [i, n] of buckets.entries()) {
		if (!isCount(n, MAX_CONTEXT_COUNT)) return false;
		sum += n;
		if (n > 0) last = i;
	}
	if (sum !== requests || contextBucketOf(peak_tokens) !== last) return false;

	if (!Array.isArray(compactions) || compactions.length > MAX_COMPACTIONS) {
		return false;
	}
	if (!compactions.every(isValidCompaction)) return false;
	if (!isCount(total, MAX_CONTEXT_COUNT)) return false;
	// Past the cap the list stops and the total goes on; under it, they agree.
	if (
		compactions.length < MAX_COMPACTIONS
			? total !== compactions.length
			: total < compactions.length
	) {
		return false;
	}
	return total === 0 ? before === null : isCount(before, MAX_CONTEXT_COUNT);
}
