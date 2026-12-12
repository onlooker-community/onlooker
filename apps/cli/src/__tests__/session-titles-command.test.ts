import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { sessionTitles, WHAT_IS_SENT } from "../commands/session-titles";
import { configPath, readConfig, writeConfig } from "../config";
import { CliError } from "../errors";

const API = "https://api.onlooker.dev";

function linked(): NodeJS.ProcessEnv {
	const env = { ONLOOKER_DIR: mkdtempSync(join(tmpdir(), "onlooker-cli-")) };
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

describe("session-titles", () => {
	it("is off until turned on", async () => {
		const env = linked();
		expect(await sessionTitles(undefined, { env })).toMatch(
			/^Session titles: off/,
		);
		expect(readConfig(env).sessionTitles).toBeUndefined();
	});

	// The brief's wording, so the choice is made knowing what is sent.
	it("says exactly what on sends", async () => {
		const env = linked();
		const text = await sessionTitles("on", { env });
		expect(readConfig(env).sessionTitles).toBe(true);
		expect(text).toContain(WHAT_IS_SENT);
		expect(WHAT_IS_SENT).toContain(
			"a one-line title from your first prompt, at most 80 characters, with URLs, emails, secrets and paths removed",
		);
		expect(WHAT_IS_SENT).toMatch(/last 7 days/);
		expect(WHAT_IS_SENT).toMatch(/session-titles off/);
	});

	it("turns off before asking the API to clear", async () => {
		const env = linked();
		await sessionTitles("on", { env });
		const calls: Request[] = [];
		const fetchImpl = (async (
			input: string | URL | Request,
			init?: RequestInit,
		) => {
			// The choice is on disk before the request leaves, so a sync that
			// runs meanwhile reads no prompts.
			expect(readConfig(env).sessionTitles).toBe(false);
			calls.push(new Request(input, init));
			return new Response(JSON.stringify({ cleared: 4 }), { status: 200 });
		}) as typeof fetch;

		const text = await sessionTitles("off", { env, fetchImpl });

		expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
			"DELETE /machine/session-titles",
		]);
		expect(text).toMatch(/Cleared 4 titles/);
		expect(readConfig(env).sessionTitlesPending).toBeUndefined();
	});

	it("leaves the clearing pending when the API refuses it", async () => {
		const env = linked();
		await sessionTitles("on", { env });

		const text = await sessionTitles("off", {
			env,
			fetchImpl: answering(503, {}),
		});

		expect(readConfig(env)).toMatchObject({
			sessionTitles: false,
			sessionTitlesPending: "clear",
		});
		expect(text).toMatch(/pending/i);
		expect(await sessionTitles("status", { env })).toMatch(/clearing pending/);
	});

	it("says on when turned back on with a clearing still pending", async () => {
		const env = linked();
		await sessionTitles("on", { env });
		await sessionTitles("off", { env, fetchImpl: answering(503, {}) });

		const text = await sessionTitles("on", { env });

		expect(text).toMatch(
			/^Session titles: on - titles sent earlier are cleared first, on the next sync/,
		);
	});

	it("turns off without a request on a machine that was never linked", async () => {
		const env = { ONLOOKER_DIR: mkdtempSync(join(tmpdir(), "onlooker-cli-")) };
		const calls: Request[] = [];

		const text = await sessionTitles("off", {
			env,
			fetchImpl: answering(200, { cleared: 0 }, calls),
		});

		expect(calls).toEqual([]);
		expect(text).toBe(
			"Session titles: off - `onlooker session-titles on` to name sessions from your first prompt",
		);
	});

	it("keeps the token and refuses an unknown action", async () => {
		const env = linked();
		await sessionTitles("on", { env });
		expect(readConfig(env).machineToken).toBe("t");
		await expect(sessionTitles("maybe", { env })).rejects.toThrow(CliError);
		expect(readFileSync(configPath(env), "utf8")).toContain("sessionTitles");
	});
});
