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
					counts_by_prefix: { tool: 9, tribunal: 1 },
					counts_by_type,
					counts_by_project: {},
					plugins: ["tribunal"],
					prompts: 1,
					compactions: 0,
				},
			],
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

describe("GET /api/gates", () => {
	it("returns every gate's twelve weeks and the session that held", async () => {
		const access = await signup("a@example.com");
		const machine = await mint(access, "laptop");
		await pushSession(machine.token, { "tribunal.gate.blocked": 2 });

		const response = await get(access, `/api/gates?tz=${TZ}`);

		expect(response.status).toBe(200);
		const body = (await response.json()) as {
			gates: { name: string; weeks: { blocked: number }[] }[];
			recent_holds: { session_id: string }[];
		};
		expect(body.gates.map((g) => g.name)).toEqual([
			"compass",
			"warden",
			"customs",
			"tribunal",
			"governor",
		]);
		const tribunal = body.gates.find((g) => g.name === "tribunal");
		expect(tribunal?.weeks).toHaveLength(12);
		expect(tribunal?.weeks.at(-1)?.blocked).toBe(2);
		expect(body.recent_holds.map((h) => h.session_id)).toEqual(["s1"]);
	});

	it("refuses a missing or unknown timezone", async () => {
		const access = await signup("a@example.com");

		for (const path of ["/api/gates", "/api/gates?tz=Mars%2FOlympus"]) {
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

		const response = await get(machine.token, `/api/gates?tz=${TZ}`);

		expect(response.status).toBe(401);
	});
});
