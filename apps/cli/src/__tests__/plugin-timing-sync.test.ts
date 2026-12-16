import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { pluginTiming } from "../commands/plugin-timing";
import { sync } from "../commands/sync";
import { readConfig, writeConfig } from "../config";
import * as timing from "../plugin-timing";

/**
 * Plugin timing through `sync` (ONL-368): off reads no run event's payload
 * and sends nothing, on sends counts and only counts, off clears, and no
 * duration reaches the output.
 */

vi.mock("../plugin-timing", async (importOriginal) => {
	const real = await importOriginal<typeof import("../plugin-timing")>();
	return { ...real, runOf: vi.fn(real.runOf) };
});

afterEach(() => {
	vi.mocked(timing.runOf).mockClear();
	vi.restoreAllMocks();
});

/** A duration no other number in a sync's output would be. */
const TELLTALE = 48_213;
/** Payload text that must never leave the machine. */
const PRIVATE_PATH = "/Users/ada/clients/acme/plan.md";

const iso = (offset: number) =>
	new Date(Date.now() - 3_600_000 + offset * 1000).toISOString();

/** An event log with one session of 25 or more events: runs, a skip, filler. */
function setUp(env: NodeJS.ProcessEnv, sessionRuns = true): void {
	const envelope = (type: string, at: number, payload?: object) => ({
		event_type: type,
		session_id: "s1",
		timestamp: iso(at),
		plugin: type.split(".")[0],
		...(payload && { payload }),
	});
	const lines = [
		envelope("session.start", 0, { working_directory: PRIVATE_PATH }),
		...(sessionRuns
			? [
					envelope("historian.retrieval.started", 1, { prompt_chars: 900 }),
					envelope("historian.retrieval.complete", 2, {
						duration_ms: TELLTALE,
						outcome: "surfaced",
						top_similarity: 0.82,
					}),
					envelope("historian.retrieval.complete", 3, {
						duration_ms: 186,
						outcome: "skipped",
						skip_reason: "short_prompt",
					}),
					envelope("inspector.run.completed", 4, {
						duration_ms: 160,
						file_path: PRIVATE_PATH,
						checks_failed: 0,
					}),
					// A start whose run never completed: no duration to give.
					envelope("librarian.scan.started", 5, { trigger: "stop" }),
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
	const env = { ONLOOKER_DIR: mkdtempSync(join(tmpdir(), "onlooker-pt-")) };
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
		if (path.endsWith("/machine/session-timing")) {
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

describe("sync with plugin timing", () => {
	it("reads no run event's payload and sends no timing until turned on", async () => {
		const env = linked();
		setUp(env);
		const fetchImpl = api();

		await sync({ env, fetchImpl });

		expect(timing.runOf).not.toHaveBeenCalled();
		const sent = sentSessions(fetchImpl);
		expect(sent).toHaveLength(1);
		expect("timing" in sent[0]).toBe(false);
		expect(sessionBodies(fetchImpl).join("")).not.toContain(String(TELLTALE));
	});

	it("reads nothing when turned off, the same as never turned on", async () => {
		const env = linked({ pluginTiming: false });
		setUp(env);

		await sync({ env, fetchImpl: api() });

		expect(timing.runOf).not.toHaveBeenCalled();
	});

	it("sends counts per run kind once on, and only the allowed fields", async () => {
		const env = linked({ pluginTiming: true });
		setUp(env);
		const fetchImpl = api();

		await sync({ env, fetchImpl });

		const [session] = sentSessions(fetchImpl);
		const sent = session.timing as Record<string, Record<string, unknown>>;
		expect(Object.keys(sent).sort()).toEqual([
			"historian.retrieval.complete",
			"inspector.run.completed",
		]);
		const historian = sent["historian.retrieval.complete"];
		expect(Object.keys(historian).sort()).toEqual(["ok", "skipped"]);
		expect(historian.skipped).toBe(1);
		expect(Object.keys(historian.ok as object).sort()).toEqual([
			"buckets",
			"max_ms",
			"min_ms",
			"runs",
			"sum_ms",
		]);
		expect(historian.ok).toMatchObject({ runs: 1, min_ms: TELLTALE });

		// Nothing from a payload but the number: no path, outcome or command.
		const body = sessionBodies(fetchImpl).join("");
		expect(body).not.toContain(PRIVATE_PATH);
		expect(body).not.toContain("surfaced");
		expect(body).not.toContain("short_prompt");
		expect(body).not.toContain("top_similarity");
	});

	it("sends null for a session with no timed run, so none never reads as zero", async () => {
		const env = linked({ pluginTiming: true });
		setUp(env, false);
		const fetchImpl = api();

		await sync({ env, fetchImpl });

		const [session] = sentSessions(fetchImpl);
		expect(session.timing).toBeNull();
	});

	it("clears through the API when turned off, then sends nothing", async () => {
		const env = linked({ pluginTiming: true });
		setUp(env);
		const off = api();

		await pluginTiming("off", { env, fetchImpl: off as typeof fetch });
		expect(calls(off, "/machine/session-timing")[0]?.[1].method).toBe("DELETE");

		const fetchImpl = api();
		await sync({ env, fetchImpl });
		expect("timing" in (sentSessions(fetchImpl)[0] ?? {})).toBe(false);
		expect(timing.runOf).not.toHaveBeenCalled();
	});

	it("retries a pending clear first, and sends no timing while it fails", async () => {
		const env = linked({ pluginTiming: true, pluginTimingPending: "clear" });
		setUp(env);
		const fetchImpl = api({ clear: 503 });

		const message = await sync({ env, fetchImpl });

		expect(calls(fetchImpl, "/machine/session-timing")).toHaveLength(1);
		expect("timing" in sentSessions(fetchImpl)[0]).toBe(false);
		expect(message).toMatch(/Could not clear the plugin run times/);
		expect(readConfig(env).pluginTimingPending).toBe("clear");
	});

	it("never puts a duration in its output or on the console", async () => {
		const env = linked({ pluginTiming: true });
		setUp(env);
		const printed: string[] = [];
		for (const method of ["log", "info", "warn", "error", "debug"] as const) {
			vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
				printed.push(args.map(String).join(" "));
			});
		}

		const message = await sync({ env, fetchImpl: api() });

		expect(message).not.toContain(String(TELLTALE));
		expect(printed.join("\n")).not.toContain(String(TELLTALE));
	});
});
