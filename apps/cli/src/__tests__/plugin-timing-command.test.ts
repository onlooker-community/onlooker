import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	describePluginTiming,
	pluginTiming,
	whatIsSent,
} from "../commands/plugin-timing";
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

describe("pluginTiming", () => {
	it("is off until turned on", async () => {
		const env = linked();
		expect(await pluginTiming(undefined, { env })).toMatch(
			/^Plugin timing: off/,
		);
		expect(readConfig(env).pluginTiming).toBeUndefined();
	});

	it("on prints exactly what is sent", async () => {
		const env = linked();
		const text = await pluginTiming("on", { env });
		expect(readConfig(env).pluginTiming).toBe(true);
		expect(text).toContain(whatIsSent());
		expect(text).toContain(
			"how long each plugin run took, by plugin; no commands, no file names, no output",
		);
		expect(text).toContain(
			"Turn it off with `onlooker plugin-timing off`, which also clears what this machine sent.",
		);
	});

	it("turns off before asking the API to clear, then clears", async () => {
		const env = linked();
		await pluginTiming("on", { env });
		const calls: Request[] = [];
		const fetchImpl = (async (
			input: string | URL | Request,
			init?: RequestInit,
		) => {
			expect(readConfig(env).pluginTiming).toBe(false);
			calls.push(new Request(input, init));
			return new Response(JSON.stringify({ cleared: 3 }), { status: 200 });
		}) as typeof fetch;

		const text = await pluginTiming("off", { env, fetchImpl });

		expect(calls.map((c) => [c.method, c.url])).toEqual([
			["DELETE", `${API}/machine/session-timing`],
		]);
		expect(text).toMatch(/Cleared the plugin run times of 3 sessions/);
		expect(readConfig(env).pluginTimingPending).toBeUndefined();
	});

	it("leaves the clearing pending when the API refuses it", async () => {
		const env = linked();
		const text = await pluginTiming("off", {
			env,
			fetchImpl: answering(503, {}),
		});
		expect(readConfig(env)).toMatchObject({
			pluginTiming: false,
			pluginTimingPending: "clear",
		});
		expect(text).toMatch(/Could not clear the plugin run times/);
		expect(text).toMatch(/clearing pending/);
	});

	it("asks nothing of the API when the machine isn't linked", async () => {
		const env: NodeJS.ProcessEnv = {
			ONLOOKER_DIR: mkdtempSync(join(tmpdir(), "onlooker-cli-")),
		};
		const calls: Request[] = [];
		await pluginTiming("off", { env, fetchImpl: answering(200, {}, calls) });
		expect(calls).toEqual([]);
		expect(readConfig(env).pluginTiming).toBe(false);
	});

	it("refuses an action it doesn't know", async () => {
		await expect(
			pluginTiming("maybe", { env: linked() }),
		).rejects.toBeInstanceOf(CliError);
	});
});

describe("describePluginTiming", () => {
	const describe_ = (extra: object) =>
		describePluginTiming(
			{ ...readConfig(linked()), ...extra } as ReturnType<typeof readConfig>,
			PLAIN,
		);

	it("says off, and how to turn it on", () => {
		expect(describe_({})).toMatch(/^off - `onlooker plugin-timing on`/);
	});

	it("says on", () => {
		expect(describe_({ pluginTiming: true })).toBe("on");
	});

	it("says a clearing is pending, on or off", () => {
		expect(describe_({ pluginTimingPending: "clear" })).toMatch(
			/off, clearing pending/,
		);
		expect(
			describe_({ pluginTiming: true, pluginTimingPending: "clear" }),
		).toMatch(/^on - run times sent earlier are cleared first/);
	});
});
