/**
 * Anthropic API list prices, and the cost of a session's usage at them
 * (ONL-343).
 *
 * Applied when usage is read, never stored: a session keeps its token counts,
 * so correcting a price here corrects every figure computed from it,
 * history included.
 *
 * Source: https://platform.claude.com/docs/en/about-claude/pricing, read on
 * 2026-12-12. The page shows no last-updated date. Figures are USD per
 * million tokens, copied from its model pricing table; nothing here is
 * inferred from another model's row.
 *
 * What a figure is: what the same tokens would cost at API list prices. On a
 * subscription plan that is not what anyone paid, and the pages that show it
 * say so.
 */

/** The day the table below was read from the pricing page. */
export const PRICES_AS_OF = "2026-12-12";

/** The categories a session's tokens are counted in. */
export const USAGE_CATEGORIES = [
	"input",
	"cache_write_5m",
	"cache_write_1h",
	"cache_read",
	"output",
] as const;

export type UsageCategory = (typeof USAGE_CATEGORIES)[number];

/** One (model, variant)'s tokens, by category. */
export type UsageCounts = Record<UsageCategory, number>;

/**
 * A session's usage: `model` or `model@variant` -> counts. See
 * docs/superpowers/specs/2026-12-12-estimated-spend-design.md for the
 * variants.
 */
export type SessionUsage = Record<string, UsageCounts>;

/** USD per million tokens, by category. */
type Rates = UsageCounts;

function rates(
	input: number,
	cache_write_5m: number,
	cache_write_1h: number,
	cache_read: number,
	output: number,
): Rates {
	return { input, cache_write_5m, cache_write_1h, cache_read, output };
}

/**
 * Standard rates, by model id as the transcript names it. A dated snapshot id
 * (`claude-haiku-4-5-20251001`) is priced as its undated name.
 */
const STANDARD: Record<string, Rates> = {
	"claude-opus-5-5": rates(4, 5, 8, 0.2, 20),
	"claude-opus-5": rates(5, 6.25, 10, 0.5, 25),
	"claude-opus-4-7": rates(5, 6.25, 10, 0.5, 25),
	"claude-sonnet-5-5": rates(2, 2.5, 4, 0.1, 10),
	"claude-sonnet-4-6": rates(3, 3.75, 6, 0.3, 15),
	// Prompts up to 100,000 tokens. Over that, LONG_PROMPT below.
	"claude-haiku-5-5": rates(0.1, 0.125, 0.2, 0.01, 0.5),
	"claude-haiku-4-5": rates(1, 1.25, 2, 0.1, 5),
};

/**
 * The one model whose price depends on prompt length: a request whose prompt
 * is over 100,000 tokens pays these for the whole request, cache hits
 * included. Every other model in STANDARD includes its full context window
 * at its standard rates, so `long` changes nothing for them.
 */
const LONG_PROMPT: Record<string, Rates> = {
	"claude-haiku-5-5": rates(0.5, 0.625, 1, 0.05, 2.5),
};

/**
 * Fast mode. The page gives input and output and says the cache multipliers
 * apply on top, so the cache rates are 1.25x, 2x and that model's cache-read
 * multiplier (0.05x for Opus 5.5, 0.1x for Opus 5) of the fast input rate.
 * No other model here is priced in fast mode.
 */
const FAST: Record<string, Rates> = {
	"claude-opus-5-5": rates(8, 10, 16, 0.4, 40),
	"claude-opus-5": rates(10, 12.5, 20, 1, 50),
};

/**
 * `inference_geo: "us"` multiplies every category by 1.1, for Claude 4.6 and
 * later. Earlier models refuse the parameter, so a `us` row for one is not a
 * request that could have happened, and is left unpriced.
 */
const US_MULTIPLIER = 1.1;
const SUPPORTS_US = new Set([
	"claude-opus-5-5",
	"claude-opus-5",
	"claude-opus-4-7",
	"claude-sonnet-5-5",
	"claude-sonnet-4-6",
	"claude-haiku-5-5",
]);

/** The flags a usage key's variant may carry. `other` is never priced. */
export const VARIANT_FLAGS = ["fast", "long", "other", "us"] as const;

/** `claude-haiku-4-5-20251001` -> `claude-haiku-4-5`. */
function undated(model: string): string {
	return model.replace(/-\d{8}$/, "");
}

/** Split a usage key into its model and its variant flags. */
export function parseUsageKey(key: string): { model: string; flags: string[] } {
	const at = key.indexOf("@");
	if (at === -1) return { model: key, flags: [] };
	return {
		model: key.slice(0, at),
		flags: key.slice(at + 1).split("+"),
	};
}

/**
 * USD per million tokens for one usage key, or null when the table has no
 * price for it. Null is never a guess at zero.
 */
export function ratesFor(key: string): Rates | null {
	const { model: raw, flags } = parseUsageKey(key);
	const model = undated(raw);
	if (flags.some((flag) => !["fast", "long", "us"].includes(flag))) {
		return null;
	}
	let base: Rates | undefined;
	if (flags.includes("fast")) {
		// Fast mode has one price across the whole context window, so `long`
		// changes nothing under it.
		base = FAST[model];
	} else if (flags.includes("long")) {
		base = LONG_PROMPT[model] ?? STANDARD[model];
	} else {
		base = STANDARD[model];
	}
	if (base === undefined) return null;
	if (!flags.includes("us")) return base;
	if (!SUPPORTS_US.has(model)) return null;
	return Object.fromEntries(
		USAGE_CATEGORIES.map((category) => [
			category,
			base[category] * US_MULTIPLIER,
		]),
	) as Rates;
}

export interface Cost {
	/** Estimated USD at list prices, over every key the table could price. */
	usd: number;
	/** The keys it couldn't, sorted. Their tokens are not in `usd`. */
	unpriced: string[];
}

/** The estimated cost of one session's usage, or of any sum of them. */
export function costOf(usage: SessionUsage): Cost {
	let usd = 0;
	const unpriced: string[] = [];
	for (const [key, counts] of Object.entries(usage)) {
		const rate = ratesFor(key);
		if (rate === null) {
			unpriced.push(key);
			continue;
		}
		for (const category of USAGE_CATEGORIES) {
			usd += (counts[category] * rate[category]) / 1_000_000;
		}
	}
	return { usd, unpriced: unpriced.sort() };
}

/**
 * What the cache did to a cost (ONL-377), over the keys the table prices.
 * `saved_usd` is what cache reads would have cost as fresh input, less what
 * they cost; `premium_usd` is what cache writes cost over fresh input.
 */
export function cacheSavingOf(usage: SessionUsage): {
	saved_usd: number;
	premium_usd: number;
} {
	let saved = 0;
	let premium = 0;
	for (const [key, counts] of Object.entries(usage)) {
		const rate = ratesFor(key);
		if (rate === null) continue;
		saved += (counts.cache_read * (rate.input - rate.cache_read)) / 1_000_000;
		premium +=
			(counts.cache_write_5m * (rate.cache_write_5m - rate.input) +
				counts.cache_write_1h * (rate.cache_write_1h - rate.input)) /
			1_000_000;
	}
	return { saved_usd: saved, premium_usd: premium };
}

/** The model a usage key belongs to, for grouping by model. */
export function modelOf(key: string): string {
	return undated(parseUsageKey(key).model);
}
