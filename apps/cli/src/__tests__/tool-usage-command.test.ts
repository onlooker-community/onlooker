import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	describeToolUsage,
	toolUsage,
	whatIsSent,
} from "../commands/tool-usage";
import { readConfig, writeConfig } from "../config";
import { CliError } from "../errors";
import { PLAIN } from "../ui";

const API = "https://api.onlooker.dev";

function linked(): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = {
		ONLOOKER_DIR: mkdtempSync(join(tmpdir(), "onlooker-cli-")),
		CLAUDE_CONFIG_DIR: "/home/ada/.claude-personal",
	};
	writeConfig({ apiBaseUrl: API, machineToken: "t" }, env);
	return env;
}

function answering(
	status: number,
	body: unknown,
	calls: Request[] = [],
): typeof fetch {
	return (async (input: string | URL | Request, init?: RequestInit) => {
		calls.push(new Request(input, init));
		return new Response(JSON.stringify(body), { status });
	}) as typeof fetch;
}

describe("toolUsage", () => {
	it("is off until turned on", async () => {
		const env = linked();
		expect(await toolUsage(undefined, { env })).toMatch(/^Tool usage: off/);
		expect(readConfig(env).toolUsage).toBeUndefined();
	});

	it("on prints exactly what is sent", async () => {
		const env = linked();
		const text = await toolUsage("on", { env });
		expect(readConfig(env).toolUsage).toBe(true);
		expect(text).toContain(whatIsSent(env));
		expect(text).toContain(
			"tool names, whether each call failed, and when; no commands, file names, prompts or replies",
		);
		expect(text).toContain(
			"Shell calls also send the program's name when it's a common one (git, pnpm, …).",
		);
		expect(text).toContain(
			"Repeated calls are matched by a code made on this machine, which can't be turned back into the call.",
		);
		expect(text).toContain(
			"Turn it off with `onlooker tool-usage off`, which also clears what this machine sent.",
		);
		expect(text).toContain("/home/ada/.claude-personal");
	});

	it("turns off before asking the API to clear, then clears", async () => {
		const env = linked();
		await toolUsage("on", { env });
		const calls: Request[] = [];
		const fetchImpl = (async (
			input: string | URL | Request,
			init?: RequestInit,
		) => {
			expect(readConfig(env).toolUsage).toBe(false);
			calls.push(new Request(input, init));
			return new Response(JSON.stringify({ cleared: 4 }), { status: 200 });
		}) as typeof fetch;

		const text = await toolUsage("off", { env, fetchImpl });

		expect(calls.map((c) => [c.method, c.url])).toEqual([
			["DELETE", `${API}/machine/session-tools`],
		]);
		expect(text).toMatch(/Cleared the tool usage of 4 sessions/);
		expect(readConfig(env).toolUsagePending).toBeUndefined();
	});

	it("leaves the clearing pending when the API refuses it", async () => {
		const env = linked();
		const text = await toolUsage("off", {
			env,
			fetchImpl: answering(503, {}),
		});
		expect(readConfig(env)).toMatchObject({
			toolUsage: false,
			toolUsagePending: "clear",
		});
		expect(text).toMatch(/Could not clear the tool usage/);
		expect(text).toMatch(/clearing pending/);
	});

	it("asks nothing of the API when the machine isn't linked", async () => {
		const env: NodeJS.ProcessEnv = {
			ONLOOKER_DIR: mkdtempSync(join(tmpdir(), "onlooker-cli-")),
		};
		const calls: Request[] = [];
		await toolUsage("off", { env, fetchImpl: answering(200, {}, calls) });
		expect(calls).toEqual([]);
		expect(readConfig(env).toolUsage).toBe(false);
	});

	it("refuses an action it doesn't know", async () => {
		await expect(toolUsage("maybe", { env: linked() })).rejects.toBeInstanceOf(
			CliError,
		);
	});
});

describe("describeToolUsage", () => {
	const describe_ = (extra: object) =>
		describeToolUsage(
			{ ...readConfig(linked()), ...extra } as ReturnType<typeof readConfig>,
			PLAIN,
		);

	it("names each state", () => {
		expect(describe_({})).toMatch(/^off/);
		expect(describe_({ toolUsage: true })).toBe("on");
		expect(describe_({ toolUsage: false, toolUsagePending: "clear" })).toMatch(
			/clearing pending/,
		);
		expect(describe_({ toolUsage: true, toolUsagePending: "clear" })).toMatch(
			/cleared first/,
		);
	});
});
