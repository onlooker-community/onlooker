import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { TTrigger } from "@onlooker/lesson-triggers";
import { describe, expect, it, vi } from "vitest";
import { type ApiClient, ApiError } from "../api";
import { CliError } from "../errors";
import {
	mergeTrigger,
	pullTriggers,
	readTriggerEntry,
	readTriggers,
	triggersPath,
	writeTriggers,
} from "../triggers";

const dir = () => ({
	ONLOOKER_DIR: mkdtempSync(join(tmpdir(), "onlooker-triggers-")),
});

function trigger(over: Partial<TTrigger> = {}): TTrigger {
	return {
		id: "01JABCDEFGHJKMNPQRSTVWXYZ0",
		lesson_id: "01JABCDEFGHJKMNPQRSTVWXYZ1",
		kind: "command",
		pattern: "git push",
		timing: "after",
		revision: 1,
		status: "active",
		author: "person",
		created_at: "2026-12-13T00:00:00.000Z",
		updated_at: "2026-12-13T00:00:00.000Z",
		...over,
	};
}

const clientListing = (triggers: unknown[]) =>
	({ listTriggers: vi.fn(async () => ({ triggers })) }) as unknown as ApiClient;

describe("the trigger file", () => {
	it("lives under the onlooker directory", () => {
		const env = dir();
		expect(triggersPath(env)).toBe(
			join(env.ONLOOKER_DIR, "triggers", "triggers.json"),
		);
	});

	it("readTriggers returns null for a missing file", () => {
		expect(readTriggers(dir())).toBeNull();
	});

	it("round-trips through writeTriggers", () => {
		const env = dir();
		const file = {
			pulled_at: "2026-12-13T01:00:00.000Z",
			triggers: [trigger()],
		};
		writeTriggers(file, env);
		expect(readTriggers(env)).toEqual(file);
	});

	it("readTriggers throws a CliError naming the path for bad JSON", () => {
		const env = dir();
		const path = triggersPath(env);
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, "{not json SECRET-BYTES");
		let caught: unknown;
		try {
			readTriggers(env);
		} catch (error) {
			caught = error;
		}
		expect(caught).toBeInstanceOf(CliError);
		expect((caught as Error).message).toContain(path);
		expect((caught as Error).message).not.toContain("SECRET-BYTES");
	});

	it("readTriggers throws a CliError for an entry that is not a trigger, without echoing it", () => {
		const env = dir();
		const path = triggersPath(env);
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(
			path,
			JSON.stringify({
				pulled_at: "",
				triggers: [trigger({ pattern: "SECRET-PATTERN", revision: 0 })],
			}),
		);
		let caught: unknown;
		try {
			readTriggers(env);
		} catch (error) {
			caught = error;
		}
		expect(caught).toBeInstanceOf(CliError);
		expect((caught as Error).message).toContain(path);
		expect((caught as Error).message).not.toContain("SECRET-PATTERN");
	});

	it("readTriggers keeps an entry with a key this version does not know", () => {
		const env = dir();
		const path = triggersPath(env);
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(
			path,
			JSON.stringify({
				pulled_at: "",
				triggers: [{ ...trigger(), owner: "someone" }],
			}),
		);
		expect(readTriggers(env)?.triggers).toEqual([trigger()]);
	});

	it("readTriggers skips an entry of a timing or kind this version does not know", () => {
		const env = dir();
		const path = triggersPath(env);
		mkdirSync(dirname(path), { recursive: true });
		const kept = trigger({ id: "01JABCDEFGHJKMNPQRSTVWXYZ3" });
		writeFileSync(
			path,
			JSON.stringify({
				pulled_at: "",
				triggers: [
					{ ...trigger(), timing: "before" },
					{ ...trigger({ id: "01JABCDEFGHJKMNPQRSTVWXYZ2" }), kind: "prompt" },
					kept,
				],
			}),
		);
		expect(readTriggers(env)?.triggers).toEqual([kept]);
	});
});

describe("readTriggerEntry", () => {
	it("reads a trigger, skips a new kind or timing, and refuses the rest", () => {
		expect(readTriggerEntry(trigger())).toEqual({
			kind: "trigger",
			trigger: trigger(),
		});
		expect(readTriggerEntry({ ...trigger(), timing: "before" })).toEqual({
			kind: "unknown",
		});
		expect(readTriggerEntry({ ...trigger(), kind: "prompt" })).toEqual({
			kind: "unknown",
		});
		expect(readTriggerEntry({ ...trigger(), revision: 0 })).toEqual({
			kind: "invalid",
		});
		expect(readTriggerEntry(null)).toEqual({ kind: "invalid" });
		expect(readTriggerEntry("trigger")).toEqual({ kind: "invalid" });
	});
});

describe("pullTriggers", () => {
	it("writes every trigger and the pull time", async () => {
		const env = dir();
		const triggers = [trigger(), trigger({ id: "01JABCDEFGHJKMNPQRSTVWXYZ2" })];
		const result = await pullTriggers(
			clientListing(triggers),
			env,
			() => new Date("2026-12-13T02:00:00.000Z"),
		);
		expect(result).toEqual({ kind: "pulled", count: 2, skipped: 0 });
		expect(readTriggers(env)).toEqual({
			pulled_at: "2026-12-13T02:00:00.000Z",
			triggers,
		});
	});

	it("a failed pull leaves the previous file byte-identical and reports failed", async () => {
		const env = dir();
		writeTriggers(
			{ pulled_at: "2026-12-13T01:00:00.000Z", triggers: [trigger()] },
			env,
		);
		const before = readFileSync(triggersPath(env), "utf8");
		const client = {
			listTriggers: vi.fn(async () => {
				throw new ApiError({ kind: "transient", message: "offline" });
			}),
		} as unknown as ApiClient;
		const result = await pullTriggers(client, env);
		expect(result).toEqual({ kind: "failed", message: "offline" });
		expect(readFileSync(triggersPath(env), "utf8")).toBe(before);
	});

	it("reports a response with a malformed trigger as failed and writes nothing", async () => {
		const env = dir();
		const client = clientListing([{ ...trigger(), revision: 0 }]);
		const result = await pullTriggers(client, env);
		expect(result.kind).toBe("failed");
		expect(readTriggers(env)).toBeNull();
	});

	it("skips a trigger of a timing or kind this version does not know, and writes the rest", async () => {
		const env = dir();
		const kept = trigger({ id: "01JABCDEFGHJKMNPQRSTVWXYZ3" });
		const client = clientListing([
			{ ...trigger(), timing: "before" },
			{ ...trigger({ id: "01JABCDEFGHJKMNPQRSTVWXYZ2" }), kind: "prompt" },
			{ ...kept, owner: "someone" },
		]);
		const result = await pullTriggers(client, env);
		expect(result).toEqual({ kind: "pulled", count: 1, skipped: 2 });
		expect(readTriggers(env)?.triggers).toEqual([kept]);
	});

	it("reports a response without a trigger list as failed and leaves the file alone", async () => {
		const env = dir();
		writeTriggers({ pulled_at: "", triggers: [trigger()] }, env);
		const before = readFileSync(triggersPath(env), "utf8");
		const client = {
			listTriggers: vi.fn(async () => ({ items: [] })),
		} as unknown as ApiClient;
		const result = await pullTriggers(client, env);
		expect(result.kind).toBe("failed");
		expect(readFileSync(triggersPath(env), "utf8")).toBe(before);
	});
});

describe("mergeTrigger", () => {
	it("replaces by id and appends new ids", () => {
		const env = dir();
		const a = trigger();
		writeTriggers(
			{ pulled_at: "2026-12-13T01:00:00.000Z", triggers: [a] },
			env,
		);

		const edited = trigger({ pattern: "git pull", revision: 2 });
		mergeTrigger(edited, env);
		const b = trigger({ id: "01JABCDEFGHJKMNPQRSTVWXYZ2" });
		mergeTrigger(b, env);

		expect(readTriggers(env)).toEqual({
			pulled_at: "2026-12-13T01:00:00.000Z",
			triggers: [edited, b],
		});
	});

	it("writes a file with an empty pulled_at when there is none", () => {
		const env = dir();
		mergeTrigger(trigger(), env);
		expect(readTriggers(env)).toEqual({ pulled_at: "", triggers: [trigger()] });
	});
});
