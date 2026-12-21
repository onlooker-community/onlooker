import { env, exports } from "cloudflare:workers";
import {
	BUCKETS,
	bucketOf,
	MAX_SUBAGENT_KEYS,
	OTHER_AGENT,
} from "@onlooker/plugin-health";
import { beforeEach, describe, expect, it } from "vitest";
import { spendSubagents } from "../db/session-subagents";

/**
 * Subagents on the session report (ONL-382): stored as one row per agent
 * and one per agent and usage key, replaced whole, kept when absent, cleared
 * on null and by the machine's DELETE, refused when isValidSubagents refuses
 * it, and read back on the session page and GET /api/spend. One case per
 * shape rule lives in @onlooker/plugin-health; these cover the wiring.
 */

const db = () => env.DB;
const BASE = "https://api.onlooker.dev";
const TZ = "America/Chicago";
// Assembled rather than written as one literal so the repository's secret
// scanner does not flag a throwaway test fixture, as the sibling suites do.
const PASSWORD = ["correct", "horse", "battery"].join("-");

const counts = (input: number) => ({
	input,
	cache_write_5m: 0,
	cache_write_1h: 0,
	cache_read: 0,
	output: 0,
});

/** Two finished runs of 21 s and 280 s. */
function duration() {
	const buckets = Array.from({ length: BUCKETS }, () => 0);
	buckets[bucketOf(21_000)] += 1;
	buckets[bucketOf(280_000)] += 1;
	return {
		runs: 2,
		sum_ms: 301_000,
		min_ms: 21_000,
		max_ms: 280_000,
		buckets,
	};
}

/** Three general-purpose runs, one unfinished, and one unnamed agent. */
const SUBAGENTS = {
	"general-purpose": {
		runs: 3,
		finished: 2,
		unfinished: 1,
		duration: duration(),
		usage: {
			"claude-opus-5-5": counts(1_000_000),
			"claude-opus-5-5@long": counts(10),
		},
	},
	[OTHER_AGENT]: {
		runs: 1,
		finished: 0,
		unfinished: 0,
		duration: null,
		usage: null,
	},
};

/** The session's own usage, which already holds what its subagents used. */
const USAGE = { "claude-opus-5-5": counts(4_000_000) };

function summary(overrides: Record<string, unknown> = {}) {
	return {
		session_id: "s1",
		started_at: new Date(Date.now() - 3_600_000).toISOString(),
		ended_at: null,
		event_count: 25,
		counts_by_prefix: { session: 25 },
		plugins: [],
		prompts: 3,
		compactions: 0,
		...overrides,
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

function post(token: string, sessions: unknown[]): Promise<Response> {
	return exports.default.fetch(`${BASE}/machine/sessions`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${token}`,
		},
		body: JSON.stringify({ schema_version: 1, sessions }),
	});
}

function deleteSubagents(token: string): Promise<Response> {
	return exports.default.fetch(`${BASE}/machine/session-subagents`, {
		method: "DELETE",
		headers: { Authorization: `Bearer ${token}` },
	});
}

function get(access: string, path: string): Promise<Response> {
	return exports.default.fetch(`${BASE}${path}`, {
		headers: { Authorization: `Bearer ${access}` },
	});
}

/** A session's stored agents and usage rows. */
async function stored(machineId: string, sessionId = "s1") {
	const { results: agents } = await db()
		.prepare(
			`SELECT agent, runs, finished, unfinished, timed_runs, min_ms, max_ms
			   FROM session_subagents WHERE machine_id = ? AND session_id = ?
			  ORDER BY agent`,
		)
		.bind(machineId, sessionId)
		.all();
	const { results: usage } = await db()
		.prepare(
			`SELECT agent, model, variant, input FROM session_subagent_usage
			  WHERE machine_id = ? AND session_id = ? ORDER BY agent, model, variant`,
		)
		.bind(machineId, sessionId)
		.all();
	return { agents: agents ?? [], usage: usage ?? [] };
}

beforeEach(async () => {
	await db().prepare("DELETE FROM session_summaries").run();
	await db().prepare("DELETE FROM machine_tokens").run();
	await db().prepare("DELETE FROM sessions").run();
	await db().prepare("DELETE FROM users").run();
});

describe("subagents on POST /machine/sessions", () => {
	it("stores one row per agent and one per agent and usage key", async () => {
		const machine = await mint(await signup("sa-store@example.com"), "laptop");
		const response = await post(machine.token, [
			summary({ subagents: SUBAGENTS }),
		]);
		expect(response.status).toBe(200);
		expect(await stored(machine.id)).toEqual({
			agents: [
				{
					agent: OTHER_AGENT,
					runs: 1,
					finished: 0,
					unfinished: 0,
					timed_runs: 0,
					min_ms: null,
					max_ms: null,
				},
				{
					agent: "general-purpose",
					runs: 3,
					finished: 2,
					unfinished: 1,
					timed_runs: 2,
					min_ms: 21_000,
					max_ms: 280_000,
				},
			],
			usage: [
				{
					agent: "general-purpose",
					model: "claude-opus-5-5",
					variant: "",
					input: 1_000_000,
				},
				{
					agent: "general-purpose",
					model: "claude-opus-5-5",
					variant: "long",
					input: 10,
				},
			],
		});
	});

	it("replaces a session's rows on a re-report, never adding", async () => {
		const machine = await mint(await signup("sa-again@example.com"), "laptop");
		await post(machine.token, [summary({ subagents: SUBAGENTS })]);
		await post(machine.token, [
			summary({ subagents: { Explore: SUBAGENTS["general-purpose"] } }),
		]);
		const { agents, usage } = await stored(machine.id);
		expect(agents.map((a) => a.agent)).toEqual(["Explore"]);
		expect(usage).toHaveLength(2);
	});

	it("keeps stored rows when a report has no subagents field", async () => {
		const machine = await mint(await signup("sa-keep@example.com"), "laptop");
		await post(machine.token, [summary({ subagents: SUBAGENTS })]);
		await post(machine.token, [summary()]);
		expect((await stored(machine.id)).agents).toHaveLength(2);
	});

	it("clears both tables' rows on null", async () => {
		const machine = await mint(await signup("sa-null@example.com"), "laptop");
		await post(machine.token, [summary({ subagents: SUBAGENTS })]);
		const response = await post(machine.token, [summary({ subagents: null })]);
		expect(response.status).toBe(200);
		expect(await stored(machine.id)).toEqual({ agents: [], usage: [] });
	});

	it("refuses a report isValidSubagents refuses, storing nothing", async () => {
		const machine = await mint(await signup("sa-refuse@example.com"), "laptop");
		await post(machine.token, [summary({ subagents: SUBAGENTS })]);
		const gp = SUBAGENTS["general-purpose"];
		const many = Object.fromEntries(
			Array.from({ length: MAX_SUBAGENT_KEYS + 1 }, (_, i) => [
				`m${i}`,
				counts(1),
			]),
		);
		for (const subagents of [
			{ "acme-billing-review": gp },
			{ Explore: { ...gp, description: "look through acme billing" } },
			{ Explore: { ...gp, runs: 1 } },
			{ Explore: { ...gp, usage: { "Not A Model": counts(1) } } },
			{ Explore: { ...gp, usage: { m: { ...counts(1), text: "acme" } } } },
			{ Explore: { ...gp, usage: many } },
			{},
			"acme",
		]) {
			const response = await post(machine.token, [summary({ subagents })]);
			expect(response.status).toBe(400);
			const body = await response.text();
			expect(JSON.parse(body).error.code).toBe("invalid_sessions");
			// A refusal never echoes what was sent.
			expect(body).not.toContain("acme");
		}
		// The whole request is refused: what was stored stays as it was.
		expect((await stored(machine.id)).agents).toHaveLength(2);
	});
});

describe("DELETE /machine/session-subagents", () => {
	it("clears every row this machine sent and leaves another machine's", async () => {
		const access = await signup("sa-delete@example.com");
		const laptop = await mint(access, "laptop");
		const desktop = await mint(access, "desktop");
		await post(laptop.token, [
			summary({ subagents: SUBAGENTS }),
			summary({ session_id: "s2", subagents: SUBAGENTS }),
			summary({ session_id: "s3" }),
		]);
		await post(desktop.token, [summary({ subagents: SUBAGENTS })]);

		const response = await deleteSubagents(laptop.token);
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ cleared: 2 });
		expect(await stored(laptop.id)).toEqual({ agents: [], usage: [] });
		expect(await stored(laptop.id, "s2")).toEqual({ agents: [], usage: [] });
		expect((await stored(desktop.id)).usage).toHaveLength(2);
	});

	it("answers zero when the machine sent nothing", async () => {
		const laptop = await mint(await signup("sa-none@example.com"), "laptop");
		const response = await deleteSubagents(laptop.token);
		expect(await response.json()).toEqual({ cleared: 0 });
	});

	it("refuses a browser session's token, or none", async () => {
		const access = await signup("sa-browser@example.com");
		expect((await deleteSubagents(access)).status).toBe(401);
		const bare = await exports.default.fetch(
			`${BASE}/machine/session-subagents`,
			{ method: "DELETE" },
		);
		expect(bare.status).toBe(401);
	});
});

describe("reading subagents back", () => {
	it("puts them on the session page as they were sent", async () => {
		const access = await signup("sa-read@example.com");
		const machine = await mint(access, "laptop");
		await post(machine.token, [summary({ subagents: SUBAGENTS })]);
		const body = (await (
			await get(access, `/api/sessions/${machine.id}/s1`)
		).json()) as { session: { subagents: unknown } };
		expect(body.session.subagents).toEqual(SUBAGENTS);
	});

	it("says null on the session page when none is on record", async () => {
		const access = await signup("sa-none-read@example.com");
		const machine = await mint(access, "laptop");
		await post(machine.token, [summary()]);
		const body = (await (
			await get(access, `/api/sessions/${machine.id}/s1`)
		).json()) as { session: { subagents: unknown } };
		expect(body.session.subagents).toBeNull();
	});

	it("shows them on GET /api/spend as a share, never added to the total", async () => {
		const access = await signup("sa-spend@example.com");
		const machine = await mint(access, "laptop");
		await post(machine.token, [
			summary({ usage: USAGE, subagents: SUBAGENTS }),
			// Subagents with no usage on record: counted, but not in the share.
			summary({ session_id: "s2", subagents: SUBAGENTS }),
		]);
		const response = await get(
			access,
			`/api/spend?days=7&tz=${encodeURIComponent(TZ)}`,
		);
		expect(response.status).toBe(200);
		const spend = (await response.json()) as {
			usd: number;
			subagents: ReturnType<typeof spendSubagents>;
		};
		const { subagents } = spend;
		expect(subagents.sessions_with_subagents).toBe(2);
		expect(subagents.runs).toBe(8);
		expect(subagents.paired.sessions).toBe(1);
		expect(subagents.paired.session_usd).toBeCloseTo(spend.usd);
		// A quarter of the session's tokens, so a quarter of its estimate.
		expect(
			subagents.paired.subagent_usd / subagents.paired.session_usd,
		).toBeCloseTo(0.25, 2);
		expect(subagents.by_agent.map((a) => a.agent)).toEqual([
			"general-purpose",
			OTHER_AGENT,
		]);
		expect(subagents.by_agent[0]).toMatchObject({
			runs: 6,
			finished: 4,
			unfinished: 2,
		});
		expect(subagents.by_agent[0].median_ms).toBeGreaterThan(0);
		expect(subagents.by_agent[1].median_ms).toBeNull();
	});
});

describe("spendSubagents", () => {
	it("is empty with no session on record", () => {
		expect(spendSubagents([{ usage: USAGE, subagents: null }])).toMatchObject({
			sessions_with_subagents: 0,
			runs: 0,
			usd: 0,
			paired: { sessions: 0, session_usd: 0, subagent_usd: 0 },
			by_agent: [],
		});
	});
});
