import {
	LONG_PROMPT_TOKENS,
	MAX_TOKENS,
	USAGE_CATEGORIES,
	type UsageCounts,
} from "./usage";

/**
 * What plugins spend on their own model calls, folded from the event log
 * (ONL-376).
 *
 * Each call a plugin makes through ecosystem's shared claude -p wrapper emits
 * one onlooker.llm.* event, under the session whose hook made the call. The
 * nested session itself runs with hooks off: it never reaches the event log,
 * so its transcript is never read for `usage`, and these events are the only
 * place its tokens are counted. Nothing is counted twice.
 *
 * Pure: eventlog.ts reads each event and hands `overheadOf`'s result here.
 * What leaves the machine is calls and token counts by plugin, purpose and
 * model, every name from a fixed list or a model id. Never a duration, an
 * error message, a prompt or a reply: the payload carries no text, and this
 * reads none of what it does carry beyond the fields below.
 *
 * Payload validation is off on users' machines (it runs only under
 * ONLOOKER_VALIDATE=1), so every value is checked here, and again by the API.
 * Nothing is dropped: every event counts as one call, and a field that fails
 * its check falls back to a fixed value.
 *
 * See docs/superpowers/specs/2026-12-18-plugin-overhead-design.md.
 */

/** The events whose payloads this category reads. */
export const LLM_EVENTS: ReadonlySet<string> = new Set([
	"onlooker.llm.completed",
	"onlooker.llm.failed",
	"onlooker.llm.skipped",
]);

/** Where a plugin or purpose outside the lists below is counted. */
export const OTHER = "(other)";

/**
 * packages/plugin-health/src/overhead.ts's list, in the same order and
 * spelling, so scripts/source-guards.test.sh can compare the two as text.
 */
export const OVERHEAD_PLUGINS = [
	"archivist",
	"assayer",
	"cartographer",
	"compass",
	"counsel",
	"librarian",
	"scribe",
	"tribunal",
	"warden",
] as const;

/** The schema's purpose enum, as plugin-health holds it. */
export const OVERHEAD_PURPOSES = [
	"transcript_extract",
	"claim_extract",
	"contradiction_scan",
	"stale_ref_scan",
	"scope_collision_scan",
	"intent_eval",
	"brief_synthesis",
	"memory_classify",
	"lesson_transform",
	"lesson_judge",
	"intent_document",
	"stop_judge",
	"injection_eval",
	"judge_spread_measure",
	"pairwise_measure",
] as const;

/** The API's MAX_OVERHEAD_ROWS: rows (plugin, purpose, key) per session. */
export const MAX_OVERHEAD_ROWS = 32;

/** The API's MAX_OVERHEAD_CALLS: the most calls of one outcome in a row. */
export const MAX_OVERHEAD_CALLS = 1_000_000;

/** usage.ts's MODEL_PATTERN. `mixed` and `unknown` pass and stay unpriced. */
const MODEL_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/** The merged row's key, and the one a call with no usable model gets. */
const MERGED_KEY = "unknown@other";

export type Outcome = "ok" | "failed" | "timed_out" | "skipped";

/** One call, narrowed by `overheadOf` to checked, fixed values. */
export interface OverheadRecord {
	plugin: string;
	purpose: string;
	outcome: Outcome;
	model: string;
	/** Null when any of the five counts wasn't a whole number: unmeasured. */
	tokens: UsageCounts | null;
	turns: number;
}

export interface OverheadCounts extends UsageCounts {
	ok: number;
	failed: number;
	timed_out: number;
	skipped: number;
	/** Calls that ran and reported no token counts, most of them timed out. */
	unmeasured: number;
}

/** plugin -> purpose -> usage key -> counts. */
export type SessionOverhead = Record<
	string,
	Record<string, Record<string, OverheadCounts>>
>;

const PLUGINS: ReadonlySet<string> = new Set(OVERHEAD_PLUGINS);
const PURPOSES: ReadonlySet<string> = new Set(OVERHEAD_PURPOSES);

/** The payload's names for the five categories, which are usage.ts's own. */
function tokensOf(payload: Record<string, unknown>): UsageCounts | null {
	const counts = {} as UsageCounts;
	for (const category of USAGE_CATEGORIES) {
		const value = payload[category];
		if (!Number.isSafeInteger(value) || (value as number) < 0) return null;
		counts[category] = Math.min(MAX_TOKENS, value as number);
	}
	return counts;
}

/**
 * One onlooker.llm.* event as a call, or null for any other event. Reads
 * `purpose`, `outcome`, `model`, the five token counts and `turns`, and
 * nothing else: not `duration_ms`, which is a run time, not spend.
 *
 * The outcome comes from the type, so a payload can never move a call from
 * one type to another; the payload only tells a timeout from a failure.
 */
export function overheadOf(
	eventType: string,
	plugin: string | undefined,
	payload: unknown,
): OverheadRecord | null {
	if (!LLM_EVENTS.has(eventType)) return null;
	const p =
		typeof payload === "object" && payload !== null && !Array.isArray(payload)
			? (payload as Record<string, unknown>)
			: {};
	let outcome: Outcome = "ok";
	if (eventType === "onlooker.llm.skipped") outcome = "skipped";
	else if (eventType === "onlooker.llm.failed") {
		outcome = p.outcome === "timed_out" ? "timed_out" : "failed";
	}
	return {
		plugin: plugin !== undefined && PLUGINS.has(plugin) ? plugin : OTHER,
		purpose:
			typeof p.purpose === "string" && PURPOSES.has(p.purpose)
				? p.purpose
				: OTHER,
		outcome,
		model:
			typeof p.model === "string" && MODEL_PATTERN.test(p.model)
				? p.model
				: "unknown",
		// A skipped call never started, so it has no tokens to be missing.
		tokens: outcome === "skipped" ? null : tokensOf(p),
		turns:
			Number.isSafeInteger(p.turns) && (p.turns as number) >= 1
				? (p.turns as number)
				: 1,
	};
}

function zero(): OverheadCounts {
	return {
		ok: 0,
		failed: 0,
		timed_out: 0,
		skipped: 0,
		unmeasured: 0,
		input: 0,
		cache_write_5m: 0,
		cache_write_1h: 0,
		cache_read: 0,
		output: 0,
	};
}

/**
 * A call's usage key: its model, with `@long` when its prompt per turn is
 * over LONG_PROMPT_TOKENS. Exact for a one-turn call, as usage.ts's rule is
 * per request; an average for a multi-turn one.
 */
function keyOf(record: OverheadRecord): string {
	const tokens = record.tokens;
	if (tokens === null) return record.model;
	const prompt =
		tokens.input +
		tokens.cache_write_5m +
		tokens.cache_write_1h +
		tokens.cache_read;
	return prompt / record.turns > LONG_PROMPT_TOKENS
		? `${record.model}@long`
		: record.model;
}

function add(into: OverheadCounts, from: OverheadCounts): void {
	for (const field of ["ok", "failed", "timed_out", "skipped"] as const) {
		into[field] = Math.min(MAX_OVERHEAD_CALLS, into[field] + from[field]);
	}
	for (const category of USAGE_CATEGORIES) {
		into[category] = Math.min(MAX_TOKENS, into[category] + from[category]);
	}
	// Capped by the calls that ran, which the cap above may have held down.
	into.unmeasured = Math.min(
		into.ok + into.failed + into.timed_out,
		into.unmeasured + from.unmeasured,
	);
}

function totalTokens(counts: OverheadCounts): number {
	return USAGE_CATEGORIES.reduce((sum, category) => sum + counts[category], 0);
}

/**
 * Fold a session's calls into its overhead, or null when it made none, which
 * clears what an earlier sync stored. At most MAX_OVERHEAD_ROWS rows: past
 * that, the smallest by tokens merge into (other) / (other) / unknown@other,
 * so every call and token is kept and none of them is priced as a model it
 * isn't.
 */
export function foldOverhead(
	records: Iterable<OverheadRecord>,
): SessionOverhead | null {
	const rows = new Map<string, [string, string, string, OverheadCounts]>();
	for (const record of records) {
		const key = keyOf(record);
		const id = JSON.stringify([record.plugin, record.purpose, key]);
		let row = rows.get(id);
		if (!row) {
			row = [record.plugin, record.purpose, key, zero()];
			rows.set(id, row);
		}
		const call = zero();
		call[record.outcome] = 1;
		if (record.tokens !== null) Object.assign(call, record.tokens);
		else if (record.outcome !== "skipped") call.unmeasured = 1;
		add(row[3], call);
	}
	if (rows.size === 0) return null;

	let kept = [...rows.values()];
	if (kept.length > MAX_OVERHEAD_ROWS) {
		// The merged row is set aside first, so a session that already has
		// one adds to it rather than having it overwritten.
		const isMerged = ([plugin, purpose, key]: (typeof kept)[number]) =>
			plugin === OTHER && purpose === OTHER && key === MERGED_KEY;
		const merged = kept.find(isMerged)?.[3] ?? zero();
		const rest = kept
			.filter((row) => !isMerged(row))
			.sort(([, , , a], [, , , b]) => totalTokens(b) - totalTokens(a));
		for (const [, , , counts] of rest.slice(MAX_OVERHEAD_ROWS - 1)) {
			add(merged, counts);
		}
		kept = [
			...rest.slice(0, MAX_OVERHEAD_ROWS - 1),
			[OTHER, OTHER, MERGED_KEY, merged],
		];
	}

	const overhead: SessionOverhead = Object.create(null);
	for (const [plugin, purpose, key, counts] of kept) {
		overhead[plugin] ??= Object.create(null);
		overhead[plugin][purpose] ??= Object.create(null);
		overhead[plugin][purpose][key] = counts;
	}
	return overhead;
}
