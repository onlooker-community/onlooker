import { execFileSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gitContext } from "../commands/git-context";
import { sync } from "../commands/sync";
import { readConfig, readStoredConfig, writeConfig } from "../config";

/**
 * Git context through `sync` (ONL-360): off runs no git at all, on sends only
 * the allowed fields, off clears, and nothing git said reaches the output.
 */

beforeEach(() => {
	vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
	vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
});
afterEach(() => {
	vi.unstubAllEnvs();
});

const BRANCH = "feat/ACME-1234-client-name";
const PROJECT = "bbbbbbbbbbbb";

const isolated = {
	...process.env,
	GIT_CONFIG_GLOBAL: "/dev/null",
	GIT_CONFIG_NOSYSTEM: "1",
};
const IDENTITY = [
	"-c",
	"user.email=t@t",
	"-c",
	"user.name=t",
	"-c",
	"commit.gpgsign=false",
	"-c",
	"maintenance.auto=false",
];

function run(dir: string, at: number, ...args: string[]): string {
	return execFileSync("git", [...IDENTITY, ...args], {
		cwd: dir,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "ignore"],
		env: {
			...isolated,
			GIT_COMMITTER_DATE: `@${at} +0000`,
			GIT_AUTHOR_DATE: `@${at} +0000`,
		},
	}).trim();
}

function commit(dir: string, at: number, name: string): string {
	writeFileSync(join(dir, name), `${name}\n`);
	run(dir, at, "add", name);
	run(dir, at, "commit", "-q", "-m", `SECRET-MESSAGE ${name}`);
	return run(dir, at, "rev-parse", "HEAD");
}

/** Now, in whole seconds, an hour back: inside sync's seven-day window. */
const base = () => Math.floor(Date.now() / 1000) - 3600;
const iso = (at: number) => new Date(at * 1000).toISOString();

/** A repository on BRANCH, and an event log with one ended session in it. */
function setUp(env: NodeJS.ProcessEnv): string {
	const t = base();
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "onlooker-gitsync-")));
	run(dir, t, "init", "-q", "-b", "main");
	commit(dir, t, "init");
	run(dir, t + 10, "checkout", "-q", "-b", BRANCH);
	const start = commit(dir, t + 20, "a");
	commit(dir, t + 200, "b");

	const envelope = (type: string, at: number) => ({
		event_type: type,
		session_id: "s1",
		timestamp: iso(at),
		project: PROJECT,
		project_basis: "remote",
	});
	const lines = [
		{
			...envelope("session.start", t + 100),
			payload: {
				working_directory: dir,
				git_branch: BRANCH,
				git_commit: start.slice(0, 7),
			},
		},
		...Array.from({ length: 25 }, (_, i) =>
			envelope("tool.shell.exec", t + 101 + i),
		),
		envelope("session.end", t + 300),
	];
	const logs = join(env.ONLOOKER_DIR as string, "logs");
	mkdirSync(logs, { recursive: true });
	writeFileSync(
		join(logs, "onlooker-events.jsonl"),
		`${lines.map((l) => JSON.stringify(l)).join("\n")}\n`,
	);
	return dir;
}

function linked(extra: Record<string, unknown> = {}): NodeJS.ProcessEnv {
	const env = { ONLOOKER_DIR: mkdtempSync(join(tmpdir(), "onlooker-gs-")) };
	writeConfig(
		{ apiBaseUrl: "https://api.onlooker.dev", machineToken: "tok", ...extra },
		env,
	);
	return env;
}

/**
 * A `git` first on PATH that leaves a marker, then runs the real one. With
 * git context off the marker must never appear: no git ran for this.
 */
function shimGit(): string {
	const real = (process.env.PATH ?? "")
		.split(":")
		.map((dir) => join(dir, "git"))
		.find((path) => existsSync(path));
	if (!real) throw new Error("no git on PATH for the test");
	const bin = mkdtempSync(join(tmpdir(), "onlooker-shim-"));
	const marker = join(bin, "ran");
	writeFileSync(
		join(bin, "git"),
		`#!/bin/sh\ntouch '${marker}'\nexec '${real}' "$@"\n`,
	);
	chmodSync(join(bin, "git"), 0o755);
	vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
	return marker;
}

type Call = [url: unknown, init: { body?: string; method?: string }];

function api(over: { status?: number; clear?: number } = {}) {
	return vi.fn().mockImplementation(async (url: unknown, init: Call[1]) => {
		const path = String(url);
		const answer = (status: number, body: unknown) => ({
			ok: status < 400,
			status,
			json: async () => body,
		});
		if (path.endsWith("/machine/git-context")) {
			return answer(over.clear ?? 200, { cleared: 4 });
		}
		if (path.endsWith("/machine/branch-status")) {
			return answer(over.status ?? 200, { stored: 1 });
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

const sentSessions = (fetchImpl: ReturnType<typeof api>) =>
	calls(fetchImpl, "/machine/sessions").flatMap(
		([, init]) => JSON.parse(init.body ?? "{}").sessions,
	) as Array<Record<string, unknown>>;

describe("sync with git context", () => {
	it("runs no git and sends no git field until turned on", async () => {
		const env = linked();
		setUp(env);
		const marker = shimGit();
		const fetchImpl = api();

		await sync({ env, fetchImpl });

		expect(existsSync(marker)).toBe(false);
		const sent = sentSessions(fetchImpl);
		expect(sent).toHaveLength(1);
		expect("git" in sent[0]).toBe(false);
		expect(calls(fetchImpl, "/machine/branch-status")).toHaveLength(0);
	});

	it("runs no git when turned off, the same as never turned on", async () => {
		const env = linked({ gitContext: false });
		setUp(env);
		const marker = shimGit();

		await sync({ env, fetchImpl: api() });

		expect(existsSync(marker)).toBe(false);
	});

	it("sends the branch and counts once on, and only the allowed fields", async () => {
		const env = linked({ gitContext: true });
		setUp(env);
		const fetchImpl = api();

		const message = await sync({ env, fetchImpl });

		const [session] = sentSessions(fetchImpl);
		const git = session.git as Record<string, unknown>;
		expect(Object.keys(git).sort()).toEqual([
			"ahead_of_default",
			"branch",
			"commits_during",
			"head",
			"project",
		]);
		expect(git).toMatchObject({
			project: PROJECT,
			branch: BRANCH,
			commits_during: 1,
			ahead_of_default: 2,
		});
		expect(git.head).toMatch(/^[0-9a-f]{12}$/);

		const [status] = calls(fetchImpl, "/machine/branch-status");
		const body = JSON.parse(status[1].body ?? "{}");
		expect(Object.keys(body)).toEqual(["statuses"]);
		expect(body.statuses).toHaveLength(1);
		expect(Object.keys(body.statuses[0]).sort()).toEqual([
			"basis",
			"branch",
			"checked_at",
			"merged_at",
			"project",
			"state",
		]);
		expect(body.statuses[0]).toMatchObject({ branch: BRANCH, state: "open" });

		// Nothing from the repository rides along anywhere in the requests.
		const everything = JSON.stringify(fetchImpl.mock.calls);
		expect(everything).not.toContain("SECRET-MESSAGE");
		expect(everything).not.toContain("onlooker-gitsync-");
		expect(message).not.toContain(BRANCH);
	});

	it("never prints a branch name, even when its status is refused", async () => {
		const env = linked({ gitContext: true });
		setUp(env);
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		const error = vi.spyOn(console, "error").mockImplementation(() => {});

		const message = await sync({ env, fetchImpl: api({ status: 500 }) });

		expect(message).toMatch(/Branch status not reported/);
		expect(message).not.toContain(BRANCH);
		for (const spy of [log, error]) {
			expect(JSON.stringify(spy.mock.calls)).not.toContain(BRANCH);
		}
		log.mockRestore();
		error.mockRestore();
	});

	it("still reports the sessions, and says why, when git isn't on PATH", async () => {
		const env = linked({ gitContext: true });
		setUp(env);
		vi.stubEnv("PATH", "/nonexistent");
		const fetchImpl = api();

		const message = await sync({ env, fetchImpl });

		expect(message).toContain("Git context not read: git is not on PATH.");
		const sent = sentSessions(fetchImpl);
		expect(sent).toHaveLength(1);
		expect("git" in sent[0]).toBe(false);
	});

	it("on then off clears what this machine sent, and the next sync runs no git", async () => {
		const env = linked();
		setUp(env);
		const on = await gitContext("on", { env });
		expect(on).toContain("Branch names are sent as they are");
		expect(on).toContain("ticket numbers or client names");
		await sync({ env, fetchImpl: api() });

		const fetchImpl = api();
		const off = await gitContext("off", { env, fetchImpl });
		expect(off).toContain("Cleared the git context of 4 sessions");
		expect(calls(fetchImpl, "/machine/git-context")[0][1].method).toBe(
			"DELETE",
		);
		expect(readConfig(env).gitContext).toBe(false);

		const marker = shimGit();
		await sync({ env, fetchImpl: api() });
		expect(existsSync(marker)).toBe(false);
	});

	it("keeps a refused clear pending, sends no git meanwhile, and retries it", async () => {
		const env = linked({ gitContext: true });
		setUp(env);
		await gitContext("off", { env, fetchImpl: api({ clear: 503 }) });
		expect(readStoredConfig(env).gitContextPending).toBe("clear");
		// Turned back on while the clear is still owed.
		writeConfig({ ...readStoredConfig(env), gitContext: true }, env);

		const refused = api({ clear: 503 });
		await sync({ env, fetchImpl: refused });
		expect(sentSessions(refused).some((s) => "git" in s)).toBe(false);

		const fetchImpl = api();
		await sync({ env, fetchImpl });
		expect(readStoredConfig(env).gitContextPending).toBeUndefined();
		expect(sentSessions(fetchImpl)[0].git).toMatchObject({ branch: BRANCH });
	});
});
