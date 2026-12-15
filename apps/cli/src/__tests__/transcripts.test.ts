import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	claudeConfigDir,
	findTranscripts,
	narrow,
	readSessionTools,
	readSessionUsage,
	toolsForSessions,
	usageForSessions,
} from "../transcripts";

const assistant = (id: string, output: number, extra = {}) => ({
	type: "assistant",
	isSidechain: false,
	message: {
		id,
		model: "claude-sonnet-5-5",
		content: [{ type: "text", text: "a reply that must never be kept" }],
		usage: {
			input_tokens: 3,
			cache_creation_input_tokens: 0,
			cache_creation: {
				ephemeral_5m_input_tokens: 0,
				ephemeral_1h_input_tokens: 0,
			},
			cache_read_input_tokens: 0,
			output_tokens: output,
			...extra,
		},
	},
});

/** A Claude config dir with `files` at their paths under `projects/`. */
function configDir(files: Record<string, unknown[] | string>): string {
	const dir = mkdtempSync(join(tmpdir(), "onlooker-claude-"));
	for (const [path, lines] of Object.entries(files)) {
		const full = join(dir, "projects", path);
		mkdirSync(join(full, ".."), { recursive: true });
		writeFileSync(
			full,
			typeof lines === "string"
				? lines
				: lines.map((line) => JSON.stringify(line)).join("\n"),
		);
	}
	return dir;
}

describe("claudeConfigDir", () => {
	it("follows CLAUDE_CONFIG_DIR, else ~/.claude", () => {
		expect(claudeConfigDir({ CLAUDE_CONFIG_DIR: "/x/claude" })).toBe(
			"/x/claude",
		);
		expect(claudeConfigDir({ HOME: "/home/ada" })).toBe("/home/ada/.claude");
	});
});

describe("findTranscripts", () => {
	it("finds a session's transcript and its subagents', in any project", async () => {
		const dir = configDir({
			"-a/s1.jsonl": [],
			"-a/s1/subagents/agent-1.jsonl": [],
			"-b/s2.jsonl": [],
			"-b/other.jsonl": [],
		});
		const found = await findTranscripts(dir, new Set(["s1", "s2", "s3"]));
		// In no particular order: the reader folds them all into one session.
		const paths = found.get("s1")?.map((p) => p.slice(dir.length));
		expect(paths?.sort()).toEqual([
			"/projects/-a/s1.jsonl",
			"/projects/-a/s1/subagents/agent-1.jsonl",
		]);
		expect(found.has("s2")).toBe(true);
		expect(found.has("s3")).toBe(false);
		expect(found.has("other")).toBe(false);
	});

	it("finds nothing, without throwing, in a directory that isn't there", async () => {
		expect(await findTranscripts("/no/such/dir", new Set(["s1"]))).toEqual(
			new Map(),
		);
	});
});

describe("narrow", () => {
	it("keeps the id, model and usage numbers, and no text", () => {
		const kept = narrow(assistant("msg_1", 7));
		expect(kept).toMatchObject({
			id: "msg_1",
			model: "claude-sonnet-5-5",
			output_tokens: 7,
		});
		expect(JSON.stringify(kept)).not.toContain("reply");
	});

	it("ignores a record that isn't an assistant message with usage", () => {
		expect(narrow({ type: "user", message: { content: "hi" } })).toBeNull();
		expect(narrow({ type: "assistant", message: {} })).toBeNull();
		expect(narrow("text")).toBeNull();
		expect(narrow(null)).toBeNull();
	});
});

describe("readSessionUsage", () => {
	it("counts the session and its subagents together, each request once", async () => {
		const dir = configDir({
			"-a/s1.jsonl": [
				{ type: "user", message: { content: "a prompt" } },
				assistant("msg_1", 5),
				assistant("msg_1", 5),
			],
			"-a/s1/subagents/agent-1.jsonl": [assistant("msg_9", 100)],
		});
		const found = await findTranscripts(dir, new Set(["s1"]));
		expect(await readSessionUsage(found.get("s1") ?? [])).toEqual({
			"claude-sonnet-5-5": {
				input: 6,
				cache_write_5m: 0,
				cache_write_1h: 0,
				cache_read: 0,
				output: 105,
			},
		});
	});

	it("skips a line that isn't JSON and counts the rest", async () => {
		const dir = configDir({
			"-a/s1.jsonl": `{"usage": not json\n${JSON.stringify(assistant("msg_1", 4))}`,
		});
		const found = await findTranscripts(dir, new Set(["s1"]));
		const usage = await readSessionUsage(found.get("s1") ?? []);
		expect(usage?.["claude-sonnet-5-5"].output).toBe(4);
	});

	it("is undefined when no file could be read, so nothing is sent", async () => {
		expect(await readSessionUsage(["/no/such/file.jsonl"])).toBeUndefined();
	});

	it("is null when the files were read and held no usage", async () => {
		const dir = configDir({ "-a/s1.jsonl": [{ type: "user" }] });
		const found = await findTranscripts(dir, new Set(["s1"]));
		expect(await readSessionUsage(found.get("s1") ?? [])).toBeNull();
	});
});

describe("usageForSessions", () => {
	it("has an entry only for sessions with a readable transcript", async () => {
		const dir = configDir({
			"-a/s1.jsonl": [assistant("msg_1", 2)],
			"-a/s2.jsonl": [{ type: "user" }],
		});
		const usage = await usageForSessions(dir, ["s1", "s2", "s3"]);
		expect([...usage.keys()].sort()).toEqual(["s1", "s2"]);
		expect(usage.get("s2")).toBeNull();
	});
});

const KEY = "fingerprint-key-for-tests";

const call = (id: string, name: string, input: unknown, at: string) => ({
	type: "assistant",
	timestamp: at,
	message: { content: [{ type: "tool_use", id, name, input }] },
});

const result = (
	id: string,
	at: string,
	isError: boolean,
	extra: Record<string, unknown> = {},
) => ({
	type: "user",
	timestamp: at,
	...extra,
	message: {
		content: [
			{
				type: "tool_result",
				tool_use_id: id,
				is_error: isError,
				content: "SECRET-OUTPUT",
			},
		],
	},
});

async function toolsOf(files: Record<string, unknown[] | string>) {
	const dir = configDir(files);
	const found = await findTranscripts(dir, new Set(["s1"]));
	return readSessionTools(found.get("s1") ?? [], "s1", KEY);
}

describe("readSessionTools", () => {
	it("reads tool calls and results, and no text", async () => {
		const tools = await toolsOf({
			"-a/s1.jsonl": [
				call(
					"t1",
					"Read",
					{ file_path: "SECRET-INPUT" },
					"2026-01-01T00:00:01Z",
				),
				result("t1", "2026-01-01T00:00:02Z", false),
			],
		});
		expect(tools?.by_tool).toEqual({ Read: { calls: 1, failed: 0 } });
		const json = JSON.stringify(tools);
		expect(json).not.toContain("SECRET-INPUT");
		expect(json).not.toContain("SECRET-OUTPUT");
	});

	it("skips api-request-blob lines", async () => {
		const tools = await toolsOf({
			"-a/s1.jsonl": [
				call("t1", "Read", {}, "2026-01-01T00:00:01Z"),
				result("t1", "2026-01-01T00:00:02Z", false),
				{
					...result("t2", "2026-01-01T00:00:03Z", true),
					type: "api-request-blob",
				},
			],
		});
		expect(tools?.by_tool).toEqual({ Read: { calls: 1, failed: 0 } });
	});

	it("treats a permissionDecision reject as denied", async () => {
		const tools = await toolsOf({
			"-a/s1.jsonl": [
				call("t1", "Bash", { command: "rm x" }, "2026-01-01T00:00:01Z"),
				result("t1", "2026-01-01T00:00:02Z", true, {
					permissionDecision: {
						decision: "reject",
						source: "hook",
						reasonType: "hook",
						reasonCode: "hook:PreToolUse",
					},
				}),
			],
		});
		expect(tools).toBeNull();
	});

	it("counts a subagent's calls in the parent session", async () => {
		const tools = await toolsOf({
			"-a/s1.jsonl": [
				call("t1", "Read", {}, "2026-01-01T00:00:01Z"),
				result("t1", "2026-01-01T00:00:02Z", false),
			],
			"-a/s1/subagents/agent-1.jsonl": [
				call("t2", "Read", {}, "2026-01-01T00:00:03Z"),
				result("t2", "2026-01-01T00:00:04Z", false),
			],
		});
		expect(tools?.by_tool.Read.calls).toBe(2);
	});

	it("skips a line that isn't JSON", async () => {
		const tools = await toolsOf({
			"-a/s1.jsonl": `{"tool_use": not json\n${JSON.stringify(
				call("t1", "Read", {}, "2026-01-01T00:00:01Z"),
			)}\n${JSON.stringify(result("t1", "2026-01-01T00:00:02Z", false))}`,
		});
		expect(tools?.by_tool).toEqual({ Read: { calls: 1, failed: 0 } });
	});

	it("is undefined when no file could be read, so nothing is sent", async () => {
		expect(
			await readSessionTools(["/no/such/file.jsonl"], "s1", KEY),
		).toBeUndefined();
	});

	it("is null when the files were read and held no paired call", async () => {
		const tools = await toolsOf({ "-a/s1.jsonl": [{ type: "user" }] });
		expect(tools).toBeNull();
	});
});

describe("toolsForSessions", () => {
	it("has an entry only for sessions with a readable transcript", async () => {
		const dir = configDir({
			"-a/s1.jsonl": [
				call("t1", "Read", {}, "2026-01-01T00:00:01Z"),
				result("t1", "2026-01-01T00:00:02Z", false),
			],
			"-a/s2.jsonl": [{ type: "user" }],
		});
		const tools = await toolsForSessions(
			{ CLAUDE_CONFIG_DIR: dir },
			["s1", "s2", "s3"],
			KEY,
		);
		expect([...tools.keys()].sort()).toEqual(["s1", "s2"]);
		expect(tools.get("s2")).toBeNull();
		expect(tools.get("s1")?.by_tool.Read.calls).toBe(1);
	});
});
