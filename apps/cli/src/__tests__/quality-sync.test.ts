import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { quality } from "../commands/quality";
import { sync } from "../commands/sync";
import { readConfig, writeConfig } from "../config";
import * as judged from "../quality";

/**
 * Quality through `sync` (ONL-374): off reads no tribunal or assayer payload
 * and sends nothing, on sends fixed names and counts only, off clears, and a
 * pending clear holds the data back until it succeeds.
 */

vi.mock("../quality", async (importOriginal) => {
	const real = await importOriginal<typeof import("../quality")>();
	return { ...real, qualityOf: vi.fn(real.qualityOf) };
});

afterEach(() => {
	vi.mocked(judged.qualityOf).mockClear();
	vi.restoreAllMocks();
});

/** A task id that must never leave the machine. */
const TASK = "01JF3K9QZ8M2X7V4R6T1N5B0CD";
/** A failed criterion's text, never read. */
const CRITERION = "Refuses to ship without a migration test";
/** Payload text that must never leave the machine. */
const PRIVATE_PATH = "/Users/ada/clients/acme/plan.md";

const iso = (offset: number) =>
	new Date(Date.now() - 3_600_000 + offset * 1000).toISOString();

/** An event log with one session of 25 or more events: judged work, filler. */
function setUp(env: NodeJS.ProcessEnv, judgedWork = true): void {
	const envelope = (type: string, at: number, payload?: object) => ({
		event_type: type,
		session_id: "s1",
		timestamp: iso(at),
		plugin: type.split(".")[0],
		...(payload && { payload }),
	});
	const lines = [
		envelope("session.start", 0, { working_directory: PRIVATE_PATH }),
		...(judgedWork
			? [
					envelope("tribunal.session.start", 1, {
						task_id: TASK,
						score_threshold: 0.75,
						gate_policy: "strict",
					}),
					envelope("tribunal.gate.blocked", 2, {
						task_id: TASK,
						iteration_id: "01JF3KA0000000000000000000",
						reason: "criterion_floor",
						failed_criterion: CRITERION,
					}),
					envelope("tribunal.session.complete", 3, {
						task_id: TASK,
						outcome: "accepted",
						final_score: 0.82,
						iterations_used: 2,
						total_cost_usd: 0.4321,
					}),
					envelope("assayer.audit.complete", 4, {
						audit_id: "aud-7f3e",
						claim_count: 5,
						corroborated: 3,
						contradicted: 1,
						unverified: 1,
						verdict: "contradictions_found",
						duration_ms: 812,
					}),
				]
			: []),
		...Array.from({ length: 20 }, (_, i) =>
			envelope("tool.shell.exec", 10 + i, { command: `cat ${PRIVATE_PATH}` }),
		),
		envelope("session.end", 60),
	];
	const logs = join(env.ONLOOKER_DIR as string, "logs");
	mkdirSync(logs, { recursive: true });
	writeFileSync(
		join(logs, "onlooker-events.jsonl"),
		`${lines.map((l) => JSON.stringify(l)).join("\n")}\n`,
	);
}

function linked(extra: Record<string, unknown> = {}): NodeJS.ProcessEnv {
	const env = { ONLOOKER_DIR: mkdtempSync(join(tmpdir(), "onlooker-q-")) };
	writeConfig(
		{ apiBaseUrl: "https://api.onlooker.dev", machineToken: "tok", ...extra },
		env,
	);
	return env;
}

type Call = [url: unknown, init: { body?: string; method?: string }];

function api(over: { clear?: number } = {}) {
	return vi.fn().mockImplementation(async (url: unknown, init: Call[1]) => {
		const path = String(url);
		const answer = (status: number, body: unknown) => ({
			ok: status < 400,
			status,
			json: async () => body,
		});
		if (path.endsWith("/machine/session-quality")) {
			return answer(over.clear ?? 200, { cleared: 2 });
		}
		if (path.endsWith("/machine/lesson-triggers")) {
			return answer(200, { triggers: [] });
		}
		if (path.includes("since=")) {
			return answer(200, { lessons: [], cursor: 0, has_more: false });
		}
		if (path.endsWith("/lessons") && init.method === "POST") {
			return answer(200, { results: [] });
		}
		return answer(200, { ok: true });
	});
}

const calls = (fetchImpl: ReturnType<typeof api>, suffix: string) =>
	(fetchImpl.mock.calls as Call[]).filter(([url]) =>
		String(url).endsWith(suffix),
	);

const sessionBodies = (fetchImpl: ReturnType<typeof api>) =>
	calls(fetchImpl, "/machine/sessions").map(([, init]) => init.body ?? "");

const sentSessions = (fetchImpl: ReturnType<typeof api>) =>
	sessionBodies(fetchImpl).flatMap(
		(body) => JSON.parse(body).sessions,
	) as Array<Record<string, unknown>>;

describe("sync with quality", () => {
	it("reads no quality payload and sends nothing until turned on", async () => {
		const env = linked();
		setUp(env);
		const fetchImpl = api();

		await sync({ env, fetchImpl });

		expect(judged.qualityOf).not.toHaveBeenCalled();
		const sent = sentSessions(fetchImpl);
		expect(sent).toHaveLength(1);
		expect("quality" in sent[0]).toBe(false);
		expect(calls(fetchImpl, "/machine/session-quality")).toHaveLength(0);
		// Event types travel in counts_by_type already; the metric names don't.
		const body = sessionBodies(fetchImpl).join("");
		expect(body).not.toContain('"quality"');
		expect(body).not.toContain("tribunal.run.");
		expect(body).not.toContain("assayer.claims.");
	});

	it("reads nothing when turned off, the same as never turned on", async () => {
		const env = linked({ quality: false });
		setUp(env);

		await sync({ env, fetchImpl: api() });

		expect(judged.qualityOf).not.toHaveBeenCalled();
	});

	it("sends fixed names and counts once on, and joins the threshold", async () => {
		const env = linked({ quality: true });
		setUp(env);
		const fetchImpl = api();

		await sync({ env, fetchImpl });

		const [session] = sentSessions(fetchImpl);
		expect(session.quality).toEqual({
			"tribunal.run.accepted": 1,
			"tribunal.score.b8": 1,
			"tribunal.iterations.sum": 2,
			"tribunal.iterations.max": 2,
			"tribunal.threshold.min": 750,
			"tribunal.threshold.max": 750,
			"tribunal.blocked.criterion_floor": 1,
			"assayer.audit.contradictions_found": 1,
			"assayer.claims.total": 5,
			"assayer.claims.corroborated": 3,
			"assayer.claims.contradicted": 1,
			"assayer.claims.unverified": 1,
		});

		// No id, criterion, cost, duration or path from any payload.
		const body = sessionBodies(fetchImpl).join("");
		expect(body).not.toContain(TASK);
		expect(body).not.toContain(CRITERION);
		expect(body).not.toContain("aud-7f3e");
		expect(body).not.toContain("0.4321");
		expect(body).not.toContain(PRIVATE_PATH);
	});

	it("sends null for a session with no quality event, so none never reads as zero", async () => {
		const env = linked({ quality: true });
		setUp(env, false);
		const fetchImpl = api();

		await sync({ env, fetchImpl });

		const [session] = sentSessions(fetchImpl);
		expect(session.quality).toBeNull();
	});

	it("clears through the API when turned off, then sends nothing", async () => {
		const env = linked({ quality: true });
		setUp(env);
		const off = api();

		await quality("off", { env, fetchImpl: off as typeof fetch });
		expect(calls(off, "/machine/session-quality")[0]?.[1].method).toBe(
			"DELETE",
		);

		const fetchImpl = api();
		await sync({ env, fetchImpl });
		expect("quality" in (sentSessions(fetchImpl)[0] ?? {})).toBe(false);
		expect(judged.qualityOf).not.toHaveBeenCalled();
	});

	it("retries a pending clear first, and sends no quality while it fails", async () => {
		const env = linked({ quality: true, qualityPending: "clear" });
		setUp(env);
		const fetchImpl = api({ clear: 503 });

		const message = await sync({ env, fetchImpl });

		expect(calls(fetchImpl, "/machine/session-quality")).toHaveLength(1);
		expect("quality" in sentSessions(fetchImpl)[0]).toBe(false);
		expect(judged.qualityOf).not.toHaveBeenCalled();
		expect(message).toMatch(/Could not clear the quality counts/);
		expect(readConfig(env).qualityPending).toBe("clear");
	});

	it("sends again once a pending clear succeeds", async () => {
		const env = linked({ quality: true, qualityPending: "clear" });
		setUp(env);
		const fetchImpl = api();

		await sync({ env, fetchImpl });

		expect(calls(fetchImpl, "/machine/session-quality")).toHaveLength(1);
		expect(readConfig(env).qualityPending).toBeUndefined();
		const [session] = sentSessions(fetchImpl);
		expect(session.quality).toMatchObject({ "tribunal.run.accepted": 1 });
	});

	it("never puts a task id or criterion in its output or on the console", async () => {
		const env = linked({ quality: true });
		setUp(env);
		const printed: string[] = [];
		for (const method of ["log", "info", "warn", "error", "debug"] as const) {
			vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
				printed.push(args.map(String).join(" "));
			});
		}

		const message = await sync({ env, fetchImpl: api() });

		for (const text of [message, printed.join("\n")]) {
			expect(text).not.toContain(TASK);
			expect(text).not.toContain(CRITERION);
		}
	});
});
