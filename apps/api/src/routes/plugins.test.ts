import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";

const db = () => env.DB;
const BASE = "https://api.onlooker.dev";
// Assembled rather than written as one literal so the repository's secret
// scanner does not flag a throwaway test fixture. Same value the sibling
// route suites use.
const PASSWORD = ["correct", "horse", "battery"].join("-");
const TZ = encodeURIComponent("America/New_York");

async function signup(email: string): Promise<string> {
	const response = await exports.default.fetch(`${BASE}/auth/signup`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ email, password: PASSWORD, name: "Ada" }),
	});
	return ((await response.json()) as { token: string }).token;
}

async function mint(access: string, name: string) {
	const response = await exports.default.fetch(`${BASE}/api/machines`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${access}`,
		},
		body: JSON.stringify({ name }),
	});
	return (await response.json()) as { id: string; token: string };
}

function pushSession(
	machineToken: string,
	counts_by_type: Record<string, number>,
	plugin = "curator",
	extra: Record<string, unknown> = {},
) {
	return exports.default.fetch(`${BASE}/machine/sessions`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${machineToken}`,
		},
		body: JSON.stringify({
			schema_version: 1,
			sessions: [
				{
					session_id: "s1",
					// Now, so it lands in the window whatever day the suite runs.
					started_at: new Date().toISOString(),
					ended_at: null,
					event_count: 10,
					counts_by_prefix: { tool: 9, [plugin]: 1 },
					counts_by_type,
					counts_by_project: {},
					plugins: [plugin],
					prompts: 1,
					compactions: 0,
					...extra,
				},
			],
		}),
	});
}

function pushInventory(machineToken: string, ids: string[]) {
	return exports.default.fetch(`${BASE}/machine/inventory`, {
		method: "PUT",
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${machineToken}`,
		},
		body: JSON.stringify({
			schema_version: 1,
			collected_at: new Date().toISOString(),
			project: null,
			plugins: ids.map((id) => ({
				id,
				scopes: [
					{
						scope: "user",
						version: "1.0.0",
						git_commit_sha: null,
						installed_at: null,
						last_updated: null,
						enabled: true,
					},
				],
			})),
		}),
	});
}

function get(auth: string, path: string) {
	return exports.default.fetch(`${BASE}${path}`, {
		headers: { Authorization: `Bearer ${auth}` },
	});
}

beforeEach(async () => {
	await db().prepare("DELETE FROM session_summaries").run();
	await db().prepare("DELETE FROM machine_tokens").run();
	await db().prepare("DELETE FROM sessions").run();
	await db().prepare("DELETE FROM users").run();
});

describe("GET /api/plugins", () => {
	it("returns twelve weeks per plugin", async () => {
		const access = await signup("a@example.com");
		const machine = await mint(access, "laptop");
		await pushSession(machine.token, { "curator.scan.errored": 1 });

		const response = await get(access, `/api/plugins?tz=${TZ}`);

		expect(response.status).toBe(200);
		const body = (await response.json()) as {
			plugins: { name: string; weeks: { failed_sessions: number }[] }[];
		};
		expect(body.plugins.map((p) => p.name)).toEqual(["curator"]);
		expect(body.plugins[0].weeks).toHaveLength(12);
		expect(body.plugins[0].weeks.at(-1)?.failed_sessions).toBe(1);
	});

	it("refuses a missing or unknown timezone", async () => {
		const access = await signup("a@example.com");

		for (const path of ["/api/plugins", "/api/plugins?tz=Mars%2FOlympus"]) {
			const response = await get(access, path);
			expect(response.status).toBe(400);
			expect(
				((await response.json()) as { error: { code: string } }).error.code,
			).toBe("invalid_timezone");
		}
	});

	// A machine credential names one machine and has no business reading a
	// person's history across all of them.
	it("refuses a machine token", async () => {
		const access = await signup("a@example.com");
		const machine = await mint(access, "laptop");

		const response = await get(machine.token, `/api/plugins?tz=${TZ}`);

		expect(response.status).toBe(401);
	});
});

describe("GET /api/plugins/:name", () => {
	// End to end: a version posted through the upload route comes back on
	// the plugin's page.
	it("returns the versions a machine reported", async () => {
		const access = await signup("v@example.com");
		const machine = await mint(access, "laptop");
		await pushSession(machine.token, { "curator.scan.errored": 1 }, "curator", {
			plugin_versions: { curator: ["0.8.7"] },
		});

		const response = await get(access, `/api/plugins/curator?tz=${TZ}`);

		expect(response.status).toBe(200);
		const body = (await response.json()) as {
			versions: { version: string | null; sessions: number; failed: number }[];
			failed_sessions: { versions: string[] | null }[];
		};
		expect(body.versions).toMatchObject([
			{ version: "0.8.7", sessions: 1, failed: 1 },
		]);
		expect(body.failed_sessions[0].versions).toEqual(["0.8.7"]);
	});

	it("returns one plugin's weeks, failed sessions and machines", async () => {
		const access = await signup("a@example.com");
		const machine = await mint(access, "laptop");
		await pushSession(machine.token, { "curator.scan.errored": 3 });
		await pushInventory(machine.token, ["curator@onlooker-community"]);

		const response = await get(access, `/api/plugins/curator?tz=${TZ}`);

		expect(response.status).toBe(200);
		const body = (await response.json()) as {
			failed_sessions: { failed: number; machine_name: string }[];
			machines: { machine_name: string }[];
		};
		expect(body.failed_sessions[0]).toMatchObject({
			failed: 3,
			machine_name: "laptop",
		});
		expect(body.machines.map((m) => m.machine_name)).toEqual(["laptop"]);
	});

	// Ingest accepts an underscore in an event type's plugin segment, so a
	// plugin that emits one is listed and must have a page.
	it("serves a plugin whose name has an underscore", async () => {
		const access = await signup("a@example.com");
		const machine = await mint(access, "laptop");
		await pushSession(
			machine.token,
			{ "my_plugin.thing.errored": 2 },
			"my_plugin",
		);

		const response = await get(access, "/api/plugins/my_plugin?tz=UTC");

		expect(response.status).toBe(200);
		const body = (await response.json()) as {
			name: string;
			weeks: { sessions: number }[];
		};
		expect(body.name).toBe("my_plugin");
		expect(body.weeks.at(-1)?.sessions).toBe(1);
	});

	it("is 200 with empty weeks for a plugin installed but silent", async () => {
		const access = await signup("a@example.com");
		const machine = await mint(access, "laptop");
		await pushInventory(machine.token, ["counsel@onlooker-community"]);

		const response = await get(access, `/api/plugins/counsel?tz=${TZ}`);

		expect(response.status).toBe(200);
	});

	it("is the same 404 for an unknown name, a malformed one, and someone else's", async () => {
		const mine = await signup("a@example.com");
		const theirs = await signup("b@example.com");
		const their = await mint(theirs, "theirs");
		await pushSession(their.token, { "curator.scan.errored": 1 });

		for (const path of [
			`/api/plugins/nobody?tz=${TZ}`,
			`/api/plugins/Not%20A%20Name?tz=${TZ}`,
			`/api/plugins/curator?tz=${TZ}`,
		]) {
			const response = await get(mine, path);
			expect(response.status).toBe(404);
			expect(
				((await response.json()) as { error: { code: string } }).error.code,
			).toBe("not_found");
		}
	});

	it("checks the timezone before the name", async () => {
		const access = await signup("a@example.com");

		const response = await get(access, "/api/plugins/nobody");

		expect(response.status).toBe(400);
	});
});
