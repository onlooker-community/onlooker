import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { describeOverhead, overhead, whatIsSent } from "../commands/overhead";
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

describe("overhead", () => {
	it("is off until turned on", async () => {
		const env = linked();
		expect(await overhead(undefined, { env })).toMatch(/^Overhead: off/);
		expect(await overhead("status", { env })).toMatch(/^Overhead: off/);
		expect(readConfig(env).overhead).toBeUndefined();
	});

	it("on prints exactly what is sent", async () => {
		const env = linked();
		const text = await overhead("on", { env });
		expect(readConfig(env).overhead).toBe(true);
		expect(text).toContain(whatIsSent());
		expect(text).toContain("no prompts, no replies, no error text");
		expect(text).toContain(
			"Turn it off with `onlooker overhead off`, which also clears what this machine sent.",
		);
	});

	it("turns off before asking the API to clear, then clears", async () => {
		const env = linked();
		await overhead("on", { env });
		const calls: Request[] = [];
		const fetchImpl = (async (
			input: string | URL | Request,
			init?: RequestInit,
		) => {
			expect(readConfig(env).overhead).toBe(false);
			calls.push(new Request(input, init));
			return new Response(JSON.stringify({ cleared: 3 }), { status: 200 });
		}) as typeof fetch;

		const text = await overhead("off", { env, fetchImpl });

		expect(calls.map((c) => [c.method, c.url])).toEqual([
			["DELETE", `${API}/machine/session-overhead`],
		]);
		expect(text).toMatch(/Cleared the overhead counts of 3 sessions/);
		expect(readConfig(env).overheadPending).toBeUndefined();
	});

	it("says session, not sessions, for one", async () => {
		const env = linked();
		const text = await overhead("off", {
			env,
			fetchImpl: answering(200, { cleared: 1 }),
		});
		expect(text).toMatch(/Cleared the overhead counts of 1 session this/);
	});

	it("leaves the clearing pending when the API refuses it", async () => {
		const env = linked();
		const text = await overhead("off", {
			env,
			fetchImpl: answering(503, {}),
		});
		expect(readConfig(env)).toMatchObject({
			overhead: false,
			overheadPending: "clear",
		});
		expect(text).toMatch(/Could not clear the overhead counts/);
		expect(text).toMatch(/clearing pending/);
	});

	it("asks nothing of the API when the machine isn't linked", async () => {
		const env: NodeJS.ProcessEnv = {
			ONLOOKER_DIR: mkdtempSync(join(tmpdir(), "onlooker-cli-")),
		};
		const calls: Request[] = [];
		await overhead("off", { env, fetchImpl: answering(200, {}, calls) });
		expect(calls).toEqual([]);
		expect(readConfig(env).overhead).toBe(false);
	});

	it("refuses an action it doesn't know", async () => {
		await expect(overhead("maybe", { env: linked() })).rejects.toBeInstanceOf(
			CliError,
		);
	});
});

describe("describeOverhead", () => {
	const describe_ = (extra: object) =>
		describeOverhead(
			{ ...readConfig(linked()), ...extra } as ReturnType<typeof readConfig>,
			PLAIN,
		);

	it("says off, and how to turn it on", () => {
		expect(describe_({})).toMatch(/^off - `onlooker overhead on`/);
	});

	it("says on", () => {
		expect(describe_({ overhead: true })).toBe("on");
	});

	it("says a clearing is pending, on or off", () => {
		expect(describe_({ overheadPending: "clear" })).toMatch(
			/off, clearing pending/,
		);
		expect(describe_({ overhead: true, overheadPending: "clear" })).toMatch(
			/^on - overhead counts sent earlier are cleared first/,
		);
	});
});
