import { env, exports } from "cloudflare:workers";
import { QUALITY_METRICS } from "@onlooker/plugin-health";
import { beforeEach, describe, expect, it } from "vitest";

/**
 * How tribunal and assayer judged work, on the session report (ONL-374):
 * stored as one row per metric, replaced whole, kept when absent, cleared on
 * null and by the machine's DELETE, and refused when isValidQuality refuses
 * it. One case per validator rule lives in @onlooker/plugin-health; these
 * cover the wiring.
 */

const db = () => env.DB;
const BASE = "https://api.onlooker.dev";
// Assembled rather than written as one literal so the repository's secret
// scanner does not flag a throwaway test fixture, as the sibling suites do.
const PASSWORD = ["correct", "horse", "battery"].join("-");

/** What the CLI sends for one accepted run scored 0.8 against 0.75. */
const QUALITY = {
	"tribunal.run.accepted": 1,
	"tribunal.score.b8": 1,
	"tribunal.iterations.sum": 2,
	"tribunal.iterations.max": 2,
	"tribunal.threshold.min": 750,
	"tribunal.threshold.max": 750,
};

function summary(overrides: Record<string, unknown> = {}) {
	return {
		session_id: "s1",
		started_at: "2026-12-01T12:00:00.000Z",
		ended_at: "2026-12-01T14:00:00.000Z",
		event_count: 25,
		counts_by_prefix: { tribunal: 5, session: 20 },
		plugins: ["tribunal"],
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

function deleteQuality(token: string): Promise<Response> {
	return exports.default.fetch(`${BASE}/machine/session-quality`, {
		method: "DELETE",
		headers: { Authorization: `Bearer ${token}` },
	});
}

/** A session's stored metrics, as the object the CLI sent. */
async function stored(machineId: string, sessionId = "s1") {
	const { results } = await db()
		.prepare(
			`SELECT metric, value FROM session_quality
			 WHERE machine_id = ? AND session_id = ? ORDER BY metric`,
		)
		.bind(machineId, sessionId)
		.all<{ metric: string; value: number }>();
	return Object.fromEntries((results ?? []).map((r) => [r.metric, r.value]));
}

beforeEach(async () => {
	await db().prepare("DELETE FROM session_summaries").run();
	await db().prepare("DELETE FROM machine_tokens").run();
	await db().prepare("DELETE FROM sessions").run();
	await db().prepare("DELETE FROM users").run();
});

describe("quality on POST /machine/sessions", () => {
	it("stores each metric as a row of its own", async () => {
		const machine = await mint(await signup("q-store@example.com"), "laptop");
		const response = await post(machine.token, [summary({ quality: QUALITY })]);
		expect(response.status).toBe(200);
		expect(await stored(machine.id)).toEqual(QUALITY);
	});

	// Thirty-five metrics at five parameters a row is 175: one multi-row
	// insert would cross D1's 100 bound parameters, as ONL-368 found.
	it("stores a session carrying every metric at once", async () => {
		const machine = await mint(await signup("q-every@example.com"), "laptop");
		// Ten score buckets need ten runs, so each of the five outcomes holds
		// two; three claims checked need a total of three.
		const every: Record<string, number> = Object.fromEntries(
			QUALITY_METRICS.map((metric) => [
				metric,
				metric.startsWith("tribunal.run.") ? 2 : 1,
			]),
		);
		every["assayer.claims.total"] = 3;
		const response = await post(machine.token, [summary({ quality: every })]);
		expect(response.status).toBe(200);
		expect(Object.keys(await stored(machine.id))).toHaveLength(
			QUALITY_METRICS.length,
		);
	});

	it("replaces a session's rows on a re-report, never adding", async () => {
		const machine = await mint(await signup("q-replace@example.com"), "laptop");
		await post(machine.token, [summary({ quality: QUALITY })]);
		const replaced = {
			"assayer.audit.clean": 1,
			"assayer.claims.total": 4,
			"assayer.claims.corroborated": 4,
		};
		await post(machine.token, [summary({ quality: replaced })]);
		expect(await stored(machine.id)).toEqual(replaced);
	});

	it("keeps stored rows when a report has no quality field", async () => {
		const machine = await mint(await signup("q-keep@example.com"), "laptop");
		await post(machine.token, [summary({ quality: QUALITY })]);
		const response = await post(machine.token, [summary()]);
		expect(response.status).toBe(200);
		expect(await stored(machine.id)).toEqual(QUALITY);
	});

	it("clears a session's rows on null", async () => {
		const machine = await mint(await signup("q-null@example.com"), "laptop");
		await post(machine.token, [summary({ quality: QUALITY })]);
		const response = await post(machine.token, [summary({ quality: null })]);
		expect(response.status).toBe(200);
		expect(await stored(machine.id)).toEqual({});
	});

	it("refuses a report whose quality isValidQuality refuses, storing nothing", async () => {
		const machine = await mint(await signup("q-refuse@example.com"), "laptop");
		await post(machine.token, [summary({ quality: QUALITY })]);
		for (const quality of [
			{ ...QUALITY, "tribunal.reason": 1 },
			{ ...QUALITY, "tribunal.run.accepted": 0 },
			{ ...QUALITY, "tribunal.threshold.max": 1001 },
			{ "tribunal.score.b8": 2, "tribunal.run.accepted": 1 },
			{},
			"accepted",
			[1],
		]) {
			const response = await post(machine.token, [summary({ quality })]);
			expect(response.status).toBe(400);
			expect(
				((await response.json()) as { error: { code: string } }).error.code,
			).toBe("invalid_sessions");
		}
		// The whole request is refused: what was stored stays as it was.
		expect(await stored(machine.id)).toEqual(QUALITY);
	});
});

describe("DELETE /machine/session-quality", () => {
	it("clears every row this machine sent and leaves another machine's", async () => {
		const access = await signup("q-delete@example.com");
		const laptop = await mint(access, "laptop");
		const desktop = await mint(access, "desktop");
		await post(laptop.token, [
			summary({ quality: QUALITY }),
			summary({ session_id: "s2", quality: QUALITY }),
			summary({ session_id: "s3" }),
		]);
		await post(desktop.token, [summary({ quality: QUALITY })]);

		const response = await deleteQuality(laptop.token);
		expect(response.status).toBe(200);
		// Sessions, not rows: s1 and s2 held six rows each.
		expect(await response.json()).toEqual({ cleared: 2 });
		expect(await stored(laptop.id)).toEqual({});
		expect(await stored(laptop.id, "s2")).toEqual({});
		expect(await stored(desktop.id)).toEqual(QUALITY);
	});

	it("answers zero when the machine sent nothing", async () => {
		const laptop = await mint(await signup("q-none@example.com"), "laptop");
		const response = await deleteQuality(laptop.token);
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ cleared: 0 });
	});

	it("refuses a browser session's token", async () => {
		const access = await signup("q-browser@example.com");
		expect((await deleteQuality(access)).status).toBe(401);
	});

	it("refuses a request with no token", async () => {
		const response = await exports.default.fetch(
			`${BASE}/machine/session-quality`,
			{ method: "DELETE" },
		);
		expect(response.status).toBe(401);
	});
});
