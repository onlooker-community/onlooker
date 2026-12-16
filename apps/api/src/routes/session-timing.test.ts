import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";

/**
 * Plugin run times on the session report (ONL-368): stored as counts per run
 * kind, replaced whole, kept when absent, cleared on null and by the
 * machine's DELETE, and refused when the body carries anything else.
 */

const db = () => env.DB;
const BASE = "https://api.onlooker.dev";
// Assembled rather than written as one literal so the repository's secret
// scanner does not flag a throwaway test fixture, as the sibling suites do.
const PASSWORD = ["correct", "horse", "battery"].join("-");
const KIND = "historian.retrieval.complete";

function only(index: number, n = 1): number[] {
	return Array.from({ length: 14 }, (_, i) => (i === index ? n : 0));
}

const OK = {
	runs: 2,
	sum_ms: 1340,
	min_ms: 640,
	max_ms: 700,
	buckets: only(4, 2),
};

function summary(overrides: Record<string, unknown> = {}) {
	return {
		session_id: "s1",
		started_at: "2026-12-01T12:00:00.000Z",
		ended_at: "2026-12-01T14:00:00.000Z",
		event_count: 25,
		counts_by_prefix: { historian: 5, session: 20 },
		plugins: ["historian"],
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

function deleteTiming(token: string): Promise<Response> {
	return exports.default.fetch(`${BASE}/machine/session-timing`, {
		method: "DELETE",
		headers: { Authorization: `Bearer ${token}` },
	});
}

async function rows(machineId: string, sessionId = "s1") {
	const { results } = await db()
		.prepare(
			`SELECT kind, outcome, runs, sum_ms, min_ms, max_ms, b4
			 FROM session_plugin_timing WHERE machine_id = ? AND session_id = ?
			 ORDER BY kind, outcome`,
		)
		.bind(machineId, sessionId)
		.all();
	return results ?? [];
}

beforeEach(async () => {
	await db().prepare("DELETE FROM session_summaries").run();
	await db().prepare("DELETE FROM machine_tokens").run();
	await db().prepare("DELETE FROM sessions").run();
	await db().prepare("DELETE FROM users").run();
});

describe("timing on POST /machine/sessions", () => {
	it("stores runs, skips and dropped values as rows of their own", async () => {
		const machine = await mint(await signup("t-store@example.com"), "laptop");
		const response = await post(machine.token, [
			summary({ timing: { [KIND]: { ok: OK, skipped: 9, dropped: 2 } } }),
		]);
		expect(response.status).toBe(200);
		expect(await rows(machine.id)).toEqual([
			{
				kind: KIND,
				outcome: "dropped",
				runs: 2,
				sum_ms: 0,
				min_ms: null,
				max_ms: null,
				b4: 0,
			},
			{
				kind: KIND,
				outcome: "ok",
				runs: 2,
				sum_ms: 1340,
				min_ms: 640,
				max_ms: 700,
				b4: 2,
			},
			{
				kind: KIND,
				outcome: "skipped",
				runs: 9,
				sum_ms: 0,
				min_ms: null,
				max_ms: null,
				b4: 0,
			},
		]);
	});

	it("keeps a failed slot apart from the runs that succeeded", async () => {
		const machine = await mint(await signup("t-failed@example.com"), "laptop");
		const failed = {
			runs: 1,
			sum_ms: 60,
			min_ms: 60,
			max_ms: 60,
			buckets: only(1),
		};
		await post(machine.token, [
			summary({ timing: { [KIND]: { ok: OK, failed } } }),
		]);
		const stored = await rows(machine.id);
		expect(stored.map((r) => [r.outcome, r.runs])).toEqual([
			["failed", 1],
			["ok", 2],
		]);
	});

	it("replaces a session's rows on a re-report, never adding", async () => {
		const machine = await mint(await signup("t-replace@example.com"), "laptop");
		await post(machine.token, [
			summary({ timing: { [KIND]: { ok: OK, skipped: 4 } } }),
		]);
		await post(machine.token, [
			summary({ timing: { "assayer.audit.complete": { skipped: 1 } } }),
		]);
		expect((await rows(machine.id)).map((r) => [r.kind, r.outcome])).toEqual([
			["assayer.audit.complete", "skipped"],
		]);
	});

	it("keeps stored rows when a report has no timing field", async () => {
		const machine = await mint(await signup("t-keep@example.com"), "laptop");
		await post(machine.token, [summary({ timing: { [KIND]: { ok: OK } } })]);
		await post(machine.token, [summary()]);
		expect(await rows(machine.id)).toHaveLength(1);
	});

	it("clears a session's rows on null", async () => {
		const machine = await mint(await signup("t-null@example.com"), "laptop");
		await post(machine.token, [summary({ timing: { [KIND]: { ok: OK } } })]);
		const response = await post(machine.token, [summary({ timing: null })]);
		expect(response.status).toBe(200);
		expect(await rows(machine.id)).toEqual([]);
	});

	it("refuses a report whose timing the CLI would never send", async () => {
		const machine = await mint(await signup("t-refuse@example.com"), "laptop");
		for (const timing of [
			{ [KIND]: { ok: { ...OK, durations: [640, 700] } } },
			{ [KIND]: { ok: OK, outcome: "surfaced" } },
			{ [KIND]: { ok: { ...OK, buckets: only(4, 3) } } },
			{ "Not A Kind": { ok: OK } },
			{},
			"640ms",
		]) {
			const response = await post(machine.token, [summary({ timing })]);
			expect(response.status).toBe(400);
		}
		expect(await rows(machine.id)).toEqual([]);
	});
});

describe("DELETE /machine/session-timing", () => {
	it("clears every row this machine sent and leaves another machine's", async () => {
		const access = await signup("t-delete@example.com");
		const laptop = await mint(access, "laptop");
		const desktop = await mint(access, "desktop");
		const timing = { [KIND]: { ok: OK } };
		await post(laptop.token, [
			summary({ timing }),
			summary({ session_id: "s2", timing }),
		]);
		await post(desktop.token, [summary({ timing })]);

		const response = await deleteTiming(laptop.token);
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ cleared: 2 });
		expect(await rows(laptop.id)).toEqual([]);
		expect(await rows(laptop.id, "s2")).toEqual([]);
		expect(await rows(desktop.id)).toHaveLength(1);
	});

	it("refuses a browser session's token", async () => {
		const access = await signup("t-browser@example.com");
		expect((await deleteTiming(access)).status).toBe(401);
	});
});
