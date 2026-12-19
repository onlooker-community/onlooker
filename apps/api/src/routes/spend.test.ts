import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PRICES_AS_OF } from "../pricing.js";

/**
 * Token counts on a session, and what they would cost (ONL-343): the report,
 * the clear, the session reads, /api/spend and the projects read.
 */

const db = () => env.DB;
const BASE = "https://api.onlooker.dev";
// Assembled for the reason routes/sessions.test.ts gives.
const PASSWORD = ["correct", "horse", "battery"].join("-");
const TZ = "America/New_York";
const MILLION = 1_000_000;
const REMOTE_A = "aaaaaaaaaaaa";
const REMOTE_B = "bbbbbbbbbbbb";

function counts(partial: Record<string, number> = {}) {
	return {
		input: 0,
		cache_write_5m: 0,
		cache_write_1h: 0,
		cache_read: 0,
		output: 0,
		...partial,
	};
}

function summary(overrides: Record<string, unknown> = {}) {
	return {
		session_id: "s1",
		started_at: "2026-12-10T15:00:00.000Z",
		ended_at: "2026-12-10T16:00:00.000Z",
		event_count: 40,
		counts_by_prefix: { tool: 40 },
		counts_by_project: {},
		plugins: ["onlooker"],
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

async function mint(
	access: string,
	name: string,
): Promise<{ id: string; token: string }> {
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

function get(access: string, path: string): Promise<Response> {
	return exports.default.fetch(`${BASE}${path}`, {
		headers: { Authorization: `Bearer ${access}` },
	});
}

async function spend(access: string, query = "days=30") {
	const response = await get(
		access,
		`/api/spend?${query}&tz=${encodeURIComponent(TZ)}`,
	);
	expect(response.status).toBe(200);
	// biome-ignore lint/suspicious/noExplicitAny: a response body under test
	return (await response.json()) as any;
}

async function sessionsOf(access: string) {
	const response = await get(access, "/api/sessions");
	// biome-ignore lint/suspicious/noExplicitAny: a response body under test
	return ((await response.json()) as any).sessions as any[];
}

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ["Date"] });
	// Noon on Friday 2026-12-11 in New York.
	vi.setSystemTime(new Date("2026-12-11T17:00:00.000Z"));
	await db().prepare("DELETE FROM session_usage").run();
	await db().prepare("DELETE FROM session_summaries").run();
	await db().prepare("DELETE FROM machine_tokens").run();
	await db().prepare("DELETE FROM sessions").run();
	await db().prepare("DELETE FROM users").run();
});

afterEach(() => {
	vi.useRealTimers();
});

describe("POST /machine/sessions with usage", () => {
	it("stores a session's counts and reads them back with a cost", async () => {
		const access = await signup("store@example.com");
		const machine = await mint(access, "laptop");

		const response = await post(machine.token, [
			summary({
				usage: {
					"claude-opus-5-5": counts({ input: MILLION, output: MILLION }),
				},
			}),
		]);
		expect(response.status).toBe(200);

		const [session] = await sessionsOf(access);
		expect(session.usage).toEqual({
			"claude-opus-5-5": counts({ input: MILLION, output: MILLION }),
		});
		// $4 in, $20 out per million.
		expect(session.cost.usd).toBeCloseTo(24, 10);
		expect(session.cost.unpriced).toEqual([]);
	});

	it("reads a session with no usage as null, never as zero", async () => {
		const access = await signup("none@example.com");
		const machine = await mint(access, "laptop");
		await post(machine.token, [summary()]);

		const [session] = await sessionsOf(access);
		expect(session.usage).toBeNull();
		expect(session.cost).toBeNull();
	});

	it("keeps stored usage when a report has none, and clears it on null", async () => {
		const access = await signup("keep@example.com");
		const machine = await mint(access, "laptop");
		const usage = { "claude-haiku-5-5": counts({ output: 10 }) };

		await post(machine.token, [summary({ usage })]);
		await post(machine.token, [summary()]);
		expect((await sessionsOf(access))[0].usage).toEqual(usage);

		await post(machine.token, [summary({ usage: null })]);
		expect((await sessionsOf(access))[0].usage).toBeNull();
	});

	it("replaces a session's usage whole, so a key can drop out", async () => {
		const access = await signup("replace@example.com");
		const machine = await mint(access, "laptop");

		await post(machine.token, [
			summary({
				usage: {
					"claude-opus-5-5": counts({ output: 1 }),
					"claude-haiku-5-5": counts({ output: 1 }),
				},
			}),
		]);
		await post(machine.token, [
			summary({ usage: { "claude-opus-5-5": counts({ output: 5 }) } }),
		]);

		expect((await sessionsOf(access))[0].usage).toEqual({
			"claude-opus-5-5": counts({ output: 5 }),
		});
	});

	// A re-sync sends the same session again; it must land the same.
	it("is idempotent on re-sync", async () => {
		const access = await signup("again@example.com");
		const machine = await mint(access, "laptop");
		const usage = {
			"claude-opus-5-5": counts({ input: 3, output: 4 }),
			"claude-haiku-5-5@long": counts({ cache_read: 200_000 }),
		};

		await post(machine.token, [summary({ usage })]);
		await post(machine.token, [summary({ usage })]);

		expect((await sessionsOf(access))[0].usage).toEqual(usage);
		const { results } = await db()
			.prepare("SELECT COUNT(*) AS n FROM session_usage")
			.all<{ n: number }>();
		expect(results[0].n).toBe(2);
	});

	describe("refuses usage the CLI would never send", () => {
		const cases: Array<[string, unknown]> = [
			["a negative count", { "claude-opus-5-5": counts({ input: -1 }) }],
			["a fraction", { "claude-opus-5-5": counts({ input: 1.5 }) }],
			[
				"a count as text",
				{ "claude-opus-5-5": counts({ input: "1" as never }) },
			],
			[
				"a count over the cap",
				{ "claude-opus-5-5": counts({ input: 1_000_000_000_001 }) },
			],
			["a missing category", { "claude-opus-5-5": { input: 1 } }],
			[
				"an extra category",
				{ "claude-opus-5-5": { ...counts(), cache_write: 1 } },
			],
			["a model id with a space", { "claude opus": counts() }],
			["a model id too long", { [`m${"x".repeat(64)}`]: counts() }],
			["an unknown variant", { "claude-opus-5-5@priority": counts() }],
			["a variant out of order", { "claude-opus-5-5@us+fast": counts() }],
			["a variant repeated", { "claude-opus-5-5@us+us": counts() }],
			[
				"too many models",
				Object.fromEntries(
					Array.from({ length: 33 }, (_, i) => [`model-${i}`, counts()]),
				),
			],
			["an array", []],
		];

		for (const [name, usage] of cases) {
			it(name, async () => {
				const access = await signup("refused@example.com");
				const machine = await mint(access, "laptop");
				const response = await post(machine.token, [summary({ usage })]);
				expect(response.status).toBe(400);
			});
		}
	});

	// Counts are the only new thing that leaves a machine; a refusal must not
	// send them anywhere else - not back in the error, not to the log.
	it("never echoes usage in a refusal or the log", async () => {
		const access = await signup("quiet@example.com");
		const machine = await mint(access, "laptop");
		const logged: string[] = [];
		const capture = (...args: unknown[]) => {
			logged.push(args.map((arg) => JSON.stringify(arg) ?? "").join(" "));
		};
		const spies = (["log", "info", "warn", "error"] as const).map((level) =>
			vi.spyOn(console, level).mockImplementation(capture),
		);

		const response = await post(machine.token, [
			summary({
				usage: {
					"claude-opus-5-5": counts({ input: 987_654_321, output: -1 }),
				},
			}),
		]);
		for (const spy of spies) spy.mockRestore();

		expect(response.status).toBe(400);
		const body = await response.text();
		for (const text of [body, ...logged]) {
			expect(text).not.toContain("987654321");
			expect(text).not.toContain("claude-opus-5-5");
		}
	});

	it("accepts every variant the CLI writes", async () => {
		const access = await signup("variants@example.com");
		const machine = await mint(access, "laptop");
		const response = await post(machine.token, [
			summary({
				usage: {
					unknown: counts({ output: 1 }),
					"claude-haiku-4-5-20251001": counts({ output: 1 }),
					"claude-haiku-5-5@long+us": counts({ output: 1 }),
					"claude-opus-5-5@fast+long+other+us": counts({ output: 1 }),
				},
			}),
		]);
		expect(response.status).toBe(200);
	});
});

describe("usage stays with its owner", () => {
	it("shows one account's usage to that account only", async () => {
		const ada = await signup("ada@example.com");
		const bea = await signup("bea@example.com");
		const adaMachine = await mint(ada, "laptop");
		await post(adaMachine.token, [
			summary({ usage: { "claude-opus-5-5": counts({ output: MILLION }) } }),
		]);

		expect(await sessionsOf(bea)).toEqual([]);
		const other = await get(bea, `/api/sessions/${adaMachine.id}/s1`);
		expect(other.status).toBe(404);
		const theirs = await spend(bea);
		expect(theirs.sessions_with_usage).toBe(0);
		expect(theirs.usd).toBe(0);
	});

	it("carries usage and cost on the session's own read", async () => {
		const access = await signup("detail@example.com");
		const machine = await mint(access, "laptop");
		await post(machine.token, [
			summary({ usage: { "claude-sonnet-5-5": counts({ output: MILLION }) } }),
		]);

		const response = await get(access, `/api/sessions/${machine.id}/s1`);
		// biome-ignore lint/suspicious/noExplicitAny: a response body under test
		const { session } = (await response.json()) as any;
		expect(session.cost.usd).toBeCloseTo(10, 10);
	});
});

describe("DELETE /machine/session-usage", () => {
	it("clears every count this machine sent, and only this machine's", async () => {
		const access = await signup("clear@example.com");
		const laptop = await mint(access, "laptop");
		const desktop = await mint(access, "desktop");
		const usage = { "claude-opus-5-5": counts({ output: 1 }) };
		await post(laptop.token, [
			summary({ usage }),
			summary({ session_id: "s2", usage }),
		]);
		await post(desktop.token, [summary({ session_id: "d1", usage })]);

		const response = await exports.default.fetch(
			`${BASE}/machine/session-usage`,
			{
				method: "DELETE",
				headers: { Authorization: `Bearer ${laptop.token}` },
			},
		);
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ cleared: 2 });

		const sessions = await sessionsOf(access);
		expect(
			sessions.map((s) => [s.session_id, s.usage === null]).sort(),
		).toEqual([
			["d1", false],
			["s1", true],
			["s2", true],
		]);
	});

	it("needs a machine token", async () => {
		const access = await signup("browser@example.com");
		const response = await exports.default.fetch(
			`${BASE}/machine/session-usage`,
			{ method: "DELETE", headers: { Authorization: `Bearer ${access}` } },
		);
		expect(response.status).toBe(401);
	});
});

describe("GET /api/spend", () => {
	it("refuses a period it doesn't offer", async () => {
		const access = await signup("period@example.com");
		for (const days of ["", "14", "abc", "365"]) {
			const response = await get(
				access,
				`/api/spend?days=${days}&tz=${encodeURIComponent(TZ)}`,
			);
			expect(response.status).toBe(400);
		}
	});

	it("refuses a missing or unknown time zone", async () => {
		const access = await signup("tz@example.com");
		for (const tz of ["", "Mars%2FOlympus"]) {
			const response = await get(access, `/api/spend?days=7&tz=${tz}`);
			expect(response.status).toBe(400);
		}
	});

	it("says nothing was spent, not $0 of something, with no usage", async () => {
		const access = await signup("empty@example.com");
		const machine = await mint(access, "laptop");
		await post(machine.token, [summary()]);

		const body = await spend(access);
		expect(body.sessions_in_period).toBe(1);
		expect(body.sessions_with_usage).toBe(0);
		expect(body.by_repository).toEqual([]);
		expect(body.top_sessions).toEqual([]);
		expect(body.prices_as_of).toBe(PRICES_AS_OF);
	});

	it("totals priced usage and leaves an unpriced model out, counted", async () => {
		const access = await signup("totals@example.com");
		const machine = await mint(access, "laptop");
		await post(machine.token, [
			summary({
				usage: {
					"claude-opus-5-5": counts({ input: MILLION, output: MILLION }),
				},
			}),
			summary({
				session_id: "s2",
				usage: {
					"claude-haiku-4-5": counts({ output: MILLION }),
					"claude-mystery-1": counts({ output: 7 }),
				},
			}),
			summary({ session_id: "s3" }),
		]);

		const body = await spend(access);
		// $24 for s1, $5 for s2's Haiku 4.5; the mystery model adds nothing.
		expect(body.usd).toBeCloseTo(29, 10);
		expect(body.sessions_in_period).toBe(3);
		expect(body.sessions_with_usage).toBe(2);
		expect(body.sessions_with_unpriced).toBe(1);
		expect(body.unpriced_models).toEqual(["claude-mystery-1"]);
		// Tokens count everything on record, priced or not.
		expect(body.tokens.output).toBe(2 * MILLION + 7);
		const mystery = body.by_model.find(
			(m: { model: string }) => m.model === "claude-mystery-1",
		);
		expect(mystery).toEqual({
			model: "claude-mystery-1",
			tokens: 7,
			usd: null,
			unpriced_tokens: 7,
		});
	});

	it("splits a session across its repositories by event share", async () => {
		const access = await signup("split@example.com");
		const machine = await mint(access, "laptop");
		await post(machine.token, [
			summary({
				// 40 events: 20 in A, 10 in B, 10 attributable to none.
				counts_by_project: {
					[REMOTE_A]: { basis: "remote", event_count: 20 },
					[REMOTE_B]: { basis: "remote", event_count: 10 },
				},
				usage: { "claude-opus-5-5": counts({ output: MILLION }) },
			}),
		]);

		const body = await spend(access);
		const usd = Object.fromEntries(
			body.by_repository.map(
				(r: { project_key: string | null; usd: number }) => [
					r.project_key ?? "none",
					r.usd,
				],
			),
		);
		expect(usd[REMOTE_A]).toBeCloseTo(10, 10);
		expect(usd[REMOTE_B]).toBeCloseTo(5, 10);
		expect(usd.none).toBeCloseTo(5, 10);
		// The parts add up to the whole.
		const sum = body.by_repository.reduce(
			(total: number, r: { usd: number }) => total + r.usd,
			0,
		);
		expect(sum).toBeCloseTo(body.usd, 10);
	});

	it("counts the period in the reader's local days", async () => {
		const access = await signup("days@example.com");
		const machine = await mint(access, "laptop");
		const usage = { "claude-opus-5-5": counts({ output: MILLION }) };
		await post(machine.token, [
			// 2026-12-05 at 23:30 in New York: the first day of a 7-day period.
			summary({
				session_id: "first",
				started_at: "2026-12-06T04:30:00.000Z",
				usage,
			}),
			// 2026-12-04 at 23:30 in New York: the day before it.
			summary({
				session_id: "before",
				started_at: "2026-12-05T04:30:00.000Z",
				usage,
			}),
		]);

		const body = await spend(access, "days=7");
		expect(body.from).toBe("2026-12-05");
		expect(body.to).toBe("2026-12-11");
		expect(body.by_day).toHaveLength(7);
		expect(body.sessions_with_usage).toBe(1);
		expect(body.by_day[0]).toEqual({
			date: "2026-12-05",
			usd: 20,
			sessions: 1,
		});
		expect(
			body.top_sessions.map((s: { session_id: string }) => s.session_id),
		).toEqual(["first"]);
	});

	it("narrows to one machine and one repository like the sessions list", async () => {
		const access = await signup("filters@example.com");
		const laptop = await mint(access, "laptop");
		const desktop = await mint(access, "desktop");
		const usage = { "claude-opus-5-5": counts({ output: MILLION }) };
		await post(laptop.token, [
			summary({
				counts_by_project: { [REMOTE_A]: { basis: "remote", event_count: 40 } },
				usage,
			}),
		]);
		await post(desktop.token, [summary({ session_id: "d1", usage })]);

		expect((await spend(access)).sessions_with_usage).toBe(2);
		expect(
			(await spend(access, `days=30&machine=${desktop.id}`))
				.sessions_with_usage,
		).toBe(1);
		const byRepo = await spend(access, `days=30&project=${REMOTE_A}`);
		expect(byRepo.sessions_with_usage).toBe(1);
		expect(byRepo.usd).toBeCloseTo(20, 10);
	});

	it("lists the costliest sessions first", async () => {
		const access = await signup("top@example.com");
		const machine = await mint(access, "laptop");
		await post(
			machine.token,
			Array.from({ length: 7 }, (_, i) =>
				summary({
					session_id: `s${i}`,
					title: `Session ${i}`,
					usage: { "claude-opus-5-5": counts({ output: (i + 1) * 1000 }) },
				}),
			),
		);

		const body = await spend(access);
		expect(body.top_sessions.map((s: { title: string }) => s.title)).toEqual([
			"Session 6",
			"Session 5",
			"Session 4",
			"Session 3",
			"Session 2",
		]);
	});
});

describe("GET /api/spend with overhead (ONL-376)", () => {
	/** One overhead row's counts: calls, then tokens. */
	function call(partial: Record<string, number> = {}) {
		return {
			ok: 1,
			failed: 0,
			timed_out: 0,
			skipped: 0,
			unmeasured: 0,
			...counts(),
			...partial,
		};
	}

	it("answers an empty overhead for an account with none", async () => {
		const access = await signup("o-empty@example.com");
		const body = await spend(access);
		expect(body.overhead).toEqual({
			sessions_with_overhead: 0,
			usd: 0,
			tokens: counts(),
			calls: { ok: 0, failed: 0, timed_out: 0, skipped: 0, unmeasured: 0 },
			paired: { sessions: 0, session_usd: 0, overhead_usd: 0 },
			by_plugin: [],
			by_purpose: [],
			unpriced_models: [],
		});
	});

	it("prices overhead apart, and never adds it to the session estimate", async () => {
		const access = await signup("o-apart@example.com");
		const machine = await mint(access, "laptop");
		await post(machine.token, [
			// $20 of the session's own, and $5 of compass.
			summary({
				usage: { "claude-opus-5-5": counts({ output: MILLION }) },
				overhead: {
					compass: {
						intent_eval: {
							"claude-haiku-4-5-20251001": call({ ok: 5, output: MILLION }),
						},
					},
				},
			}),
			// $25 of tribunal, on a session with no usage on record.
			summary({
				session_id: "s2",
				overhead: {
					tribunal: {
						stop_judge: { "claude-opus-4-7": call({ output: MILLION }) },
					},
				},
			}),
			summary({
				session_id: "s3",
				usage: { "claude-opus-5-5": counts({ output: MILLION }) },
			}),
		]);

		const body = await spend(access);
		// The session estimate is exactly what it was without overhead.
		expect(body.usd).toBeCloseTo(40, 10);
		expect(body.tokens.output).toBe(2 * MILLION);
		expect(body.top_sessions.map((s: { usd: number }) => s.usd)).toEqual([
			20, 20,
		]);

		expect(body.overhead.sessions_with_overhead).toBe(2);
		expect(body.overhead.usd).toBeCloseTo(30, 10);
		expect(body.overhead.calls.ok).toBe(6);
		// The share is over s1 alone: s2 has no usage and s3 no overhead.
		expect(body.overhead.paired.sessions).toBe(1);
		expect(body.overhead.paired.session_usd).toBeCloseTo(20, 10);
		expect(body.overhead.paired.overhead_usd).toBeCloseTo(5, 10);
		expect(
			body.overhead.by_plugin.map((p: { plugin: string }) => p.plugin),
		).toEqual(["tribunal", "compass"]);
		expect(body.overhead.by_purpose[1]).toMatchObject({
			plugin: "compass",
			purpose: "intent_eval",
			calls: 5,
			tokens: MILLION,
			unpriced_tokens: 0,
		});
		expect(body.overhead.by_purpose[1].usd).toBeCloseTo(5, 10);
	});

	it("counts failures, unmeasured calls and unpriced models, pricing none of them", async () => {
		const access = await signup("o-unpriced@example.com");
		const machine = await mint(access, "laptop");
		await post(machine.token, [
			summary({
				overhead: {
					librarian: {
						lesson_judge: {
							mixed: call({ ok: 0, failed: 2, output: 7 }),
							"claude-haiku-4-5": call({
								ok: 1,
								timed_out: 3,
								unmeasured: 3,
								output: MILLION,
							}),
						},
					},
				},
			}),
		]);

		const { overhead } = await spend(access);
		expect(overhead.calls).toEqual({
			ok: 1,
			failed: 2,
			timed_out: 3,
			skipped: 0,
			unmeasured: 3,
		});
		expect(overhead.usd).toBeCloseTo(5, 10);
		expect(overhead.unpriced_models).toEqual(["mixed"]);
		expect(overhead.by_plugin[0]).toMatchObject({
			plugin: "librarian",
			calls: 6,
			tokens: MILLION + 7,
			unpriced_tokens: 7,
		});
	});

	it("narrows to one machine like the rest of the page", async () => {
		const access = await signup("o-filter@example.com");
		const laptop = await mint(access, "laptop");
		const desktop = await mint(access, "desktop");
		const overhead = {
			compass: { intent_eval: { "claude-haiku-4-5": call({ output: 10 }) } },
		};
		await post(laptop.token, [summary({ overhead })]);
		await post(desktop.token, [summary({ session_id: "d1", overhead })]);

		expect((await spend(access)).overhead.sessions_with_overhead).toBe(2);
		const narrowed = await spend(access, `days=30&machine=${desktop.id}`);
		expect(narrowed.overhead.sessions_with_overhead).toBe(1);
	});
});

describe("GET /api/spend efficiency (ONL-377)", () => {
	/** A session's git, in repository `project`, which it must have counted. */
	function git(project: string, commits_during: number | null) {
		return {
			project,
			branch: "main",
			commits_during,
			ahead_of_default: 0,
			head: "0123456789ab",
		};
	}
	const on = (key: string) => ({
		[key]: { basis: "remote", event_count: 40 },
	});
	// $20.
	const usage = { "claude-opus-5-5": counts({ output: MILLION }) };

	it("sums the sessions with both sides, and names the rest", async () => {
		const access = await signup("eff@example.com");
		const machine = await mint(access, "laptop");
		await post(machine.token, [
			summary({
				counts_by_project: on(REMOTE_A),
				usage,
				prompts: 4,
				git: git(REMOTE_A, 2),
			}),
			summary({
				session_id: "s2",
				counts_by_project: on(REMOTE_B),
				usage,
				prompts: 1,
				git: git(REMOTE_B, null),
			}),
			summary({ session_id: "s3", prompts: 2 }),
		]);

		const { efficiency } = await spend(access);
		expect(efficiency.per_commit).toMatchObject({
			sessions: 1,
			count: 2,
			left_out: { no_usage: 1, commits_unknown: 1 },
		});
		expect(efficiency.per_commit.usd).toBeCloseTo(20, 10);
		expect(efficiency.per_prompt).toMatchObject({
			sessions: 2,
			count: 5,
			left_out: { no_usage: 1 },
		});
		expect(efficiency.per_prompt.usd).toBeCloseTo(40, 10);
	});

	it("under a project filter, leaves out commits in another repository", async () => {
		const access = await signup("eff-project@example.com");
		const machine = await mint(access, "laptop");
		await post(machine.token, [
			summary({
				counts_by_project: {
					...on(REMOTE_A),
					[REMOTE_B]: { basis: "remote", event_count: 1 },
				},
				usage,
				git: git(REMOTE_B, 3),
			}),
		]);
		const { efficiency } = await spend(access, `days=30&project=${REMOTE_A}`);
		expect(efficiency.per_commit.sessions).toBe(0);
		expect(efficiency.per_commit.left_out.other_repository).toBe(1);
	});

	it("says what the cache saved and what writing to it cost", async () => {
		const access = await signup("eff-cache@example.com");
		const machine = await mint(access, "laptop");
		await post(machine.token, [
			summary({
				usage: {
					"claude-opus-5-5": counts({
						cache_read: MILLION,
						cache_write_5m: MILLION,
					}),
				},
			}),
		]);
		const { efficiency } = await spend(access);
		expect(efficiency.cache.saved_usd).toBeCloseTo(3.8, 10);
		expect(efficiency.cache.premium_usd).toBeCloseTo(1, 10);
	});
});

describe("GET /api/projects with usage", () => {
	it("adds each project's share of cost, and null for none", async () => {
		const access = await signup("projects@example.com");
		const machine = await mint(access, "laptop");
		await post(machine.token, [
			summary({
				counts_by_project: {
					[REMOTE_A]: { basis: "remote", event_count: 30 },
					[REMOTE_B]: { basis: "remote", event_count: 10 },
				},
				usage: { "claude-opus-5-5": counts({ output: MILLION }) },
			}),
			summary({
				session_id: "s2",
				counts_by_project: { [REMOTE_B]: { basis: "remote", event_count: 40 } },
			}),
		]);

		const response = await get(access, "/api/projects");
		// biome-ignore lint/suspicious/noExplicitAny: a response body under test
		const { projects } = (await response.json()) as any;
		const a = projects.find(
			(p: { project_key: string }) => p.project_key === REMOTE_A,
		);
		const b = projects.find(
			(p: { project_key: string }) => p.project_key === REMOTE_B,
		);
		expect(a.cost).toBeCloseTo(15, 10);
		expect(a.sessions_with_usage).toBe(1);
		// B has two sessions; only one carries usage, and B's share of it is a quarter.
		expect(b.cost).toBeCloseTo(5, 10);
		expect(b.sessions).toBe(2);
		expect(b.sessions_with_usage).toBe(1);
	});
});

describe("migration 0027", () => {
	const statements =
		env.TEST_MIGRATIONS.find((m) => m.name.startsWith("0027_"))?.queries ?? [];

	it("is the session_usage table and its index", () => {
		expect(statements.join("\n")).toContain("CREATE TABLE `session_usage`");
		expect(statements.join("\n")).toContain("session_usage_session_idx");
	});

	// The shipped statements, run on a database whose sessions already exist,
	// as production's do.
	it("leaves existing sessions readable, with no usage, and ready for some", async () => {
		const access = await signup("before@example.com");
		const machine = await mint(access, "laptop");
		await post(machine.token, [summary()]);

		await db().prepare("DROP TABLE session_usage").run();
		for (const statement of statements) await db().prepare(statement).run();

		const [before] = await sessionsOf(access);
		expect(before.session_id).toBe("s1");
		expect(before.usage).toBeNull();
		expect(before.cost).toBeNull();

		await post(machine.token, [
			summary({ usage: { "claude-opus-5-5": counts({ output: 1 }) } }),
		]);
		expect((await sessionsOf(access))[0].usage).not.toBeNull();
	});
});
