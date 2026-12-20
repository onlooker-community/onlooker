/**
 * How full a session's context got and what each compaction kept, folded
 * from Claude Code's main transcript (ONL-380).
 *
 * Not from the event log: its `session.prompt` carries no `context_tokens`,
 * and `session.compact`'s `tokens_before` is the transcript file's size over
 * four. The transcript has both: every request's usage, and a
 * `compact_boundary` record with Claude Code's own sizes.
 *
 * Pure: transcripts.ts reads the lines and hands each through
 * `contextRecordOf`, which keeps a request's id and three token counts, a
 * compaction's trigger, sizes and time, and for a prompt nothing but that it
 * was one. No text, path or output reaches the fold.
 *
 * See docs/superpowers/specs/2026-12-20-local-data-categories-design.md.
 */

/**
 * The API's buckets and limits; scripts/source-guards.test.sh keeps each
 * equal to its copy in packages/plugin-health/src/context.ts.
 */
export const CONTEXT_BUCKET_UPPER = [
	50_000, 100_000, 150_000, 200_000, 300_000, 400_000, 600_000, 800_000,
] as const;
export const MAX_CONTEXT_TOKENS = 10_000_000;
export const MAX_COMPACTIONS = 64;
export const MAX_CONTEXT_COUNT = 1_000_000;
export const MAX_COMPACTION_MS = 3_600_000;

/** Claude Code's markers for a stopped turn: written as a user's text, never typed. */
const INTERRUPTED = new Set([
	"[Request interrupted by user]",
	"[Request interrupted by user for tool use]",
]);

export type ContextRecord =
	| {
			kind: "request";
			id: unknown;
			input: unknown;
			cache_creation: unknown;
			cache_read: unknown;
	  }
	| { kind: "prompt" }
	| {
			kind: "compaction";
			trigger: unknown;
			pre: unknown;
			post: unknown;
			ms: unknown;
	  };

export interface Compaction {
	trigger: "auto" | "manual" | "other";
	pre_tokens: number | null;
	post_tokens: number | null;
	duration_ms: number | null;
}

export interface SessionContext {
	requests: number;
	dropped: number;
	peak_tokens: number;
	buckets: number[];
	prompts_before_first_compaction: number | null;
	compactions: Compaction[];
	compactions_total: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Whether a user record's content is a prompt someone typed: a string, or
 * blocks with a text block and no tool result. The text is compared with
 * the two interruption markers and nothing else.
 */
function isPrompt(content: unknown): boolean {
	if (typeof content === "string") return !INTERRUPTED.has(content);
	if (!Array.isArray(content)) return false;
	let text = false;
	for (const block of content) {
		if (!isRecord(block)) continue;
		if (block.type === "tool_result") return false;
		if (block.type === "text" && !INTERRUPTED.has(block.text as string)) {
			text = true;
		}
	}
	return text;
}

/**
 * What one parsed transcript line may contribute, or null. A sidechain
 * record belongs to a subagent's context, not the session's, and is left out.
 * A meta record or a compaction's own summary is not a prompt.
 */
export function contextRecordOf(record: unknown): ContextRecord | null {
	if (!isRecord(record) || record.isSidechain === true) return null;
	const r = record;
	if (r.type === "assistant" && isRecord(r.message)) {
		const usage = r.message.usage;
		if (!isRecord(usage)) return null;
		return {
			kind: "request",
			id: r.message.id,
			input: usage.input_tokens,
			cache_creation: usage.cache_creation_input_tokens,
			cache_read: usage.cache_read_input_tokens,
		};
	}
	if (r.type === "system" && r.subtype === "compact_boundary") {
		const meta = isRecord(r.compactMetadata) ? r.compactMetadata : {};
		return {
			kind: "compaction",
			trigger: meta.trigger,
			pre: meta.preTokens,
			post: meta.postTokens,
			ms: meta.durationMs,
		};
	}
	if (
		r.type === "user" &&
		r.isMeta !== true &&
		r.isCompactSummary !== true &&
		isRecord(r.message) &&
		isPrompt(r.message.content)
	) {
		return { kind: "prompt" };
	}
	return null;
}

function count(value: unknown, cap: number): number | null {
	return Number.isSafeInteger(value) &&
		(value as number) >= 0 &&
		(value as number) <= cap
		? (value as number)
		: null;
}

function bucketOf(tokens: number): number {
	const i = CONTEXT_BUCKET_UPPER.findIndex((upper) => tokens < upper);
	return i === -1 ? CONTEXT_BUCKET_UPPER.length : i;
}

/** A request's context, or null when any of its three counts is unusable. */
function contextOf(r: Extract<ContextRecord, { kind: "request" }>) {
	const parts = [r.input, r.cache_creation, r.cache_read].map((v) =>
		count(v, MAX_CONTEXT_TOKENS),
	);
	if (parts.some((p) => p === null)) return null;
	const total = (parts as number[]).reduce((a, b) => a + b, 0);
	return total <= MAX_CONTEXT_TOKENS ? total : null;
}

const capped = (n: number) => Math.min(MAX_CONTEXT_COUNT, n);

/**
 * One session's context, in transcript order. Each request counts once: the
 * transcript repeats a request's usage on every content block, under one
 * message id, and the last one seen wins, as in usage.ts. A request with no
 * id can't be told from its repeats and is left out.
 *
 * Null when no request had usable counts, so "no context data" never reads
 * as an empty context.
 */
export function foldContext(
	records: Iterable<ContextRecord>,
): SessionContext | null {
	const requests = new Map<string, number | null>();
	let prompts = 0;
	let before: number | null = null;
	let total = 0;
	const compactions: Compaction[] = [];
	for (const r of records) {
		if (r.kind === "request") {
			if (typeof r.id !== "string" || r.id === "") continue;
			requests.set(r.id, contextOf(r));
		} else if (r.kind === "prompt") {
			prompts = capped(prompts + 1);
		} else {
			if (before === null) before = prompts;
			total = capped(total + 1);
			if (compactions.length >= MAX_COMPACTIONS) continue;
			compactions.push({
				trigger:
					r.trigger === "auto" || r.trigger === "manual" ? r.trigger : "other",
				pre_tokens: count(r.pre, MAX_CONTEXT_TOKENS),
				post_tokens: count(r.post, MAX_CONTEXT_TOKENS),
				// Rounded first: a time is the one number that may be fractional.
				duration_ms:
					typeof r.ms === "number" && Number.isFinite(r.ms)
						? count(Math.round(r.ms), MAX_COMPACTION_MS)
						: null,
			});
		}
	}

	const buckets = Array.from(
		{ length: CONTEXT_BUCKET_UPPER.length + 1 },
		() => 0,
	);
	let counted = 0;
	let dropped = 0;
	let peak = 0;
	for (const tokens of requests.values()) {
		if (tokens === null) {
			dropped = capped(dropped + 1);
			continue;
		}
		// Past the cap a request is no longer added anywhere, so the buckets
		// keep summing to `requests`.
		if (counted >= MAX_CONTEXT_COUNT) continue;
		counted += 1;
		buckets[bucketOf(tokens)] = (buckets[bucketOf(tokens)] ?? 0) + 1;
		peak = Math.max(peak, tokens);
	}
	if (counted === 0) return null;
	return {
		requests: counted,
		dropped,
		peak_tokens: peak,
		buckets,
		prompts_before_first_compaction: before,
		compactions,
		compactions_total: total,
	};
}
