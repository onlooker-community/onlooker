import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	contextCommand,
	describeContext,
	whatIsSent,
} from "../commands/context";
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

describe("context", () => {
	it("is off until turned on", async () => {
		const env = linked();
		expect(await contextCommand(undefined, { env })).toMatch(/^Context: off/);
		expect(await contextCommand("status", { env })).toMatch(/^Context: off/);
		expect(readConfig(env).context).toBeUndefined();
	});

	it("on prints exactly what is sent", async () => {
		const env = linked();
		const text = await contextCommand("on", { env });
		expect(readConfig(env).context).toBe(true);
		expect(text).toContain(whatIsSent());
		expect(text).toContain("no prompts, no replies, no summaries");
		expect(text).toContain(
			"Turn it off with `onlooker context off`, which also clears what this machine sent.",
		);
	});

	it("turns off before asking the API to clear, then clears", async () => {
		const env = linked();
		await contextCommand("on", { env });
		const calls: Request[] = [];
		const fetchImpl = (async (
			input: string | URL | Request,
			init?: RequestInit,
		) => {
			expect(readConfig(env).context).toBe(false);
			calls.push(new Request(input, init));
			return new Response(JSON.stringify({ cleared: 3 }), { status: 200 });
		}) as typeof fetch;

		const text = await contextCommand("off", { env, fetchImpl });

		expect(calls.map((c) => [c.method, c.url])).toEqual([
			["DELETE", `${API}/machine/session-context`],
		]);
		expect(text).toMatch(/Cleared the context sizes of 3 sessions/);
		expect(readConfig(env).contextPending).toBeUndefined();
	});

	it("says session, not sessions, for one", async () => {
		const env = linked();
		const text = await contextCommand("off", {
			env,
			fetchImpl: answering(200, { cleared: 1 }),
		});
		expect(text).toMatch(/Cleared the context sizes of 1 session this/);
	});

	it("leaves the clearing pending when the API refuses it", async () => {
		const env = linked();
		const text = await contextCommand("off", {
			env,
			fetchImpl: answering(503, {}),
		});
		expect(readConfig(env)).toMatchObject({
			context: false,
			contextPending: "clear",
		});
		expect(text).toMatch(/Could not clear the context sizes/);
		expect(text).toMatch(/clearing pending/);
	});

	it("asks nothing of the API when the machine isn't linked", async () => {
		const env: NodeJS.ProcessEnv = {
			ONLOOKER_DIR: mkdtempSync(join(tmpdir(), "onlooker-cli-")),
		};
		const calls: Request[] = [];
		await contextCommand("off", { env, fetchImpl: answering(200, {}, calls) });
		expect(calls).toEqual([]);
		expect(readConfig(env).context).toBe(false);
	});

	it("refuses an action it doesn't know", async () => {
		await expect(
			contextCommand("maybe", { env: linked() }),
		).rejects.toBeInstanceOf(CliError);
	});
});

describe("describeContext", () => {
	const describe_ = (extra: object) =>
		describeContext(
			{ ...readConfig(linked()), ...extra } as ReturnType<typeof readConfig>,
			PLAIN,
		);

	it("says off, and how to turn it on", () => {
		expect(describe_({})).toMatch(/^off - `onlooker context on`/);
	});

	it("says on", () => {
		expect(describe_({ context: true })).toBe("on");
	});

	it("says a clearing is pending, on or off", () => {
		expect(describe_({ contextPending: "clear" })).toMatch(
			/off, clearing pending/,
		);
		expect(describe_({ context: true, contextPending: "clear" })).toMatch(
			/^on - context sizes sent earlier are cleared first/,
		);
	});
});
