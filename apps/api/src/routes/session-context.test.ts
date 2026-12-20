import { env, exports } from "cloudflare:workers";
import { CONTEXT_BUCKETS, MAX_COMPACTIONS } from "@onlooker/plugin-health";
import { beforeEach, describe, expect, it } from "vitest";
import { contextReport, spreadOf } from "../db/session-context";

/**
 * Context sizes on the session report (ONL-380): stored as one row per
 * session and one per compaction, replaced whole, kept when absent, cleared
 * on null and by the machine's DELETE, refused when isValidContext refuses
 * it, and read back on the session page and GET /api/context. One case per
 * validator rule lives in @onlooker/plugin-health; these cover the wiring.
 */

const db = () => env.DB;
const BASE = "https://api.onlooker.dev";
// Assembled rather than written as one literal so the repository's secret
// scanner does not flag a throwaway test fixture, as the sibling suites do.
const PASSWORD = ["correct", "horse", "battery"].join("-");

const buckets = (...placed: [index: number, count: number][]) => {
	const out = Array.from({ length: CONTEXT_BUCKETS }, () => 0);
	for (const [i, n] of placed) out[i] = n;
	return out;
};

const compaction = (overrides: Record<string, unknown> = {}) => ({
	trigger: "auto",
	pre_tokens: 366_004,
	post_tokens: 5120,
	duration_ms: 48_210,
	...overrides,
});

/** A session that peaked at 412k and compacted once after 14 prompts. */
const CONTEXT = {
	requests: 3,
	dropped: 0,
	peak_tokens: 412_300,
	// 400,000 to 600,000 is bucket 6.
	buckets: buckets([0, 1], [3, 1], [6, 1]),
	prompts_before_first_compaction: 14,
	compactions: [
		compaction(),
		compaction({ trigger: "manual", pre_tokens: null }),
	],
	compactions_total: 2,
};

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

function deleteContext(token: string): Promise<Response> {
	return exports.default.fetch(`${BASE}/machine/session-context`, {
		method: "DELETE",
		headers: { Authorization: `Bearer ${token}` },
	});
}

function get(access: string, path: string): Promise<Response> {
	return exports.default.fetch(`${BASE}${path}`, {
		headers: { Authorization: `Bearer ${access}` },
	});
}

/** A session's stored row and compactions. */
async function stored(machineId: string, sessionId = "s1") {
	const row = await db()
		.prepare(
			`SELECT requests, peak_tokens, prompts_before_first_compaction,
			        compactions_total, b0, b3, b6
			   FROM session_context WHERE machine_id = ? AND session_id = ?`,
		)
		.bind(machineId, sessionId)
		.first();
	const { results } = await db()
		.prepare(
			`SELECT seq, trigger, pre_tokens FROM session_compactions
			  WHERE machine_id = ? AND session_id = ? ORDER BY seq`,
		)
		.bind(machineId, sessionId)
		.all();
	return { row, compactions: results ?? [] };
}

beforeEach(async () => {
	await db().prepare("DELETE FROM session_summaries").run();
	await db().prepare("DELETE FROM machine_tokens").run();
	await db().prepare("DELETE FROM sessions").run();
	await db().prepare("DELETE FROM users").run();
});

describe("context on POST /machine/sessions", () => {
	it("stores the session's row and each compaction in order", async () => {
		const machine = await mint(await signup("c-store@example.com"), "laptop");
		const response = await post(machine.token, [summary({ context: CONTEXT })]);
		expect(response.status).toBe(200);
		expect(await stored(machine.id)).toEqual({
			row: {
				requests: 3,
				peak_tokens: 412_300,
				prompts_before_first_compaction: 14,
				compactions_total: 2,
				b0: 1,
				b3: 1,
				b6: 1,
			},
			compactions: [
				{ seq: 0, trigger: "auto", pre_tokens: 366_004 },
				{ seq: 1, trigger: "manual", pre_tokens: null },
			],
		});
	});

	// Sixty-four inserts in one batch, one statement each, for D1's 100
	// bound parameters.
	it("stores a session carrying the most compactions listed", async () => {
		const machine = await mint(await signup("c-every@example.com"), "laptop");
		const context = {
			...CONTEXT,
			compactions: Array.from({ length: MAX_COMPACTIONS }, () => compaction()),
			compactions_total: MAX_COMPACTIONS + 3,
		};
		const response = await post(machine.token, [summary({ context })]);
		expect(response.status).toBe(200);
		expect((await stored(machine.id)).compactions).toHaveLength(
			MAX_COMPACTIONS,
		);
	});

	it("replaces a session's rows on a re-report, never adding", async () => {
		const machine = await mint(await signup("c-replace@example.com"), "laptop");
		await post(machine.token, [summary({ context: CONTEXT })]);
		const fewer = {
			...CONTEXT,
			compactions: [compaction()],
			compactions_total: 1,
		};
		await post(machine.token, [summary({ context: fewer })]);
		const { row, compactions } = await stored(machine.id);
		expect(row?.compactions_total).toBe(1);
		expect(compactions).toHaveLength(1);
	});

	it("keeps stored rows when a report has no context field", async () => {
		const machine = await mint(await signup("c-keep@example.com"), "laptop");
		await post(machine.token, [summary({ context: CONTEXT })]);
		const response = await post(machine.token, [summary()]);
		expect(response.status).toBe(200);
		expect((await stored(machine.id)).compactions).toHaveLength(2);
	});

	it("clears both tables' rows on null", async () => {
		const machine = await mint(await signup("c-null@example.com"), "laptop");
		await post(machine.token, [summary({ context: CONTEXT })]);
		const response = await post(machine.token, [summary({ context: null })]);
		expect(response.status).toBe(200);
		expect(await stored(machine.id)).toEqual({ row: null, compactions: [] });
	});

	it("refuses a report whose context isValidContext refuses, storing nothing", async () => {
		const machine = await mint(await signup("c-refuse@example.com"), "laptop");
		await post(machine.token, [summary({ context: CONTEXT })]);
		for (const context of [
			{ ...CONTEXT, requests: 4 },
			{ ...CONTEXT, peak_tokens: 10 },
			{ ...CONTEXT, summary: "Refactor billing.ts" },
			{ ...CONTEXT, compactions: [{ ...compaction(), text: "billing" }] },
			{ ...CONTEXT, prompts_before_first_compaction: null },
			{},
			"412300",
		]) {
			const response = await post(machine.token, [summary({ context })]);
			expect(response.status).toBe(400);
			const body = await response.text();
			expect(JSON.parse(body).error.code).toBe("invalid_sessions");
			// A refusal never echoes what was sent.
			expect(body).not.toContain("billing");
		}
		// The whole request is refused: what was stored stays as it was.
		expect((await stored(machine.id)).row?.peak_tokens).toBe(412_300);
	});
});

describe("DELETE /machine/session-context", () => {
	it("clears every row this machine sent and leaves another machine's", async () => {
		const access = await signup("c-delete@example.com");
		const laptop = await mint(access, "laptop");
		const desktop = await mint(access, "desktop");
		await post(laptop.token, [
			summary({ context: CONTEXT }),
			summary({ session_id: "s2", context: CONTEXT }),
			summary({ session_id: "s3" }),
		]);
		await post(desktop.token, [summary({ context: CONTEXT })]);

		const response = await deleteContext(laptop.token);
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ cleared: 2 });
		expect(await stored(laptop.id)).toEqual({ row: null, compactions: [] });
		expect(await stored(laptop.id, "s2")).toEqual({
			row: null,
			compactions: [],
		});
		expect((await stored(desktop.id)).compactions).toHaveLength(2);
	});

	it("answers zero when the machine sent nothing", async () => {
		const laptop = await mint(await signup("c-none@example.com"), "laptop");
		const response = await deleteContext(laptop.token);
		expect(await response.json()).toEqual({ cleared: 0 });
	});

	it("refuses a browser session's token, or none", async () => {
		const access = await signup("c-browser@example.com");
		expect((await deleteContext(access)).status).toBe(401);
		const bare = await exports.default.fetch(
			`${BASE}/machine/session-context`,
			{ method: "DELETE" },
		);
		expect(bare.status).toBe(401);
	});
});

describe("reading context back", () => {
	it("puts it on the session page, compactions in order", async () => {
		const access = await signup("c-read@example.com");
		const machine = await mint(access, "laptop");
		await post(machine.token, [summary({ context: CONTEXT })]);
		const response = await get(access, `/api/sessions/${machine.id}/s1`);
		const body = (await response.json()) as {
			session: { context: typeof CONTEXT | null };
		};
		expect(body.session.context).toEqual(CONTEXT);
	});

	it("says null on the session page when none is on record", async () => {
		const access = await signup("c-none-read@example.com");
		const machine = await mint(access, "laptop");
		await post(machine.token, [summary()]);
		const body = (await (
			await get(access, `/api/sessions/${machine.id}/s1`)
		).json()) as { session: { context: unknown } };
		expect(body.session.context).toBeNull();
	});

	it("sums the period's sessions on GET /api/context", async () => {
		const access = await signup("c-period@example.com");
		const machine = await mint(access, "laptop");
		await post(machine.token, [
			summary({ context: CONTEXT }),
			summary({
				session_id: "s2",
				context: {
					...CONTEXT,
					requests: 1,
					peak_tokens: 20_000,
					buckets: buckets([0, 1]),
					prompts_before_first_compaction: null,
					compactions: [],
					compactions_total: 0,
				},
			}),
			summary({ session_id: "s3" }),
		]);
		const response = await get(access, "/api/context?days=7&tz=UTC");
		expect(response.status).toBe(200);
		const report = (await response.json()) as Record<string, unknown>;
		expect(report).toMatchObject({
			days: 7,
			sessions_in_period: 3,
			sessions_with_context: 2,
			peak_buckets: buckets([0, 1], [6, 1]),
			request_buckets: buckets([0, 2], [3, 1], [6, 1]),
			compacted_sessions: 1,
			prompts_before_first: { count: 1, median: 14 },
			compactions: {
				total: 2,
				by_trigger: { auto: 1, manual: 1, other: 0 },
				ratio_buckets: [0, 0, 1, 0, 0],
				ratio_unknown: 1,
			},
		});
	});

	it("refuses GET /api/context without a period or a timezone", async () => {
		const access = await signup("c-bad@example.com");
		expect((await get(access, "/api/context?tz=UTC")).status).toBe(400);
		expect((await get(access, "/api/context?days=7")).status).toBe(400);
	});
});

describe("contextReport", () => {
	it("counts a session with no context toward the period only", () => {
		expect(contextReport([null, null])).toMatchObject({
			sessions_in_period: 2,
			sessions_with_context: 0,
			compacted_sessions: 0,
			prompts_before_first: null,
		});
	});

	it("takes nearest-rank quartiles", () => {
		expect(spreadOf([4, 1, 3, 2])).toEqual({
			count: 4,
			p25: 1,
			median: 2,
			p75: 3,
			max: 4,
		});
		expect(spreadOf([])).toBeNull();
	});
});
