import { describe, expect, it } from "vitest";
import {
	foldUsage,
	LONG_PROMPT_TOKENS,
	MAX_TOKENS,
	MAX_USAGE_KEYS,
	type UsageRecord,
} from "../usage";

/** One request's record, standard everything unless overridden. */
function record(overrides: Partial<UsageRecord> = {}): UsageRecord {
	return {
		id: "msg_1",
		model: "claude-opus-5-5",
		input_tokens: 10,
		cache_creation_input_tokens: 30,
		cache_write_5m: 10,
		cache_write_1h: 20,
		cache_read_input_tokens: 40,
		output_tokens: 50,
		speed: "standard",
		service_tier: "standard",
		inference_geo: "global",
		...overrides,
	};
}

describe("foldUsage", () => {
	it("counts each category, splitting cache writes by duration", () => {
		expect(foldUsage([record()])).toEqual({
			"claude-opus-5-5": {
				input: 10,
				cache_write_5m: 10,
				cache_write_1h: 20,
				cache_read: 40,
				output: 50,
			},
		});
	});

	// The transcript writes one record per content block, all with the same
	// message id and the same usage.
	it("counts a request once however many times its id appears", () => {
		const usage = foldUsage([
			record({ id: "msg_1" }),
			record({ id: "msg_1" }),
			record({ id: "msg_1" }),
			record({ id: "msg_2", output_tokens: 5 }),
		]);
		expect(usage?.["claude-opus-5-5"].output).toBe(55);
	});

	it("keeps a repeated id's last record, in case a streamed one grew", () => {
		const usage = foldUsage([
			record({ output_tokens: 1 }),
			record({ output_tokens: 9 }),
		]);
		expect(usage?.["claude-opus-5-5"].output).toBe(9);
	});

	it("leaves out a record with no id, which can't be told from its repeats", () => {
		expect(foldUsage([record({ id: undefined }), record({ id: "" })])).toBe(
			null,
		);
	});

	it("counts a record with no usable model as unknown", () => {
		const usage = foldUsage([
			record({ id: "a", model: undefined }),
			record({ id: "b", model: "Not A Model" }),
		]);
		expect(Object.keys(usage ?? {})).toEqual(["unknown"]);
		expect(usage?.unknown.output).toBe(100);
	});

	it("ignores a count that isn't a non-negative whole number", () => {
		const usage = foldUsage([
			record({
				input_tokens: -5,
				cache_read_input_tokens: 1.5,
				output_tokens: "50",
				cache_write_5m: Number.NaN,
				cache_write_1h: null,
				cache_creation_input_tokens: Number.POSITIVE_INFINITY,
			}),
		]);
		// Nothing counted is nothing sent.
		expect(usage).toBeNull();
	});

	it("clamps a session's category at the API's cap", () => {
		const usage = foldUsage([
			record({ id: "a", output_tokens: MAX_TOKENS }),
			record({ id: "b", output_tokens: MAX_TOKENS }),
		]);
		expect(usage?.["claude-opus-5-5"].output).toBe(MAX_TOKENS);
	});

	it("is null for a session with no usage, never a zero", () => {
		expect(foldUsage([])).toBeNull();
		expect(
			foldUsage([
				record({
					input_tokens: 0,
					cache_creation_input_tokens: 0,
					cache_write_5m: 0,
					cache_write_1h: 0,
					cache_read_input_tokens: 0,
					output_tokens: 0,
				}),
			]),
		).toBeNull();
	});

	describe("variants", () => {
		const keyOf = (overrides: Partial<UsageRecord>) =>
			Object.keys(foldUsage([record(overrides)]) ?? {});

		it("marks a prompt over the threshold long", () => {
			expect(
				keyOf({
					input_tokens: LONG_PROMPT_TOKENS - 70,
					cache_read_input_tokens: 41,
				}),
			).toEqual(["claude-opus-5-5@long"]);
			expect(
				keyOf({
					input_tokens: LONG_PROMPT_TOKENS - 70,
					cache_read_input_tokens: 40,
				}),
			).toEqual(["claude-opus-5-5"]);
		});

		it("marks fast mode and US-only inference, sorted", () => {
			expect(keyOf({ speed: "fast", inference_geo: "us" })).toEqual([
				"claude-opus-5-5@fast+us",
			]);
		});

		it("marks a modifier it doesn't know as other, never priced", () => {
			expect(keyOf({ speed: "turbo" })).toEqual(["claude-opus-5-5@other"]);
			expect(keyOf({ service_tier: "priority" })).toEqual([
				"claude-opus-5-5@other",
			]);
			expect(keyOf({ inference_geo: "eu" })).toEqual(["claude-opus-5-5@other"]);
		});

		it("treats an absent modifier as standard", () => {
			expect(
				keyOf({
					speed: undefined,
					service_tier: undefined,
					inference_geo: undefined,
				}),
			).toEqual(["claude-opus-5-5"]);
		});

		it("keeps cache writes with no duration split, unpriced", () => {
			const usage = foldUsage([
				record({ cache_write_5m: undefined, cache_write_1h: undefined }),
			]);
			expect(usage).toEqual({
				"claude-opus-5-5@other": {
					input: 10,
					cache_write_5m: 30,
					cache_write_1h: 0,
					cache_read: 40,
					output: 50,
				},
			});
		});
	});

	it("merges past the key cap into one unknown key, keeping every token", () => {
		const records = Array.from({ length: MAX_USAGE_KEYS + 5 }, (_, i) =>
			record({ id: `m${i}`, model: `model-${i}`, output_tokens: i + 1 }),
		);
		const usage = foldUsage(records) ?? {};
		expect(Object.keys(usage)).toHaveLength(MAX_USAGE_KEYS);
		const total = Object.values(usage).reduce(
			(sum, counts) =>
				sum +
				counts.input +
				counts.cache_write_5m +
				counts.cache_write_1h +
				counts.cache_read +
				counts.output,
			0,
		);
		const expected = records.reduce(
			(sum, r) => sum + 10 + 30 + 40 + (r.output_tokens as number),
			0,
		);
		expect(total).toBe(expected);
		expect(usage).toHaveProperty("unknown@other");
	});
});
