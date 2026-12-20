import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	type ContextRecord,
	contextRecordOf,
	foldContext,
	MAX_COMPACTION_MS,
	MAX_COMPACTIONS,
	MAX_CONTEXT_TOKENS,
} from "../context";
import { readSessionContext } from "../transcripts";

/** A prompt's text, which must never leave the fold. */
const PROMPT = "Refactor /Users/ada/clients/acme/billing.ts";

const assistant = (
	id: string,
	input: number,
	cacheRead = 0,
	extra: object = {},
) => ({
	type: "assistant",
	...extra,
	message: {
		id,
		model: "claude-opus-5-5",
		content: [{ type: "text", text: "a reply" }],
		usage: {
			input_tokens: input,
			cache_creation_input_tokens: 0,
			cache_read_input_tokens: cacheRead,
			output_tokens: 10,
		},
	},
});

const user = (content: unknown, extra: object = {}) => ({
	type: "user",
	...extra,
	message: { role: "user", content },
});

const boundary = (meta: object) => ({
	type: "system",
	subtype: "compact_boundary",
	compactMetadata: meta,
});

const records = (...lines: unknown[]) =>
	lines.map(contextRecordOf).filter((r): r is ContextRecord => r !== null);

describe("contextRecordOf", () => {
	it("keeps a request's id and three token counts, nothing of its reply", () => {
		expect(contextRecordOf(assistant("m1", 3, 9000))).toEqual({
			kind: "request",
			id: "m1",
			input: 3,
			cache_creation: 0,
			cache_read: 9000,
		});
	});

	it("keeps only a compaction's trigger, sizes and time", () => {
		expect(
			contextRecordOf(
				boundary({
					trigger: "auto",
					preTokens: 366_004,
					postTokens: 5120,
					durationMs: 48_210,
					preservedSegment: { summary: PROMPT },
				}),
			),
		).toEqual({
			kind: "compaction",
			trigger: "auto",
			pre: 366_004,
			post: 5120,
			ms: 48_210,
		});
	});

	it("keeps that a prompt happened, and not its text", () => {
		expect(contextRecordOf(user(PROMPT))).toEqual({ kind: "prompt" });
		expect(contextRecordOf(user([{ type: "text", text: PROMPT }]))).toEqual({
			kind: "prompt",
		});
	});

	it("does not count a tool result, a meta record or a compaction summary as a prompt", () => {
		expect(
			contextRecordOf(
				user([{ type: "tool_result", tool_use_id: "t1", content: "ok" }]),
			),
		).toBeNull();
		expect(contextRecordOf(user(PROMPT, { isMeta: true }))).toBeNull();
		expect(
			contextRecordOf(user(PROMPT, { isCompactSummary: true })),
		).toBeNull();
	});

	it("does not count Claude Code's interruption markers as prompts", () => {
		expect(contextRecordOf(user("[Request interrupted by user]"))).toBeNull();
		expect(
			contextRecordOf(
				user([
					{ type: "text", text: "[Request interrupted by user for tool use]" },
				]),
			),
		).toBeNull();
	});

	it("leaves out a sidechain's records, which are a subagent's context", () => {
		expect(
			contextRecordOf(assistant("m1", 3, 0, { isSidechain: true })),
		).toBeNull();
		expect(contextRecordOf(user(PROMPT, { isSidechain: true }))).toBeNull();
	});
});

describe("foldContext", () => {
	it("is null when no request had usable counts", () => {
		expect(foldContext([])).toBeNull();
		expect(foldContext(records(user(PROMPT)))).toBeNull();
	});

	it("counts each request once, the last record of its id winning", () => {
		const context = foldContext(
			records(assistant("m1", 3, 10_000), assistant("m1", 3, 60_000)),
		);
		expect(context?.requests).toBe(1);
		expect(context?.peak_tokens).toBe(60_003);
		expect(context?.buckets[1]).toBe(1);
	});

	it("leaves out a request with no id, which can't be told from its repeats", () => {
		const context = foldContext(
			records(assistant("m1", 3), { ...assistant("", 900_000) }),
		);
		expect(context?.requests).toBe(1);
		expect(context?.peak_tokens).toBe(3);
	});

	it("buckets each request by its context, input plus cache writes and reads", () => {
		const context = foldContext(
			records(
				assistant("a", 10, 49_990),
				assistant("b", 0, 199_999),
				assistant("c", 0, 200_000),
				assistant("d", 0, 812_000),
			),
		);
		expect(context?.buckets).toEqual([0, 1, 0, 1, 1, 0, 0, 0, 1]);
		expect(context?.peak_tokens).toBe(812_000);
	});

	it("drops a request with an unusable or oversized count, and counts it", () => {
		const context = foldContext(
			records(
				assistant("a", 10),
				assistant("b", -1),
				// Each count is in range; their sum is one over.
				assistant("c", 1, MAX_CONTEXT_TOKENS),
				{
					type: "assistant",
					message: { id: "d", usage: { input_tokens: "12" } },
				},
			),
		);
		expect(context).toMatchObject({ requests: 1, dropped: 3, peak_tokens: 10 });
	});

	it("counts prompts before the first compaction, in transcript order", () => {
		const context = foldContext(
			records(
				user(PROMPT),
				assistant("a", 10),
				user(PROMPT),
				boundary({ trigger: "auto", preTokens: 300_000, postTokens: 4000 }),
				user(PROMPT),
				boundary({ trigger: "manual", preTokens: 200_000, postTokens: 3000 }),
			),
		);
		expect(context?.prompts_before_first_compaction).toBe(2);
		expect(context?.compactions_total).toBe(2);
		expect(context?.compactions.map((c) => c.trigger)).toEqual([
			"auto",
			"manual",
		]);
	});

	it("says null before a first compaction that never happened", () => {
		const context = foldContext(records(user(PROMPT), assistant("a", 10)));
		expect(context?.prompts_before_first_compaction).toBeNull();
		expect(context?.compactions).toEqual([]);
		expect(context?.compactions_total).toBe(0);
	});

	it("keeps a compaction whose numbers are out of range, as null", () => {
		const context = foldContext(
			records(
				assistant("a", 10),
				boundary({
					trigger: "reflex",
					preTokens: MAX_CONTEXT_TOKENS + 1,
					postTokens: "5120",
					durationMs: MAX_COMPACTION_MS + 1,
				}),
				{ type: "system", subtype: "compact_boundary" },
			),
		);
		expect(context?.compactions).toEqual([
			{
				trigger: "other",
				pre_tokens: null,
				post_tokens: null,
				duration_ms: null,
			},
			{
				trigger: "other",
				pre_tokens: null,
				post_tokens: null,
				duration_ms: null,
			},
		]);
	});

	it("rounds a fractional compaction time", () => {
		const context = foldContext(
			records(
				assistant("a", 10),
				boundary({ trigger: "auto", durationMs: 1.6 }),
			),
		);
		expect(context?.compactions[0]?.duration_ms).toBe(2);
	});

	it("lists the first compactions up to the cap and counts them all", () => {
		const many = Array.from({ length: MAX_COMPACTIONS + 6 }, () =>
			boundary({ trigger: "auto", preTokens: 300_000, postTokens: 4000 }),
		);
		const context = foldContext(records(assistant("a", 10), ...many));
		expect(context?.compactions).toHaveLength(MAX_COMPACTIONS);
		expect(context?.compactions_total).toBe(MAX_COMPACTIONS + 6);
	});

	it("sends no text of a prompt, a reply or a summary", () => {
		const context = foldContext(
			records(
				user(PROMPT),
				assistant("a", 10),
				boundary({ trigger: "auto", summary: PROMPT }),
			),
		);
		expect(JSON.stringify(context)).not.toContain("acme");
		expect(JSON.stringify(context)).not.toContain("a reply");
	});
});

describe("readSessionContext", () => {
	function transcripts() {
		const dir = mkdtempSync(join(tmpdir(), "onlooker-context-"));
		const main = join(dir, "s1.jsonl");
		const subagents = join(dir, "s1", "subagents");
		mkdirSync(subagents, { recursive: true });
		const sub = join(subagents, "agent-a1.jsonl");
		const lines = (...l: unknown[]) =>
			`${l.map((x) => JSON.stringify(x)).join("\n")}\n`;
		writeFileSync(main, lines(user(PROMPT), assistant("m1", 3, 40_000)));
		writeFileSync(sub, lines(assistant("sub1", 0, 700_000)));
		return { main, sub };
	}

	it("reads the main transcript and never a subagent's", async () => {
		const { main, sub } = transcripts();
		const context = await readSessionContext([sub, main], "s1");
		expect(context).toMatchObject({ requests: 1, peak_tokens: 40_003 });
	});

	it("is undefined when the session has no main transcript, so what was stored stays", async () => {
		const { sub } = transcripts();
		expect(await readSessionContext([sub], "s1")).toBeUndefined();
	});

	it("is undefined when the main transcript can't be read", async () => {
		const dir = mkdtempSync(join(tmpdir(), "onlooker-context-"));
		mkdirSync(join(dir, "s1.jsonl"));
		expect(
			await readSessionContext([join(dir, "s1.jsonl")], "s1"),
		).toBeUndefined();
	});
});
