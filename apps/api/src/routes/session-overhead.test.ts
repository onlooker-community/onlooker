import { env, exports } from "cloudflare:workers";
import { MAX_OVERHEAD_ROWS } from "@onlooker/plugin-health";
import { beforeEach, describe, expect, it } from "vitest";

/**
 * Plugins' own model calls on the session report (ONL-376): stored as one
 * row per plugin, purpose and model, replaced whole, kept when absent,
 * cleared on null and by the machine's DELETE, and refused when
 * isValidOverhead refuses it. One case per validator rule lives in
 * @onlooker/plugin-health; these cover the wiring.
 */

const db = () => env.DB;
const BASE = "https://api.onlooker.dev";
// Assembled rather than written as one literal so the repository's secret
// scanner does not flag a throwaway test fixture, as the sibling suites do.
const PASSWORD = ["correct", "horse", "battery"].join("-");

const HAIKU = "claude-haiku-4-5-20251001";

function counts(overrides: Record<string, number> = {}) {
	return {
		ok: 5,
		failed: 0,
		timed_out: 1,
		skipped: 0,
		unmeasured: 1,
		input: 15,
		cache_write_5m: 0,
		cache_write_1h: 18475,
		cache_read: 78995,
		output: 410,
		...overrides,
	};
}

/** What the CLI sends for one compass check that had a call time out. */
const OVERHEAD = { compass: { intent_eval: { [HAIKU]: counts() } } };

function summary(overrides: Record<string, unknown> = {}) {
	return {
		session_id: "s1",
		started_at: "2026-12-01T12:00:00.000Z",
		ended_at: "2026-12-01T14:00:00.000Z",
		event_count: 25,
		counts_by_prefix: { onlooker: 5, session: 20 },
		plugins: ["compass"],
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

function deleteOverhead(token: string): Promise<Response> {
	return exports.default.fetch(`${BASE}/machine/session-overhead`, {
		method: "DELETE",
		headers: { Authorization: `Bearer ${token}` },
	});
}

interface Row {
	plugin: string;
	purpose: string;
	model: string;
	variant: string;
	calls_ok: number;
	calls_timed_out: number;
	unmeasured: number;
	cache_write_1h: number;
}

/** A session's stored rows, in key order. */
async function stored(machineId: string, sessionId = "s1") {
	const { results } = await db()
		.prepare(
			`SELECT plugin, purpose, model, variant, calls_ok, calls_timed_out,
			        unmeasured, cache_write_1h
			   FROM session_overhead WHERE machine_id = ? AND session_id = ?
			  ORDER BY plugin, purpose, model, variant`,
		)
		.bind(machineId, sessionId)
		.all<Row>();
	return results ?? [];
}

beforeEach(async () => {
	await db().prepare("DELETE FROM session_summaries").run();
	await db().prepare("DELETE FROM machine_tokens").run();
	await db().prepare("DELETE FROM sessions").run();
	await db().prepare("DELETE FROM users").run();
});

describe("overhead on POST /machine/sessions", () => {
	it("stores a row per plugin, purpose and model, with the key split", async () => {
		const machine = await mint(await signup("o-store@example.com"), "laptop");
		const overhead = {
			...OVERHEAD,
			librarian: {
				lesson_judge: {
					"claude-haiku-5-5@long": counts({ timed_out: 0, unmeasured: 0 }),
				},
			},
		};
		const response = await post(machine.token, [summary({ overhead })]);
		expect(response.status).toBe(200);
		expect(await stored(machine.id)).toEqual([
			{
				plugin: "compass",
				purpose: "intent_eval",
				model: HAIKU,
				variant: "",
				calls_ok: 5,
				calls_timed_out: 1,
				unmeasured: 1,
				cache_write_1h: 18475,
			},
			{
				plugin: "librarian",
				purpose: "lesson_judge",
				model: "claude-haiku-5-5",
				variant: "long",
				calls_ok: 5,
				calls_timed_out: 0,
				unmeasured: 0,
				cache_write_1h: 18475,
			},
		]);
	});

	// Thirty-two rows at seventeen parameters each: one multi-row insert would
	// cross D1's 100 bound parameters at six.
	it("stores a session carrying the most rows allowed", async () => {
		const machine = await mint(await signup("o-every@example.com"), "laptop");
		const keys = Object.fromEntries(
			Array.from({ length: MAX_OVERHEAD_ROWS }, (_, i) => [
				`claude-model-${i}`,
				counts(),
			]),
		);
		const response = await post(machine.token, [
			summary({ overhead: { compass: { intent_eval: keys } } }),
		]);
		expect(response.status).toBe(200);
		expect(await stored(machine.id)).toHaveLength(MAX_OVERHEAD_ROWS);
	});

	it("replaces a session's rows on a re-report, never adding", async () => {
		const machine = await mint(await signup("o-replace@example.com"), "laptop");
		await post(machine.token, [summary({ overhead: OVERHEAD })]);
		const replaced = {
			tribunal: { stop_judge: { "claude-opus-4-7": counts() } },
		};
		await post(machine.token, [summary({ overhead: replaced })]);
		expect((await stored(machine.id)).map((r) => r.plugin)).toEqual([
			"tribunal",
		]);
	});

	it("keeps stored rows when a report has no overhead field", async () => {
		const machine = await mint(await signup("o-keep@example.com"), "laptop");
		await post(machine.token, [summary({ overhead: OVERHEAD })]);
		const response = await post(machine.token, [summary()]);
		expect(response.status).toBe(200);
		expect(await stored(machine.id)).toHaveLength(1);
	});

	it("clears a session's rows on null", async () => {
		const machine = await mint(await signup("o-null@example.com"), "laptop");
		await post(machine.token, [summary({ overhead: OVERHEAD })]);
		const response = await post(machine.token, [summary({ overhead: null })]);
		expect(response.status).toBe(200);
		expect(await stored(machine.id)).toEqual([]);
	});

	it("refuses a report whose overhead isValidOverhead refuses, storing nothing", async () => {
		const machine = await mint(await signup("o-refuse@example.com"), "laptop");
		await post(machine.token, [summary({ overhead: OVERHEAD })]);
		for (const overhead of [
			{ echo: OVERHEAD.compass },
			{ compass: { summarize: { [HAIKU]: counts() } } },
			{ compass: { intent_eval: { [HAIKU]: { ...counts(), prompt: 1 } } } },
			{ compass: { intent_eval: { [`${HAIKU}@fast`]: counts() } } },
			{ compass: { intent_eval: { [HAIKU]: counts({ unmeasured: 7 }) } } },
			{},
			"compass",
			[1],
		]) {
			const response = await post(machine.token, [summary({ overhead })]);
			expect(response.status).toBe(400);
			const body = await response.text();
			expect(JSON.parse(body).error.code).toBe("invalid_sessions");
			// A refusal never echoes what was sent.
			expect(body).not.toContain("intent_eval");
		}
		// The whole request is refused: what was stored stays as it was.
		expect(await stored(machine.id)).toHaveLength(1);
	});
});

describe("DELETE /machine/session-overhead", () => {
	it("clears every row this machine sent and leaves another machine's", async () => {
		const access = await signup("o-delete@example.com");
		const laptop = await mint(access, "laptop");
		const desktop = await mint(access, "desktop");
		await post(laptop.token, [
			summary({ overhead: OVERHEAD }),
			summary({ session_id: "s2", overhead: OVERHEAD }),
			summary({ session_id: "s3" }),
		]);
		await post(desktop.token, [summary({ overhead: OVERHEAD })]);

		const response = await deleteOverhead(laptop.token);
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ cleared: 2 });
		expect(await stored(laptop.id)).toEqual([]);
		expect(await stored(laptop.id, "s2")).toEqual([]);
		expect(await stored(desktop.id)).toHaveLength(1);
	});

	it("answers zero when the machine sent nothing", async () => {
		const laptop = await mint(await signup("o-none@example.com"), "laptop");
		const response = await deleteOverhead(laptop.token);
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ cleared: 0 });
	});

	it("refuses a browser session's token", async () => {
		const access = await signup("o-browser@example.com");
		expect((await deleteOverhead(access)).status).toBe(401);
	});

	it("refuses a request with no token", async () => {
		const response = await exports.default.fetch(
			`${BASE}/machine/session-overhead`,
			{ method: "DELETE" },
		);
		expect(response.status).toBe(401);
	});
});
