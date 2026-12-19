import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * GET /api/tools (ONL-377): failure rates per tool, Bash failures by program,
 * steering load and the loop trend, end to end from a machine's report.
 */

const db = () => env.DB;
const BASE = "https://api.onlooker.dev";
// Assembled for the reason routes/sessions.test.ts gives.
const PASSWORD = ["correct", "horse", "battery"].join("-");
const TZ = "America/New_York";
const REMOTE_A = "aaaaaaaaaaaa";
const FP = "aaaaaaaaaaaaaaaa";

function summary(overrides: Record<string, unknown> = {}) {
	return {
		session_id: "s1",
		started_at: "2026-12-10T15:00:00.000Z",
		ended_at: "2026-12-10T16:00:00.000Z",
		event_count: 40,
		counts_by_prefix: { tool: 40 },
		counts_by_project: { [REMOTE_A]: { basis: "remote", event_count: 40 } },
		plugins: ["onlooker"],
		prompts: 3,
		compactions: 0,
		...overrides,
	};
}

/** A failing Bash mark of one call, `minute` past ten. */
function failing(minute: number, program?: string) {
	return {
		at: `2026-12-10T15:${String(minute).padStart(2, "0")}:00.000Z`,
		tool: "Bash",
		...(program ? { program } : {}),
		fingerprint: FP,
		failed: true,
	};
}

async function signup(email: string): Promise<string> {
	const response = await exports.default.fetch(`${BASE}/auth/signup`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ email, password: PASSWORD, name: "Ada" }),
	});
	return ((await response.json()) as { token: string }).token;
}

async function mint(access: string): Promise<{ id: string; token: string }> {
	const response = await exports.default.fetch(`${BASE}/api/machines`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${access}`,
		},
		body: JSON.stringify({ name: "laptop" }),
	});
	return (await response.json()) as { id: string; token: string };
}

async function post(token: string, sessions: unknown[]): Promise<void> {
	const response = await exports.default.fetch(`${BASE}/machine/sessions`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${token}`,
		},
		body: JSON.stringify({ schema_version: 1, sessions }),
	});
	expect(response.status).toBe(200);
}

function get(access: string, query: string): Promise<Response> {
	return exports.default.fetch(`${BASE}/api/tools?${query}`, {
		headers: { Authorization: `Bearer ${access}` },
	});
}

async function tools(access: string, query = "days=30") {
	const response = await get(access, `${query}&tz=${encodeURIComponent(TZ)}`);
	expect(response.status).toBe(200);
	// biome-ignore lint/suspicious/noExplicitAny: a response body under test
	return (await response.json()) as any;
}

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ["Date"] });
	// Noon on Friday 2026-12-11 in New York.
	vi.setSystemTime(new Date("2026-12-11T17:00:00.000Z"));
	await db().prepare("DELETE FROM session_summaries").run();
	await db().prepare("DELETE FROM machine_tokens").run();
	await db().prepare("DELETE FROM sessions").run();
	await db().prepare("DELETE FROM users").run();
});

afterEach(() => {
	vi.useRealTimers();
});

describe("GET /api/tools", () => {
	it("answers an empty report for an account with no tool data", async () => {
		const body = await tools(await signup("t-empty@example.com"));
		expect(body).toMatchObject({
			days: 30,
			sessions_in_period: 0,
			sessions_with_tools: 0,
			tools: [],
			programs: { failures: [], bash_failed: 0, capped_sessions: 0 },
		});
		expect(body.loops).toHaveLength(12);
		expect(
			body.loops.every((w: { sessions: number }) => w.sessions === 0),
		).toBe(true);
	});

	it("sums tools, programs, steering and loops from stored rows", async () => {
		const access = await signup("t-sums@example.com");
		const machine = await mint(access);
		await post(machine.token, [
			summary({
				prompts: 2,
				tools: {
					by_tool: {
						Bash: { calls: 20, failed: 3 },
						Read: { calls: 10, failed: 0 },
					},
					marks: [failing(1, "pnpm"), failing(2, "pnpm"), failing(3)],
				},
				git: {
					project: REMOTE_A,
					branch: "main",
					commits_during: 1,
					ahead_of_default: 0,
					head: "0123456789ab",
				},
			}),
			summary({ session_id: "s2" }),
		]);

		const body = await tools(access);
		expect(body.sessions_in_period).toBe(2);
		expect(body.sessions_with_tools).toBe(1);
		expect(body.tools).toEqual([
			{ tool: "Bash", calls: 20, failed: 3, sessions: 1 },
			{ tool: "Read", calls: 10, failed: 0, sessions: 1 },
		]);
		expect(body.programs).toEqual({
			failures: [
				{ program: "pnpm", failures: 2, sessions: 1 },
				{ program: null, failures: 1, sessions: 1 },
			],
			bash_failed: 3,
			capped_sessions: 0,
		});
		expect(body.steering.per_call).toMatchObject({
			sessions: 1,
			prompts: 2,
			calls: 30,
			left_out: { no_tools: 1 },
		});
		expect(body.steering.per_commit).toMatchObject({
			sessions: 1,
			prompts: 2,
			commits: 1,
			left_out: { no_git: 1 },
		});
		// Thursday 10 December is in the week of Monday the 7th.
		expect(body.loops.at(-1)).toEqual({
			week_start: "2026-12-07",
			sessions: 1,
			looped: 1,
			unrecovered: 1,
		});
	});

	it("never reads another account's rows", async () => {
		const other = await mint(await signup("t-other@example.com"));
		await post(other.token, [
			summary({
				tools: { by_tool: { Bash: { calls: 1, failed: 1 } }, marks: [] },
			}),
		]);
		const body = await tools(await signup("t-mine@example.com"));
		expect(body.sessions_in_period).toBe(0);
		expect(body.tools).toEqual([]);
	});

	it.each([
		["days=14", "invalid_period"],
		["days=30&tz=Mars%2FOlympus", "invalid_timezone"],
	])("refuses %s", async (query, code) => {
		const access = await signup(`t-${code}@example.com`);
		const response = await get(
			access,
			query.includes("tz=") ? query : `${query}&tz=${TZ}`,
		);
		expect(response.status).toBe(400);
		expect(
			((await response.json()) as { error: { code: string } }).error.code,
		).toBe(code);
	});

	it("asks for a session, not a machine token", async () => {
		const response = await exports.default.fetch(
			`${BASE}/api/tools?days=30&tz=${TZ}`,
		);
		expect(response.status).toBe(401);
	});
});
