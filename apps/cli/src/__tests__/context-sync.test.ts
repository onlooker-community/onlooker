import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { contextCommand } from "../commands/context";
import { sync } from "../commands/sync";
import { readConfig, writeConfig } from "../config";
import * as context_ from "../context";

/**
 * Context through `sync` (ONL-380): off opens no transcript for it and sends
 * nothing, on sends numbers from the main transcript only, off clears, and a
 * pending clear holds the data back.
 */

vi.mock("../context", async (importOriginal) => {
	const real = await importOriginal<typeof import("../context")>();
	return { ...real, contextRecordOf: vi.fn(real.contextRecordOf) };
});

afterEach(() => {
	vi.mocked(context_.contextRecordOf).mockClear();
	vi.restoreAllMocks();
});

/** A prompt's text, which must never leave the machine. */
const PROMPT = "Refactor /Users/ada/clients/acme/billing.ts";

const iso = (offset: number) =>
	new Date(Date.now() - 3_600_000 + offset * 1000).toISOString();

/** An event log with one session of 22 events. */
function setUp(env: NodeJS.ProcessEnv): void {
	const envelope = (type: string, at: number) => ({
		event_type: type,
		session_id: "s1",
		timestamp: iso(at),
		plugin: type.split(".")[0],
	});
	const lines = [
		envelope("session.start", 0),
		...Array.from({ length: 20 }, (_, i) => envelope("tool.shell.exec", 1 + i)),
		envelope("session.end", 60),
	];
	const logs = join(env.ONLOOKER_DIR as string, "logs");
	mkdirSync(logs, { recursive: true });
	writeFileSync(
		join(logs, "onlooker-events.jsonl"),
		`${lines.map((l) => JSON.stringify(l)).join("\n")}\n`,
	);
}

const assistant = (id: string, cacheRead: number) => ({
	type: "assistant",
	message: {
		id,
		usage: {
			input_tokens: 3,
			cache_creation_input_tokens: 0,
			cache_read_input_tokens: cacheRead,
			output_tokens: 1,
		},
	},
});

/** s1's main transcript, and a subagent's beside it that must not be read. */
function transcripts(env: NodeJS.ProcessEnv): void {
	const project = join(
		env.CLAUDE_CONFIG_DIR as string,
		"projects",
		"-Users-ada",
	);
	const subagents = join(project, "s1", "subagents");
	mkdirSync(subagents, { recursive: true });
	const lines = (...l: unknown[]) =>
		`${l.map((x) => JSON.stringify(x)).join("\n")}\n`;
	writeFileSync(
		join(project, "s1.jsonl"),
		lines(
			{ type: "user", message: { content: PROMPT } },
			assistant("m1", 300_000),
			{
				type: "system",
				subtype: "compact_boundary",
				compactMetadata: {
					trigger: "auto",
					preTokens: 366_004,
					postTokens: 5120,
					durationMs: 48_210,
				},
			},
			assistant("m2", 20_000),
		),
	);
	writeFileSync(
		join(subagents, "agent-a1.jsonl"),
		lines(assistant("sub", 700_000)),
	);
}

function linked(extra: Record<string, unknown> = {}): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = {
		ONLOOKER_DIR: mkdtempSync(join(tmpdir(), "onlooker-c-")),
		CLAUDE_CONFIG_DIR: mkdtempSync(join(tmpdir(), "onlooker-c-claude-")),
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
		if (path.endsWith("/machine/session-context")) {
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

const S1 = {
	requests: 2,
	dropped: 0,
	peak_tokens: 300_003,
	buckets: [1, 0, 0, 0, 0, 1, 0, 0, 0],
	prompts_before_first_compaction: 1,
	compactions: [
		{
			trigger: "auto",
			pre_tokens: 366_004,
			post_tokens: 5120,
			duration_ms: 48_210,
		},
	],
	compactions_total: 1,
};

describe("sync with context", () => {
	it("opens no transcript for it and sends nothing until turned on", async () => {
		const env = linked();
		setUp(env);
		transcripts(env);
		const fetchImpl = api();

		await sync({ env, fetchImpl });

		expect(context_.contextRecordOf).not.toHaveBeenCalled();
		const sent = sentSessions(fetchImpl);
		expect(sent).toHaveLength(1);
		expect("context" in sent[0]).toBe(false);
		expect(calls(fetchImpl, "/machine/session-context")).toHaveLength(0);
	});

	it("reads nothing when turned off, the same as never turned on", async () => {
		const env = linked({ context: false });
		setUp(env);
		transcripts(env);

		await sync({ env, fetchImpl: api() });

		expect(context_.contextRecordOf).not.toHaveBeenCalled();
	});

	it("sends numbers from the main transcript once on, and no text", async () => {
		const env = linked({ context: true });
		setUp(env);
		transcripts(env);
		const fetchImpl = api();

		const message = await sync({ env, fetchImpl });

		const [session] = sentSessions(fetchImpl);
		// The subagent's 700k request is not the session's context.
		expect(session.context).toEqual(S1);
		expect(sessionBodies(fetchImpl).join("")).not.toContain("acme");
		expect(message).toMatch(/^Reported 1 session, with context sizes\.$/m);
	});

	it("sends nothing for a session with no transcript, keeping what was stored", async () => {
		const env = linked({ context: true });
		setUp(env);
		const fetchImpl = api();

		await sync({ env, fetchImpl });

		expect("context" in sentSessions(fetchImpl)[0]).toBe(false);
	});

	it("clears through the API when turned off, then sends nothing", async () => {
		const env = linked({ context: true });
		setUp(env);
		transcripts(env);
		const off = api();

		await contextCommand("off", { env, fetchImpl: off as typeof fetch });
		expect(calls(off, "/machine/session-context")[0]?.[1].method).toBe(
			"DELETE",
		);

		const fetchImpl = api();
		await sync({ env, fetchImpl });
		expect("context" in (sentSessions(fetchImpl)[0] ?? {})).toBe(false);
		expect(context_.contextRecordOf).not.toHaveBeenCalled();
	});

	it("retries a pending clear first, and sends no context while it fails", async () => {
		const env = linked({ context: true, contextPending: "clear" });
		setUp(env);
		transcripts(env);
		const fetchImpl = api({ clear: 503 });

		const message = await sync({ env, fetchImpl });

		expect(calls(fetchImpl, "/machine/session-context")).toHaveLength(1);
		expect("context" in sentSessions(fetchImpl)[0]).toBe(false);
		expect(context_.contextRecordOf).not.toHaveBeenCalled();
		expect(message).toMatch(/Could not clear the context sizes/);
		expect(readConfig(env).contextPending).toBe("clear");
	});

	it("sends again once a pending clear succeeds", async () => {
		const env = linked({ context: true, contextPending: "clear" });
		setUp(env);
		transcripts(env);
		const fetchImpl = api();

		await sync({ env, fetchImpl });

		expect(calls(fetchImpl, "/machine/session-context")).toHaveLength(1);
		expect(readConfig(env).contextPending).toBeUndefined();
		expect(sentSessions(fetchImpl)[0].context).toEqual(S1);
	});
});
