/**
 * A session's token counts, folded from Claude Code's transcript (ONL-343).
 *
 * Pure: transcripts.ts reads the files and hands each assistant record here
 * already narrowed to its message id, model and usage numbers. Nothing of a
 * prompt or a reply reaches this module, and nothing it returns is anything
 * but a model id and whole numbers.
 *
 * Keys are `model` or `model@variant`, the variant being what could make one
 * request cost differently from another of the same model. Recording the fact
 * here and pricing it on the server keeps prices out of the CLI. See
 * docs/superpowers/specs/2026-12-12-estimated-spend-design.md.
 */

/** The categories counted, in the API's order. */
export const USAGE_CATEGORIES = [
	"input",
	"cache_write_5m",
	"cache_write_1h",
	"cache_read",
	"output",
] as const;

export type UsageCategory = (typeof USAGE_CATEGORIES)[number];
export type UsageCounts = Record<UsageCategory, number>;
/** `model` or `model@variant` -> counts. */
export type SessionUsage = Record<string, UsageCounts>;

/** The API's MAX_TOKENS: the most one category of one session may hold. */
export const MAX_TOKENS = 1_000_000_000_000;

/** The API's MAX_USAGE_KEYS. */
export const MAX_USAGE_KEYS = 32;

/**
 * A prompt longer than this is priced at a higher rate for some models
 * (Claude Haiku 5.5, as of the pricing page read 2026-12-12). Recorded for
 * every model, as a fact about the request; the server decides what it
 * costs.
 */
export const LONG_PROMPT_TOKENS = 100_000;

/** A model id as the API accepts one; anything else is counted as `unknown`. */
const MODEL_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/**
 * One assistant record, narrowed by the reader to what may be counted. Each
 * field is as the transcript had it, unchecked: this module checks them.
 */
export interface UsageRecord {
	/** `message.id`: one request, written once per content block. */
	id: unknown;
	model: unknown;
	input_tokens: unknown;
	cache_creation_input_tokens: unknown;
	/** `usage.cache_creation`'s 5-minute and 1-hour split. */
	cache_write_5m: unknown;
	cache_write_1h: unknown;
	cache_read_input_tokens: unknown;
	output_tokens: unknown;
	speed: unknown;
	service_tier: unknown;
	inference_geo: unknown;
}

/** A count, or 0 for anything that isn't a non-negative whole number. */
function count(value: unknown): number {
	return Number.isSafeInteger(value) && (value as number) >= 0
		? (value as number)
		: 0;
}

function zero(): UsageCounts {
	return {
		input: 0,
		cache_write_5m: 0,
		cache_write_1h: 0,
		cache_read: 0,
		output: 0,
	};
}

/**
 * The variant flags of one request, sorted. A modifier this CLI doesn't
 * recognize is `other`, which the server never prices, rather than a guess.
 */
function flags(record: UsageRecord, counts: UsageCounts, split: boolean) {
	const set = new Set<string>();
	const prompt =
		counts.input +
		counts.cache_write_5m +
		counts.cache_write_1h +
		counts.cache_read;
	if (prompt > LONG_PROMPT_TOKENS) set.add("long");
	if (record.speed === "fast") set.add("fast");
	else if (record.speed !== undefined && record.speed !== "standard") {
		set.add("other");
	}
	if (record.service_tier !== undefined && record.service_tier !== "standard") {
		set.add("other");
	}
	if (record.inference_geo === "us") set.add("us");
	else if (
		record.inference_geo !== undefined &&
		record.inference_geo !== "global" &&
		record.inference_geo !== "not_available"
	) {
		set.add("other");
	}
	// Cache writes with no 5-minute/1-hour split can't be priced: the two
	// cost different amounts. Not seen in any transcript measured.
	if (!split) set.add("other");
	return [...set].sort();
}

/** One request's counts and key, or null when it counted nothing. */
function measure(
	record: UsageRecord,
): { key: string; counts: UsageCounts } | null {
	const written = count(record.cache_creation_input_tokens);
	const five = count(record.cache_write_5m);
	const hour = count(record.cache_write_1h);
	const split =
		written === 0 ||
		record.cache_write_5m !== undefined ||
		record.cache_write_1h !== undefined;
	const counts: UsageCounts = {
		input: count(record.input_tokens),
		// Without a split the whole write goes in the 5-minute column, under
		// an `other` key, so its tokens are still counted but never priced.
		cache_write_5m: split ? five : written,
		cache_write_1h: split ? hour : 0,
		cache_read: count(record.cache_read_input_tokens),
		output: count(record.output_tokens),
	};
	if (USAGE_CATEGORIES.every((category) => counts[category] === 0)) {
		return null;
	}
	const model =
		typeof record.model === "string" && MODEL_PATTERN.test(record.model)
			? record.model
			: "unknown";
	const variant = flags(record, counts, split);
	return {
		key: variant.length === 0 ? model : `${model}@${variant.join("+")}`,
		counts,
	};
}

/**
 * Fold a session's assistant records into its usage.
 *
 * Each request counts once: the transcript writes one record per content
 * block, all with the same `message.id` and the same usage, and the last
 * one seen wins in case a streamed record grew. A record with no id can't be
 * told apart from its repeats, so it is left out; none was seen in the
 * transcripts measured.
 *
 * Null when nothing was counted, so a session with no usage sends nothing
 * rather than a zero.
 */
export function foldUsage(records: Iterable<UsageRecord>): SessionUsage | null {
	const requests = new Map<string, UsageRecord>();
	for (const record of records) {
		if (typeof record.id !== "string" || record.id === "") continue;
		requests.set(record.id, record);
	}

	const usage = new Map<string, UsageCounts>();
	for (const record of requests.values()) {
		const measured = measure(record);
		if (measured === null) continue;
		const counts = usage.get(measured.key) ?? zero();
		for (const category of USAGE_CATEGORIES) {
			counts[category] = Math.min(
				MAX_TOKENS,
				counts[category] + measured.counts[category],
			);
		}
		usage.set(measured.key, counts);
	}
	if (usage.size === 0) return null;
	return Object.fromEntries(capKeys(usage));
}

function tokensOf(counts: UsageCounts): number {
	return USAGE_CATEGORIES.reduce((sum, category) => sum + counts[category], 0);
}

/**
 * At most MAX_USAGE_KEYS keys. Past that, the smallest are merged into one
 * `unknown@other`, so their tokens are still counted and never priced as a
 * model they aren't.
 */
function capKeys(usage: Map<string, UsageCounts>): [string, UsageCounts][] {
	if (usage.size <= MAX_USAGE_KEYS) return [...usage.entries()];
	// The merged key is set aside first, so a session that already has one
	// adds to it rather than having it overwritten.
	const rest = usage.get("unknown@other") ?? zero();
	const entries = [...usage.entries()]
		.filter(([key]) => key !== "unknown@other")
		.sort(([, a], [, b]) => tokensOf(b) - tokensOf(a));
	const kept = entries.slice(0, MAX_USAGE_KEYS - 1);
	for (const [, counts] of entries.slice(MAX_USAGE_KEYS - 1)) {
		for (const category of USAGE_CATEGORIES) {
			rest[category] = Math.min(MAX_TOKENS, rest[category] + counts[category]);
		}
	}
	return [...kept, ["unknown@other", rest]];
}
