import { describe, expect, it } from "vitest";
import {
	type AgentLine,
	agentLineOf,
	agentOf,
	foldSubagents,
	MAX_SUBAGENT_KEYS,
	MAX_SUBAGENT_MS,
	metaOf,
	OTHER_AGENT,
	type SubagentRun,
} from "../subagents";
import { narrow } from "../transcripts";

/**
 * The subagents fold (ONL-382): agent names from a closed list, finished
 * from the meta file, a time only for a finished run, and usage per agent
 * under the same keys as a session's.
 */

const T0 = Date.parse("2026-12-20T10:00:00.000Z");

/** A line at `seconds` after T0, with a request's usage when `id` is given. */
function line(seconds: number, id?: string, model = "claude-opus-5-5") {
	return agentLineOf(
		{
			type: id ? "assistant" : "user",
			timestamp: new Date(T0 + seconds * 1000).toISOString(),
			message: id
				? {
						id,
						model,
						content: [{ type: "text", text: "a reply about acme" }],
						usage: {
							input_tokens: 10,
							cache_creation_input_tokens: 0,
							cache_read_input_tokens: 100,
							output_tokens: 5,
						},
					}
				: { content: "a prompt about acme" },
		},
		narrow,
	);
}

function run(
	agentType: unknown,
	finished: unknown,
	lines: AgentLine[],
): SubagentRun {
	return { meta: { agentType, finished }, lines };
}

describe("metaOf", () => {
	it("keeps only the agent type and whether it finished", () => {
		expect(
			metaOf({
				agentType: "Explore",
				finished: true,
				description: "look through acme's billing",
				toolUseId: "toolu_1",
			}),
		).toEqual({ agentType: "Explore", finished: true });
		expect(metaOf("nope")).toBeNull();
	});
});

describe("agentOf", () => {
	it("keeps a listed name and counts any other as (other)", () => {
		expect(agentOf("general-purpose")).toBe("general-purpose");
		expect(agentOf("tribunal:tribunal-actor")).toBe("tribunal:tribunal-actor");
		expect(agentOf("acme-billing-review")).toBe(OTHER_AGENT);
		expect(agentOf(undefined)).toBe(OTHER_AGENT);
	});
});

describe("agentLineOf", () => {
	it("reads a top-level timestamp and nothing else of the line", () => {
		expect(line(5)).toEqual({ at: T0 + 5000, usage: null });
		expect(agentLineOf({ timestamp: "not a time" }, narrow).at).toBeNull();
	});
});

describe("foldSubagents", () => {
	it("is null for a session that ran no agent", () => {
		expect(foldSubagents([])).toBeNull();
	});

	it("counts runs by agent, times finished ones, and folds their usage", () => {
		const folded = foldSubagents([
			run("general-purpose", true, [line(0), line(30, "a"), line(50)]),
			run("general-purpose", true, [line(0), line(280, "b")]),
			run("general-purpose", false, [line(0), line(9000, "c")]),
		]);
		const gp = folded?.["general-purpose"];
		expect(gp).toMatchObject({ runs: 3, finished: 2, unfinished: 1 });
		expect(gp?.duration).toMatchObject({
			runs: 2,
			sum_ms: 330_000,
			min_ms: 50_000,
			max_ms: 280_000,
		});
		expect(gp?.duration?.buckets.reduce((a, b) => a + b, 0)).toBe(2);
		expect(gp?.usage).toEqual({
			"claude-opus-5-5": {
				input: 30,
				cache_write_5m: 0,
				cache_write_1h: 0,
				cache_read: 300,
				output: 15,
			},
		});
	});

	it("counts an unlisted name, and a run with no meta file, as (other)", () => {
		const folded = foldSubagents([
			run("acme-billing-review", true, [line(0), line(10)]),
			{ meta: null, lines: [line(0), line(10)] },
		]);
		expect(Object.keys(folded ?? {})).toEqual([OTHER_AGENT]);
		// The run with no meta file is neither finished nor unfinished.
		expect(folded?.[OTHER_AGENT]).toMatchObject({
			runs: 2,
			finished: 1,
			unfinished: 0,
		});
		expect(folded?.[OTHER_AGENT].duration?.runs).toBe(1);
	});

	it("gives no time to a run with one timestamp, or one longer than a day", () => {
		const folded = foldSubagents([
			run("Plan", true, [line(0)]),
			run("Plan", true, [line(0), line(MAX_SUBAGENT_MS / 1000 + 1)]),
		]);
		expect(folded?.Plan).toMatchObject({ runs: 2, finished: 2 });
		expect(folded?.Plan.duration).toBeNull();
		expect(folded?.Plan.usage).toBeNull();
	});

	it("keeps a run of up to a day", () => {
		const folded = foldSubagents([
			run("Plan", true, [line(0), line(MAX_SUBAGENT_MS / 1000)]),
		]);
		expect(folded?.Plan.duration?.max_ms).toBe(MAX_SUBAGENT_MS);
	});

	it("merges usage past the key cap into unknown@other", () => {
		const lines = Array.from({ length: MAX_SUBAGENT_KEYS + 2 }, (_, i) =>
			line(i, `m${i}`, `model-${i}`),
		);
		const usage = foldSubagents([run("Explore", true, lines)])?.Explore.usage;
		expect(Object.keys(usage ?? {})).toHaveLength(MAX_SUBAGENT_KEYS);
		expect(usage?.["unknown@other"]).toMatchObject({ input: 30, output: 15 });
	});
});
