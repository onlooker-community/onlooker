import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { subagentsCommand } from "../commands/subagents";
import { sync } from "../commands/sync";
import { readConfig, writeConfig } from "../config";
import * as subagents_ from "../subagents";

/**
 * Subagents through `sync` (ONL-382): off opens no subagent file and sends
 * nothing, on sends numbers by agent and never a description or a name off
 * the list, off clears, and a pending clear holds the data back.
 */

vi.mock("../subagents", async (importOriginal) => {
	const real = await importOriginal<typeof import("../subagents")>();
	return {
		...real,
		metaOf: vi.fn(real.metaOf),
		agentLineOf: vi.fn(real.agentLineOf),
	};
});

afterEach(() => {
	vi.mocked(subagents_.metaOf).mockClear();
	vi.mocked(subagents_.agentLineOf).mockClear();
	vi.restoreAllMocks();
});

/** What must never leave the machine. */
const SECRET = "acme";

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

const assistant = (id: string, at: number) => ({
	type: "assistant",
	timestamp: iso(at),
	message: {
		id,
		model: "claude-opus-5-5",
		content: [{ type: "text", text: `${SECRET} reply` }],
		usage: {
			input_tokens: 3,
			cache_creation_input_tokens: 0,
			cache_read_input_tokens: 100,
			output_tokens: 1,
		},
	},
});

/** s1's main transcript, and two agents: one listed, one named privately. */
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
		lines({ type: "user", timestamp: iso(0), message: { content: SECRET } }),
	);
	writeFileSync(
		join(subagents, "agent-a1.jsonl"),
		lines(
			{ type: "user", timestamp: iso(1), message: { content: SECRET } },
			assistant("m1", 31),
		),
	);
	writeFileSync(
		join(subagents, "agent-a1.meta.json"),
		JSON.stringify({
			agentType: "Explore",
			finished: true,
			description: `look through ${SECRET}`,
		}),
	);
	writeFileSync(join(subagents, "agent-a2.jsonl"), lines(assistant("m2", 5)));
	writeFileSync(
		join(subagents, "agent-a2.meta.json"),
		JSON.stringify({ agentType: `${SECRET}-review`, finished: false }),
	);
}

function linked(extra: Record<string, unknown> = {}): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = {
		ONLOOKER_DIR: mkdtempSync(join(tmpdir(), "onlooker-s-")),
		CLAUDE_CONFIG_DIR: mkdtempSync(join(tmpdir(), "onlooker-s-claude-")),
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
		if (path.endsWith("/machine/session-subagents")) {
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

const USAGE = {
	"claude-opus-5-5": {
		input: 3,
		cache_write_5m: 0,
		cache_write_1h: 0,
		cache_read: 100,
		output: 1,
	},
};

const read = () =>
	vi.mocked(subagents_.metaOf).mock.calls.length +
	vi.mocked(subagents_.agentLineOf).mock.calls.length;

describe("sync with subagents", () => {
	it("opens no subagent file and sends nothing until turned on", async () => {
		const env = linked();
		setUp(env);
		transcripts(env);
		const fetchImpl = api();

		await sync({ env, fetchImpl });

		expect(read()).toBe(0);
		const sent = sentSessions(fetchImpl);
		expect(sent).toHaveLength(1);
		expect("subagents" in sent[0]).toBe(false);
		expect(calls(fetchImpl, "/machine/session-subagents")).toHaveLength(0);
	});

	it("sends numbers by agent once on, and no description or private name", async () => {
		const env = linked({ subagents: true });
		setUp(env);
		transcripts(env);
		const fetchImpl = api();

		const message = await sync({ env, fetchImpl });

		const [session] = sentSessions(fetchImpl);
		expect(session.subagents).toEqual({
			Explore: {
				runs: 1,
				finished: 1,
				unfinished: 0,
				duration: expect.objectContaining({
					runs: 1,
					min_ms: 30_000,
					max_ms: 30_000,
				}),
				usage: USAGE,
			},
			"(other)": {
				runs: 1,
				finished: 0,
				unfinished: 1,
				duration: null,
				usage: USAGE,
			},
		});
		expect(sessionBodies(fetchImpl).join("")).not.toContain(SECRET);
		expect(message).toMatch(/^Reported 1 session, with subagent counts\.$/m);
	});

	it("sends null for a session that ran no agent", async () => {
		const env = linked({ subagents: true });
		setUp(env);
		const project = join(
			env.CLAUDE_CONFIG_DIR as string,
			"projects",
			"-Users-ada",
		);
		mkdirSync(project, { recursive: true });
		writeFileSync(join(project, "s1.jsonl"), "");
		const fetchImpl = api();

		await sync({ env, fetchImpl });

		expect(sentSessions(fetchImpl)[0].subagents).toBeNull();
	});

	it("sends nothing for a session with no transcript, keeping what was stored", async () => {
		const env = linked({ subagents: true });
		setUp(env);
		const fetchImpl = api();

		await sync({ env, fetchImpl });

		expect("subagents" in sentSessions(fetchImpl)[0]).toBe(false);
	});

	it("clears through the API when turned off, then reads nothing", async () => {
		const env = linked({ subagents: true });
		setUp(env);
		transcripts(env);
		const off = api();

		await subagentsCommand("off", { env, fetchImpl: off as typeof fetch });
		expect(calls(off, "/machine/session-subagents")[0]?.[1].method).toBe(
			"DELETE",
		);

		const fetchImpl = api();
		await sync({ env, fetchImpl });
		expect("subagents" in (sentSessions(fetchImpl)[0] ?? {})).toBe(false);
		expect(read()).toBe(0);
	});

	it("retries a pending clear first, and sends nothing while it fails", async () => {
		const env = linked({ subagents: true, subagentsPending: "clear" });
		setUp(env);
		transcripts(env);
		const fetchImpl = api({ clear: 503 });

		const message = await sync({ env, fetchImpl });

		expect(calls(fetchImpl, "/machine/session-subagents")).toHaveLength(1);
		expect("subagents" in sentSessions(fetchImpl)[0]).toBe(false);
		expect(read()).toBe(0);
		expect(message).toMatch(/Could not clear the subagent counts/);
		expect(readConfig(env).subagentsPending).toBe("clear");
	});

	it("sends again once a pending clear succeeds", async () => {
		const env = linked({ subagents: true, subagentsPending: "clear" });
		setUp(env);
		transcripts(env);
		const fetchImpl = api();

		await sync({ env, fetchImpl });

		expect(readConfig(env).subagentsPending).toBeUndefined();
		expect(sentSessions(fetchImpl)[0].subagents).toHaveProperty("Explore");
	});
});
