import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { describeQuality, quality, whatIsSent } from "../commands/quality";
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

describe("quality", () => {
	it("is off until turned on", async () => {
		const env = linked();
		expect(await quality(undefined, { env })).toMatch(/^Quality: off/);
		expect(await quality("status", { env })).toMatch(/^Quality: off/);
		expect(readConfig(env).quality).toBeUndefined();
	});

	it("on prints exactly what is sent", async () => {
		const env = linked();
		const text = await quality("on", { env });
		expect(readConfig(env).quality).toBe(true);
		expect(text).toContain(whatIsSent());
		expect(text).toContain("no task text, no criteria, no feedback, no ids");
		expect(text).toContain(
			"Turn it off with `onlooker quality off`, which also clears what this machine sent.",
		);
	});

	it("turns off before asking the API to clear, then clears", async () => {
		const env = linked();
		await quality("on", { env });
		const calls: Request[] = [];
		const fetchImpl = (async (
			input: string | URL | Request,
			init?: RequestInit,
		) => {
			expect(readConfig(env).quality).toBe(false);
			calls.push(new Request(input, init));
			return new Response(JSON.stringify({ cleared: 3 }), { status: 200 });
		}) as typeof fetch;

		const text = await quality("off", { env, fetchImpl });

		expect(calls.map((c) => [c.method, c.url])).toEqual([
			["DELETE", `${API}/machine/session-quality`],
		]);
		expect(text).toMatch(/Cleared the quality counts of 3 sessions/);
		expect(readConfig(env).qualityPending).toBeUndefined();
	});

	it("says session, not sessions, for one", async () => {
		const env = linked();
		const text = await quality("off", {
			env,
			fetchImpl: answering(200, { cleared: 1 }),
		});
		expect(text).toMatch(/Cleared the quality counts of 1 session this/);
	});

	it("leaves the clearing pending when the API refuses it", async () => {
		const env = linked();
		const text = await quality("off", {
			env,
			fetchImpl: answering(503, {}),
		});
		expect(readConfig(env)).toMatchObject({
			quality: false,
			qualityPending: "clear",
		});
		expect(text).toMatch(/Could not clear the quality counts/);
		expect(text).toMatch(/clearing pending/);
	});

	it("asks nothing of the API when the machine isn't linked", async () => {
		const env: NodeJS.ProcessEnv = {
			ONLOOKER_DIR: mkdtempSync(join(tmpdir(), "onlooker-cli-")),
		};
		const calls: Request[] = [];
		await quality("off", { env, fetchImpl: answering(200, {}, calls) });
		expect(calls).toEqual([]);
		expect(readConfig(env).quality).toBe(false);
	});

	it("refuses an action it doesn't know", async () => {
		await expect(quality("maybe", { env: linked() })).rejects.toBeInstanceOf(
			CliError,
		);
	});
});

describe("describeQuality", () => {
	const describe_ = (extra: object) =>
		describeQuality(
			{ ...readConfig(linked()), ...extra } as ReturnType<typeof readConfig>,
			PLAIN,
		);

	it("says off, and how to turn it on", () => {
		expect(describe_({})).toMatch(/^off - `onlooker quality on`/);
	});

	it("says on", () => {
		expect(describe_({ quality: true })).toBe("on");
	});

	it("says a clearing is pending, on or off", () => {
		expect(describe_({ qualityPending: "clear" })).toMatch(
			/off, clearing pending/,
		);
		expect(describe_({ quality: true, qualityPending: "clear" })).toMatch(
			/^on - quality counts sent earlier are cleared first/,
		);
	});
});
