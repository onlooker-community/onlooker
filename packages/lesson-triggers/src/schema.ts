import { z } from "zod";

export const MAX_PATTERN_LENGTH = 200;
export const MAX_ACTIVE_PER_LESSON = 20;

const MAX_COMMAND_WORDS = 8;
const MAX_WILDCARD_RUNS = 3;

/** ULID in Crockford base32, the same shape the lesson contract uses. */
const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

export const ZTriggerKind = z.enum(["file", "command"]);
export type TTriggerKind = z.infer<typeof ZTriggerKind>;

export const ZTriggerStatus = z.enum(["active", "retired"]);
export type TTriggerStatus = z.infer<typeof ZTriggerStatus>;

export const ZTriggerAuthor = z.enum(["person", "librarian"]);
export type TTriggerAuthor = z.infer<typeof ZTriggerAuthor>;

export const ZTiming = z.literal("after");
export type TTiming = z.infer<typeof ZTiming>;

const TRIGGER_SHAPE = {
	id: z.string().regex(ULID),
	lesson_id: z.string().regex(ULID),
	kind: ZTriggerKind,
	pattern: z.string().min(1).max(MAX_PATTERN_LENGTH),
	timing: ZTiming,
	revision: z.number().int().positive(),
	status: ZTriggerStatus,
	author: ZTriggerAuthor,
	created_at: z.string().datetime(),
	updated_at: z.string().datetime(),
};

/** What the API stores and sends: exactly these keys, nothing else. */
export const ZTrigger = z.object(TRIGGER_SHAPE).strict();
export type TTrigger = z.infer<typeof ZTrigger>;

/**
 * The same record, read by a client that may be older than the API.
 *
 * Keys this version does not know are dropped rather than refused, so a field
 * the API adds later (an owner, once sharing exists) leaves an older CLI
 * reading the triggers it does understand.
 */
export const ZTriggerRecord = z.object(TRIGGER_SHAPE);

/** The ULID shape a trigger's and a lesson's ids have. */
export function isUlid(value: unknown): value is string {
	return typeof value === "string" && ULID.test(value);
}

export type PatternResult =
	| { ok: true; pattern: string }
	| { ok: false; reason: string };

// Characters a shell gives meaning to. A command pattern is matched against a
// split segment, so none of them could ever appear in what it is compared to.
const SHELL_SYNTAX = /['"`;&|<>$]/;

/**
 * Trim a pattern and check it against the limits for its kind.
 *
 * A refusal's `reason` never repeats the pattern: it can reach a log or an
 * error report, and a pattern is whatever a person typed.
 */
export function validatePattern(
	kind: TTriggerKind,
	raw: string,
): PatternResult {
	const pattern = raw.trim();

	if (pattern === "") return { ok: false, reason: "the pattern is empty" };
	if (pattern.length > MAX_PATTERN_LENGTH) {
		return {
			ok: false,
			reason: `the pattern is longer than ${MAX_PATTERN_LENGTH} characters`,
		};
	}

	// Each wildcard run can backtrack, so the count bounds how long a pattern
	// can take against a long, non-matching input.
	if ((pattern.match(/\*+/g) ?? []).length > MAX_WILDCARD_RUNS) {
		return {
			ok: false,
			reason: `a pattern has at most ${MAX_WILDCARD_RUNS} wildcards`,
		};
	}

	if (kind === "file") {
		if (/\*{3,}/.test(pattern)) {
			return {
				ok: false,
				reason: 'a file pattern uses "*" or "**", not longer runs of stars',
			};
		}
		if (pattern.startsWith("/") || pattern.startsWith("./")) {
			return {
				ok: false,
				reason:
					'a file pattern is relative to the repository, with no leading "/" or "./"',
			};
		}
		return { ok: true, pattern };
	}

	if (SHELL_SYNTAX.test(pattern)) {
		return {
			ok: false,
			reason:
				"a command pattern is one plain command, without quotes or shell syntax",
		};
	}
	if (pattern.split(/\s+/).length > MAX_COMMAND_WORDS) {
		return {
			ok: false,
			reason: `a command pattern is at most ${MAX_COMMAND_WORDS} words`,
		};
	}
	return { ok: true, pattern };
}
