import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { describeUsage, usage, whatIsSent } from "../commands/usage";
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

describe("usage", () => {
	it("is off until turned on", async () => {
		const env = linked();
		expect(await usage(undefined, { env })).toMatch(/^Usage: off/);
		expect(readConfig(env).usage).toBeUndefined();
	});

	// The brief's wording, so the choice is made knowing what is sent.
	it("says exactly what on sends, and where it reads", async () => {
		const env = linked();
		const text = await usage("on", { env });
		expect(readConfig(env).usage).toBe(true);
		expect(text).toContain(whatIsSent(env));
		expect(text).toContain(
			"token counts per session, by model; no prompts, no replies",
		);
		expect(text).toContain("/home/ada/.claude-personal");
		expect(text).toMatch(/estimated cost at API list prices/);
		expect(text).toMatch(/usage off/);
	});

	it("turns off before asking the API to clear, then clears", async () => {
		const env = linked();
		await usage("on", { env });
		const calls: Request[] = [];
		const fetchImpl = (async (
			input: string | URL | Request,
			init?: RequestInit,
		) => {
			// The choice is on disk before the request leaves, so a sync that
			// runs meanwhile reads no transcript.
			expect(readConfig(env).usage).toBe(false);
			calls.push(new Request(input, init));
			return new Response(JSON.stringify({ cleared: 4 }), { status: 200 });
		}) as typeof fetch;

		const text = await usage("off", { env, fetchImpl });

		expect(calls.map((c) => [c.method, c.url])).toEqual([
			["DELETE", `${API}/machine/session-usage`],
		]);
		expect(text).toMatch(/Cleared the token counts of 4 sessions/);
		expect(readConfig(env).usagePending).toBeUndefined();
	});

	it("leaves the clearing pending when the API refuses it", async () => {
		const env = linked();
		const text = await usage("off", {
			env,
			fetchImpl: answering(503, {}),
		});
		expect(readConfig(env)).toMatchObject({
			usage: false,
			usagePending: "clear",
		});
		expect(text).toMatch(/Could not clear the token counts/);
		expect(text).toMatch(/clearing pending/);
	});

	it("asks nothing of the API when the machine isn't linked", async () => {
		const env: NodeJS.ProcessEnv = {
			ONLOOKER_DIR: mkdtempSync(join(tmpdir(), "onlooker-cli-")),
		};
		const calls: Request[] = [];
		await usage("off", { env, fetchImpl: answering(200, {}, calls) });
		expect(calls).toEqual([]);
		expect(readConfig(env).usage).toBe(false);
	});

	it("refuses an action it doesn't know", async () => {
		await expect(usage("maybe", { env: linked() })).rejects.toBeInstanceOf(
			CliError,
		);
	});
});

describe("describeUsage", () => {
	const describe_ = (extra: object) =>
		describeUsage(
			{ ...readConfig(linked()), ...extra } as ReturnType<typeof readConfig>,
			PLAIN,
		);

	it("names each state", () => {
		expect(describe_({})).toMatch(/^off/);
		expect(describe_({ usage: true })).toBe("on");
		expect(describe_({ usage: false, usagePending: "clear" })).toMatch(
			/clearing pending/,
		);
		expect(describe_({ usage: true, usagePending: "clear" })).toMatch(
			/cleared first/,
		);
	});
});
