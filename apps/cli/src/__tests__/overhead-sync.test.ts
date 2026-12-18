import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { overhead } from "../commands/overhead";
import { sync } from "../commands/sync";
import { readConfig, writeConfig } from "../config";
import * as calls_ from "../overhead";

/**
 * Overhead through `sync` (ONL-376): off reads no onlooker.llm.* payload and
 * sends nothing, on sends counts under fixed names only, off clears, a
 * pending clear holds the data back, and a nested call's tokens land in the
 * parent's overhead and never in anyone's usage.
 */

vi.mock("../overhead", async (importOriginal) => {
	const real = await importOriginal<typeof import("../overhead")>();
	return { ...real, overheadOf: vi.fn(real.overheadOf) };
});

afterEach(() => {
	vi.mocked(calls_.overheadOf).mockClear();
	vi.restoreAllMocks();
});

/** Text a payload might carry against the schema, which must never leave. */
const PROMPT = "Summarize /Users/ada/clients/acme/plan.md";
/** The nested session's id: a transcript on disk, never in the event log. */
const NESTED = "793b35ea-4d54-4dcb-aa86-ec0b60750269";
const HAIKU = "claude-haiku-4-5-20251001";

const iso = (offset: number) =>
	new Date(Date.now() - 3_600_000 + offset * 1000).toISOString();

const call = (outcome: string, tokens: number | null) => ({
	purpose: "intent_eval",
	outcome,
	model: HAIKU,
	input: tokens === null ? null : 3,
	cache_write_5m: tokens === null ? null : 0,
	cache_write_1h: tokens === null ? null : 3695,
	cache_read: tokens === null ? null : tokens,
	output: tokens === null ? null : 8,
	turns: tokens === null ? null : 1,
	duration_ms: 1530,
});

/** An event log with one session of 25 or more events: model calls, filler. */
function setUp(env: NodeJS.ProcessEnv, withCalls = true): void {
	const envelope = (
		type: string,
		at: number,
		payload?: object,
		plugin = type.split(".")[0],
	) => ({
		event_type: type,
		session_id: "s1",
		timestamp: iso(at),
		plugin,
		...(payload && { payload }),
	});
	const lines = [
		envelope("session.start", 0),
		...(withCalls
			? [
					envelope(
						"onlooker.llm.completed",
						1,
						{ ...call("ok", 15799), prompt: PROMPT },
						"compass",
					),
					envelope("onlooker.llm.completed", 2, call("ok", 15799), "compass"),
					envelope(
						"onlooker.llm.failed",
						3,
						call("timed_out", null),
						"compass",
					),
				]
			: []),
		...Array.from({ length: 20 }, (_, i) =>
			envelope("tool.shell.exec", 10 + i),
		),
		envelope("session.end", 60),
	];
	const logs = join(env.ONLOOKER_DIR as string, "logs");
	mkdirSync(logs, { recursive: true });
	writeFileSync(
		join(logs, "onlooker-events.jsonl"),
		`${lines.map((l) => JSON.stringify(l)).join("\n")}\n`,
	);
}

/** One transcript line with usage, as Claude Code writes it. */
const assistant = (id: string, model: string, input: number) =>
	JSON.stringify({
		type: "assistant",
		message: {
			id,
			model,
			usage: {
				input_tokens: input,
				cache_creation_input_tokens: 0,
				cache_creation: {
					ephemeral_5m_input_tokens: 0,
					ephemeral_1h_input_tokens: 0,
				},
				cache_read_input_tokens: 0,
				output_tokens: 1,
			},
		},
	});

function linked(extra: Record<string, unknown> = {}): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = {
		ONLOOKER_DIR: mkdtempSync(join(tmpdir(), "onlooker-o-")),
		CLAUDE_CONFIG_DIR: mkdtempSync(join(tmpdir(), "onlooker-o-claude-")),
	};
	writeConfig(
		{ apiBaseUrl: "https://api.onlooker.dev", machineToken: "tok", ...extra },
		env,
	);
	return env;
}

type Call = [url: unknown, init: { body?: string; method?: string }];

function api(over: { clear?: number } = {}) {
	return vi.fn().mockImplementation(async (url: unknown, init: Call[1]) => {
		const path = String(url);
		const answer = (status: number, body: unknown) => ({
			ok: status < 400,
			status,
			json: async () => body,
		});
		if (path.endsWith("/machine/session-overhead")) {
			return answer(over.clear ?? 200, { cleared: 2 });
		}
		if (path.endsWith("/machine/lesson-triggers")) {
			return answer(200, { triggers: [] });
		}
		if (path.includes("since=")) {
			return answer(200, { lessons: [], cursor: 0, has_more: false });
		}
		if (path.endsWith("/lessons") && init.method === "POST") {
			return answer(200, { results: [] });
		}
		return answer(200, { ok: true });
	});
}

const calls = (fetchImpl: ReturnType<typeof api>, suffix: string) =>
	(fetchImpl.mock.calls as Call[]).filter(([url]) =>
		String(url).endsWith(suffix),
	);

const sessionBodies = (fetchImpl: ReturnType<typeof api>) =>
	calls(fetchImpl, "/machine/sessions").map(([, init]) => init.body ?? "");

const sentSessions = (fetchImpl: ReturnType<typeof api>) =>
	sessionBodies(fetchImpl).flatMap(
		(body) => JSON.parse(body).sessions,
	) as Array<Record<string, unknown>>;

const COMPASS = {
	compass: {
		intent_eval: {
			[HAIKU]: {
				ok: 2,
				failed: 0,
				timed_out: 1,
				skipped: 0,
				unmeasured: 1,
				input: 6,
				cache_write_5m: 0,
				cache_write_1h: 7390,
				cache_read: 31598,
				output: 16,
			},
		},
	},
};

describe("sync with overhead", () => {
	it("reads no onlooker.llm.* payload and sends nothing until turned on", async () => {
		const env = linked();
		setUp(env);
		const fetchImpl = api();

		await sync({ env, fetchImpl });

		expect(calls_.overheadOf).not.toHaveBeenCalled();
		const sent = sentSessions(fetchImpl);
		expect(sent).toHaveLength(1);
		expect("overhead" in sent[0]).toBe(false);
		expect(calls(fetchImpl, "/machine/session-overhead")).toHaveLength(0);
		expect(sessionBodies(fetchImpl).join("")).not.toContain("intent_eval");
	});

	it("reads nothing when turned off, the same as never turned on", async () => {
		const env = linked({ overhead: false });
		setUp(env);

		await sync({ env, fetchImpl: api() });

		expect(calls_.overheadOf).not.toHaveBeenCalled();
	});

	it("sends counts by plugin, purpose and model once on, and no text", async () => {
		const env = linked({ overhead: true });
		setUp(env);
		const fetchImpl = api();

		await sync({ env, fetchImpl });

		const [session] = sentSessions(fetchImpl);
		expect(session.overhead).toEqual(COMPASS);
		const body = sessionBodies(fetchImpl).join("");
		expect(body).not.toContain(PROMPT);
		expect(body).not.toContain("duration_ms");
		expect(body).not.toContain("1530");
	});

	it("sends null for a session with no call, so none never reads as zero", async () => {
		const env = linked({ overhead: true });
		setUp(env, false);
		const fetchImpl = api();

		await sync({ env, fetchImpl });

		expect(sentSessions(fetchImpl)[0].overhead).toBeNull();
	});

	// The invariant the category rests on (spec §1): a nested call's own
	// transcript is on disk under its own id, which no event carries, so
	// usage never reads it; its tokens reach only the parent's overhead.
	it("counts a nested call in the parent's overhead and in no one's usage", async () => {
		const env = linked({ overhead: true, usage: true });
		setUp(env);
		const config = env.CLAUDE_CONFIG_DIR as string;
		const parent = join(config, "projects", "-Users-ada-work");
		const nested = join(config, "projects", "-private-tmp-compass-eval");
		mkdirSync(parent, { recursive: true });
		mkdirSync(nested, { recursive: true });
		writeFileSync(join(parent, "s1.jsonl"), `${assistant("m1", HAIKU, 5)}\n`);
		writeFileSync(
			join(nested, `${NESTED}.jsonl`),
			`${assistant("m2", HAIKU, 99_999)}\n`,
		);
		const fetchImpl = api();

		await sync({ env, fetchImpl });

		const sent = sentSessions(fetchImpl);
		expect(sent.map((s) => s.session_id)).toEqual(["s1"]);
		expect(sent[0].usage).toEqual({
			[HAIKU]: {
				input: 5,
				cache_write_5m: 0,
				cache_write_1h: 0,
				cache_read: 0,
				output: 1,
			},
		});
		expect(sent[0].overhead).toEqual(COMPASS);
		expect(sessionBodies(fetchImpl).join("")).not.toContain("99999");
	});

	it("clears through the API when turned off, then sends nothing", async () => {
		const env = linked({ overhead: true });
		setUp(env);
		const off = api();

		await overhead("off", { env, fetchImpl: off as typeof fetch });
		expect(calls(off, "/machine/session-overhead")[0]?.[1].method).toBe(
			"DELETE",
		);

		const fetchImpl = api();
		await sync({ env, fetchImpl });
		expect("overhead" in (sentSessions(fetchImpl)[0] ?? {})).toBe(false);
		expect(calls_.overheadOf).not.toHaveBeenCalled();
	});

	it("retries a pending clear first, and sends no overhead while it fails", async () => {
		const env = linked({ overhead: true, overheadPending: "clear" });
		setUp(env);
		const fetchImpl = api({ clear: 503 });

		const message = await sync({ env, fetchImpl });

		expect(calls(fetchImpl, "/machine/session-overhead")).toHaveLength(1);
		expect("overhead" in sentSessions(fetchImpl)[0]).toBe(false);
		expect(calls_.overheadOf).not.toHaveBeenCalled();
		expect(message).toMatch(/Could not clear the overhead counts/);
		expect(readConfig(env).overheadPending).toBe("clear");
	});

	it("sends again once a pending clear succeeds", async () => {
		const env = linked({ overhead: true, overheadPending: "clear" });
		setUp(env);
		const fetchImpl = api();

		await sync({ env, fetchImpl });

		expect(calls(fetchImpl, "/machine/session-overhead")).toHaveLength(1);
		expect(readConfig(env).overheadPending).toBeUndefined();
		expect(sentSessions(fetchImpl)[0].overhead).toEqual(COMPASS);
	});
});
