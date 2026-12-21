import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	describeSubagents,
	subagentsCommand,
	whatIsSent,
} from "../commands/subagents";
import { readConfig, writeConfig } from "../config";
import { CliError } from "../errors";
import { PLAIN } from "../ui";

const API = "https://api.onlooker.dev";

function linked(): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = {
		ONLOOKER_DIR: mkdtempSync(join(tmpdir(), "onlooker-cli-")),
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

describe("subagents", () => {
	it("is off until turned on", async () => {
		const env = linked();
		expect(await subagentsCommand(undefined, { env })).toMatch(
			/^Subagents: off/,
		);
		expect(await subagentsCommand("status", { env })).toMatch(
			/^Subagents: off/,
		);
		expect(readConfig(env).subagents).toBeUndefined();
	});

	it("on prints exactly what is sent, and that other names are (other)", async () => {
		const env = linked();
		const text = await subagentsCommand("on", { env });
		expect(readConfig(env).subagents).toBe(true);
		expect(text).toContain(whatIsSent());
		expect(text).toContain("Any other agent's name is sent as (other).");
		expect(text).toContain("no descriptions, no prompts, no replies");
	});

	it("turns off before asking the API to clear, then clears", async () => {
		const env = linked();
		await subagentsCommand("on", { env });
		const calls: Request[] = [];
		const fetchImpl = (async (
			input: string | URL | Request,
			init?: RequestInit,
		) => {
			expect(readConfig(env).subagents).toBe(false);
			calls.push(new Request(input, init));
			return new Response(JSON.stringify({ cleared: 3 }), { status: 200 });
		}) as typeof fetch;

		const text = await subagentsCommand("off", { env, fetchImpl });

		expect(calls.map((c) => [c.method, c.url])).toEqual([
			["DELETE", `${API}/machine/session-subagents`],
		]);
		expect(text).toMatch(/Cleared the subagent counts of 3 sessions/);
		expect(readConfig(env).subagentsPending).toBeUndefined();
	});

	it("leaves the clearing pending when the API refuses it", async () => {
		const env = linked();
		const text = await subagentsCommand("off", {
			env,
			fetchImpl: answering(503, {}),
		});
		expect(readConfig(env)).toMatchObject({
			subagents: false,
			subagentsPending: "clear",
		});
		expect(text).toMatch(/Could not clear the subagent counts/);
	});

	it("asks nothing of the API when the machine isn't linked", async () => {
		const env: NodeJS.ProcessEnv = {
			ONLOOKER_DIR: mkdtempSync(join(tmpdir(), "onlooker-cli-")),
		};
		const calls: Request[] = [];
		await subagentsCommand("off", {
			env,
			fetchImpl: answering(200, {}, calls),
		});
		expect(calls).toEqual([]);
		expect(readConfig(env).subagents).toBe(false);
	});

	it("refuses an action it doesn't know", async () => {
		await expect(
			subagentsCommand("maybe", { env: linked() }),
		).rejects.toBeInstanceOf(CliError);
	});
});

describe("describeSubagents", () => {
	const describe_ = (extra: object) =>
		describeSubagents(
			{ ...readConfig(linked()), ...extra } as ReturnType<typeof readConfig>,
			PLAIN,
		);

	it("says off and how to turn it on, on, and a pending clearing", () => {
		expect(describe_({})).toMatch(/^off - `onlooker subagents on`/);
		expect(describe_({ subagents: true })).toBe("on");
		expect(describe_({ subagentsPending: "clear" })).toMatch(
			/off, clearing pending/,
		);
		expect(describe_({ subagents: true, subagentsPending: "clear" })).toMatch(
			/^on - subagent counts sent earlier are cleared first/,
		);
	});
});
