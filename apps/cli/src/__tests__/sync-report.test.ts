import { execFileSync } from "node:child_process";
import {
	cpSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiClient } from "../api";
import {
	REPORTED_BY,
	SESSION_FIELDS,
	type SessionField,
	type SyncPart,
	sessionsLine,
	sync,
} from "../commands/sync";
import { writeConfig } from "../config";
import type { SessionSummary } from "../sessions";
import { stripSgr } from "../ui";

/**
 * sync says what it synced (ONL-379): every client call it makes is answered
 * by a line of its report, success included.
 *
 * REPORTED_BY is typed over every ApiClient method, so a new method fails
 * typecheck until it is given a line. This file is the other half: it runs
 * sync with everything on and checks that each call it made has its line,
 * and that between the two runs every method with a line was called.
 */

/** Every ApiClient method sync called, in order. */
const called: Array<keyof ApiClient> = [];

vi.mock("../api", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../api")>();
	return {
		...actual,
		createClient: (...args: Parameters<typeof actual.createClient>) => {
			const client = actual.createClient(...args);
			return new Proxy(client, {
				get(target, name, receiver) {
					const value = Reflect.get(target, name, receiver);
					if (typeof value !== "function") return value;
					return (...rest: unknown[]) => {
						called.push(name as keyof ApiClient);
						return value.apply(target, rest);
					};
				},
			});
		},
	};
});

beforeEach(() => {
	vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
	vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
});
afterEach(() => {
	vi.unstubAllEnvs();
});

/**
 * What each line says, as sync prints it with plain styling. A Record over
 * SyncPart, so a new part fails typecheck here until its line is named.
 */
const SAYS: Record<SyncPart, RegExp> = {
	lessons: /^✓ Sent 1 lesson: /m,
	received: /^Received /m,
	inventory: /^Reported 1 installed plugin\.$/m,
	sessions: /^Reported 1 session/m,
	branches: /^Reported 1 branch status\.$/m,
	labels: /^(Sent 1 project name\.|Deleted 1 name this machine sent\.)$/m,
	clears: /^Cleared /m,
	triggers: /^No triggers to arm\.$/m,
};

const KEY = "6a7678979e31";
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

function git(dir: string, at: number, ...args: string[]): string {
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
	git(dir, at, "add", name);
	git(dir, at, "commit", "-q", "-m", name);
	return git(dir, at, "rev-parse", "HEAD");
}

/**
 * A linked machine with one of everything sync sends: an approved lesson, an
 * installed plugin, and a session on a branch of a repository whose origin is
 * onlooker's, so its project key can be named.
 */
function machine(config: Record<string, unknown>): NodeJS.ProcessEnv {
	const root = mkdtempSync(join(tmpdir(), "onlooker-report-"));
	const env: NodeJS.ProcessEnv = { ONLOOKER_DIR: join(root, "onlooker") };
	writeConfig(
		{ apiBaseUrl: "https://api.onlooker.dev", machineToken: "tok", ...config },
		env,
	);

	const approved = join(
		env.ONLOOKER_DIR as string,
		"librarian",
		"4c1de90ab372",
		"lessons",
		"approved",
	);
	mkdirSync(approved, { recursive: true });
	cpSync(
		join(__dirname, "fixtures", "lesson.json"),
		join(approved, "lesson.json"),
	);

	const claude = join(root, "claude");
	mkdirSync(join(claude, "plugins"), { recursive: true });
	writeFileSync(
		join(claude, "plugins", "installed_plugins.json"),
		JSON.stringify({
			version: 1,
			plugins: {
				"librarian@onlooker-community": [
					{ scope: "user", projectPath: null, version: "1.0.0" },
				],
			},
		}),
	);
	env.CLAUDE_CONFIG_DIR = claude;

	const t = Math.floor(Date.now() / 1000) - 3600;
	const repo = realpathSync(
		mkdtempSync(join(tmpdir(), "onlooker-report-git-")),
	);
	git(repo, t, "init", "-q", "-b", "main");
	git(
		repo,
		t,
		"remote",
		"add",
		"origin",
		"git@github.com:onlooker-community/onlooker.git",
	);
	commit(repo, t, "init");
	git(repo, t + 10, "checkout", "-q", "-b", "feat/report");
	const start = commit(repo, t + 20, "a");
	commit(repo, t + 200, "b");

	const iso = (at: number) => new Date(at * 1000).toISOString();
	const envelope = (type: string, at: number) => ({
		event_type: type,
		session_id: "s1",
		timestamp: iso(at),
		project: KEY,
		project_basis: "remote",
	});
	const lines = [
		{
			...envelope("session.start", t + 100),
			payload: {
				working_directory: repo,
				git_branch: "feat/report",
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
	return env;
}

/** An API that accepts everything and holds nothing for this machine. */
const api = () =>
	vi.fn().mockImplementation(async (url: unknown, init?: RequestInit) => {
		const path = String(url);
		const method = init?.method ?? "GET";
		const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
		const answer = (json: unknown) => ({
			ok: true,
			status: 200,
			json: async () => json,
		});
		if (method === "DELETE") return answer({ cleared: 1, deleted: 1 });
		if (path.endsWith("/machine/project-labels")) {
			return answer({ stored: body.labels.length, skipped: 0 });
		}
		if (path.endsWith("/machine/branch-status")) {
			return answer({ stored: body.statuses.length });
		}
		if (path.endsWith("/machine/lesson-triggers")) {
			return answer({ triggers: [] });
		}
		if (path.includes("since=")) {
			return answer({ lessons: [], cursor: 0, has_more: false });
		}
		if (path.endsWith("/lessons") && method === "POST") {
			return answer({
				results: (body.lessons as Array<{ id: string }>).map(({ id }) => ({
					id,
					outcome: "created",
				})),
			});
		}
		return answer({ ok: true });
	});

/** Every opt-in on, each with a clear still owed from an earlier `off`. */
const EVERYTHING = {
	sessionTitles: true,
	sessionTitlesPending: "clear",
	usage: true,
	usagePending: "clear",
	toolUsage: true,
	toolUsagePending: "clear",
	gitContext: true,
	gitContextPending: "clear",
	pluginTiming: true,
	pluginTimingPending: "clear",
	quality: true,
	qualityPending: "clear",
	overhead: true,
	overheadPending: "clear",
	context: true,
	contextPending: "clear",
	subagents: true,
	subagentsPending: "clear",
	projectLabels: true,
};

/** Runs sync and returns its plain report and the methods it called. */
async function run(config: Record<string, unknown>) {
	const env = machine(config);
	called.length = 0;
	const text = stripSgr(await sync({ env, fetchImpl: api() }));
	return { text, calls: [...called] };
}

describe("sync's report (ONL-379)", () => {
	it("has a line for every call it made, and calls every method that has one", async () => {
		// Two runs, because sending names and deleting them are exclusive.
		const runs = [
			await run(EVERYTHING),
			await run({ projectLabels: false, projectLabelsPending: "delete" }),
		];

		for (const { text, calls } of runs) {
			for (const method of new Set(calls)) {
				const part = REPORTED_BY[method];
				expect(part, `${method} is called by sync`).not.toBeNull();
				expect(text, `${method} is answered by its ${part} line`).toMatch(
					SAYS[part as SyncPart],
				);
			}
		}

		const reached = new Set(runs.flatMap(({ calls }) => calls));
		const answered = (
			Object.entries(REPORTED_BY) as Array<[keyof ApiClient, SyncPart | null]>
		)
			.filter(([, part]) => part !== null)
			.map(([method]) => method);
		expect(answered.filter((m) => !reached.has(m))).toEqual([]);
	});

	it("says what it synced, not only lessons, when there is no failure", async () => {
		const { text } = await run(EVERYTHING);
		expect(text).not.toMatch(/○/);
		for (const says of Object.values(SAYS)) expect(text).toMatch(says);
	});
});

describe("sessionsLine", () => {
	/**
	 * A summary carrying every opt-in field. Typed over SessionField, so a new
	 * optional field on SessionSummary fails typecheck here until it is added.
	 */
	const fields: { [K in SessionField]-?: NonNullable<SessionSummary[K]> } = {
		title: "a title",
		usage: {} as never,
		tools: {} as never,
		git: {} as never,
		timing: {} as never,
		quality: {} as never,
		overhead: {} as never,
		context: {} as never,
		subagents: {} as never,
	};
	const summary = (extra: Partial<SessionSummary> = {}) =>
		({ session_id: "s", ...extra }) as SessionSummary;

	it("counts the sessions and names nothing when no opt-in field went", () => {
		expect(sessionsLine([summary(), summary()])).toBe("Reported 2 sessions.");
		expect(sessionsLine([summary()])).toBe("Reported 1 session.");
	});

	it("names every opt-in field that went along", () => {
		const line = sessionsLine([summary(fields)]);
		for (const name of Object.values(SESSION_FIELDS)) {
			expect(line).toContain(name);
		}
	});

	it("does not name a field sent only as null, which clears it", () => {
		expect(sessionsLine([summary({ usage: null })])).toBe(
			"Reported 1 session.",
		);
		expect(sessionsLine([summary({ title: "t" }), summary()])).toBe(
			`Reported 2 sessions, with ${SESSION_FIELDS.title}.`,
		);
	});
});
