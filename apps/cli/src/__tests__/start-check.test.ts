import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { startCheck } from "../commands/start-check";
import { type Exec, liveSessions, parseProcesses } from "../inflight";

const NOW = new Date("2026-12-04T22:00:00Z");
const SELF = 900; // the CLI's own pid; its parent chain leads to this session
const HERE = "/work/onlooker";

/** `ps -o lstart=` prints local time, so the fixture has to as well. */
function lstart(iso: string): string {
	const [day, month, date, year, time] = new Date(iso).toString().split(" ");
	return `${day} ${month} ${date.padStart(2, " ")} ${time} ${year}`;
}

interface Proc {
	pid: number;
	ppid: number;
	started: string;
	comm?: string;
}

function psOutput(procs: Proc[]): string {
	return procs
		.map(
			(p) =>
				`${String(p.pid).padStart(6)} ${String(p.ppid).padStart(6)} ${lstart(p.started)}     ${p.comm ?? "claude"}`,
		)
		.join("\n");
}

function hook(
	session: string,
	pid: number,
	timestamp: string,
	hookEvent = "PreToolUse",
) {
	return {
		timestamp,
		hook: "warden-pre-tool-use",
		status: "success",
		session_id: session,
		hook_event: hookEvent,
		host_pid: pid,
	};
}

function event(
	session: string,
	timestamp: string,
	eventType: string,
	payload: Record<string, unknown> = {},
) {
	return { session_id: session, timestamp, event_type: eventType, payload };
}

function logs(opts: {
	hooks?: object[];
	events?: object[];
}): NodeJS.ProcessEnv {
	const dir = mkdtempSync(join(tmpdir(), "onlooker-sc-"));
	mkdirSync(join(dir, "logs"));
	const jsonl = (rows: object[]) =>
		`${rows.map((r) => JSON.stringify(r)).join("\n")}\n`;
	if (opts.hooks)
		writeFileSync(join(dir, "logs", "hook-health.jsonl"), jsonl(opts.hooks));
	if (opts.events)
		writeFileSync(
			join(dir, "logs", "onlooker-events.jsonl"),
			jsonl(opts.events),
		);
	return { ONLOOKER_DIR: dir };
}

interface World {
	procs?: Proc[];
	/** Directory to the branch checked out there now. */
	branches?: Record<string, string>;
	/** Directory to the checkout it belongs to. */
	toplevels?: Record<string, string>;
	refs?: string[];
	worktrees?: string;
	status?: string;
	beads?: object[] | null;
	prs?: object[] | null;
	merged?: object[] | null;
}

/** Answers each subprocess the check runs, and records what it was asked. */
function fake(world: World): Exec & { calls: string[] } {
	const calls: string[] = [];
	const exec = ((cmd: string, args: string[], cwd?: string) => {
		calls.push(`${cmd} ${args.join(" ")}`);
		const dir = cwd ?? HERE;
		if (cmd === "ps") return psOutput(world.procs ?? []);
		if (cmd === "git" && args[0] === "branch")
			return dir in (world.branches ?? {})
				? `${world.branches?.[dir]}\n`
				: null;
		if (cmd === "git" && args[0] === "rev-parse")
			return `${world.toplevels?.[dir] ?? dir}\n`;
		if (cmd === "git" && args[0] === "for-each-ref")
			return (world.refs ?? []).join("\n");
		if (cmd === "git" && args[0] === "worktree")
			return world.worktrees ?? `worktree ${HERE}\nbranch refs/heads/main\n`;
		if (cmd === "git" && args[0] === "status") return world.status ?? "";
		if (cmd === "bd")
			return world.beads === null ? null : JSON.stringify(world.beads ?? []);
		if (cmd === "gh" && args.includes("merged"))
			return world.merged === null ? null : JSON.stringify(world.merged ?? []);
		if (cmd === "gh")
			return world.prs === null ? null : JSON.stringify(world.prs ?? []);
		return null;
	}) as Exec & { calls: string[] };
	exec.calls = calls;
	return exec;
}

/** This session: pid 100, the CLI running under it. */
const selfProcs: Proc[] = [
	{ pid: 100, ppid: 1, started: "2026-12-01T02:00:00Z" },
	{ pid: SELF, ppid: 100, started: "2026-12-04T21:59:59Z", comm: "node" },
];
const selfHooks = [hook("self-session", 100, "2026-12-04T21:59:00Z")];
const selfEvents = [
	event("self-session", "2026-12-04T21:59:00Z", "tool.shell.exec", {
		working_directory: HERE,
	}),
];

function check(
	env: NodeJS.ProcessEnv,
	exec: Exec,
	issue: string | undefined = undefined,
) {
	return startCheck({ issue, cwd: HERE, env, exec, now: NOW, selfPid: SELF });
}

describe("parseProcesses", () => {
	it("reads pid, parent and start time, in local time", () => {
		const procs = parseProcesses(
			psOutput([{ pid: 44723, ppid: 1, started: "2026-12-01T02:42:35Z" }]),
		);
		expect(procs.get(44723)).toEqual({
			pid: 44723,
			ppid: 1,
			startedAt: Date.parse("2026-12-01T02:42:35Z"),
			claude: true,
		});
	});

	// The desktop app's helpers say "Claude"; only the CLI's process is named
	// exactly `claude`, and only it runs hooks.
	it("only calls a process named claude a Claude Code process", () => {
		const procs = parseProcesses(
			psOutput([
				{ pid: 1, ppid: 0, started: "2026-12-01T00:00:00Z", comm: "/bin/zsh" },
				{
					pid: 2,
					ppid: 0,
					started: "2026-12-01T00:00:00Z",
					comm: "/Applications/Claude.app/Contents/MacOS/Claude",
				},
				{
					pid: 3,
					ppid: 0,
					started: "2026-12-01T00:00:00Z",
					comm: "/opt/homebrew/bin/claude",
				},
			]),
		);
		expect(
			[...procs.values()].filter((p) => p.claude).map((p) => p.pid),
		).toEqual([3]);
	});
});

describe("liveSessions", () => {
	const procs = parseProcesses(
		psOutput([{ pid: 100, ppid: 1, started: "2026-12-01T00:00:00Z" }]),
	);
	const row = (session: string, pid: number, at: string, ended = false) => ({
		session,
		pid,
		at,
		ended,
	});

	// The measurement behind this rule: sessions that later ended normally had
	// a longest quiet gap of 4h at the median and 21h at p75. Quiet is not dead.
	it("keeps a session that has been quiet for days while its process runs", () => {
		expect(
			liveSessions([row("a", 100, "2026-12-01T01:00:00Z")], procs).map(
				(s) => s.session,
			),
		).toEqual(["a"]);
	});

	it("drops a crashed session, whose process is gone and which never ended", () => {
		expect(
			liveSessions([row("a", 555, "2026-12-04T21:00:00Z")], procs),
		).toEqual([]);
	});

	it("drops a session that ended, though its process still runs", () => {
		expect(
			liveSessions(
				[
					row("a", 100, "2026-12-01T01:00:00Z"),
					row("a", 100, "2026-12-01T02:00:00Z", true),
				],
				procs,
			),
		).toEqual([]);
	});

	// `/clear` gives the same process a new session id, often without a
	// SessionEnd for the old one (4 of 6 in the measured month).
	it("drops a session a later one took the process from", () => {
		expect(
			liveSessions(
				[
					row("old", 100, "2026-12-01T01:00:00Z"),
					row("new", 100, "2026-12-02T01:00:00Z"),
				],
				procs,
			).map((s) => s.session),
		).toEqual(["new"]);
	});

	// A pid the OS handed to a new process after the session's own exited.
	it("drops a session whose pid now belongs to a process started after it", () => {
		expect(
			liveSessions([row("a", 100, "2026-11-20T00:00:00Z")], procs),
		).toEqual([]);
	});

	// A resumed session runs under a new process; the old pid says nothing.
	it("follows a resumed session to its newest process", () => {
		const live = liveSessions(
			[
				row("a", 555, "2026-11-30T00:00:00Z"),
				row("a", 100, "2026-12-01T01:00:00Z"),
			],
			procs,
		);
		expect(live.map((s) => [s.session, s.pid])).toEqual([["a", 100]]);
	});
});

describe("startCheck", () => {
	it("marks the session running the check as this one", async () => {
		const env = logs({ hooks: selfHooks, events: selfEvents });
		const report = await check(
			env,
			fake({ procs: selfProcs, branches: { [HERE]: "meagan/onl-322-x" } }),
		);
		expect(report.text).toMatch(/1 live/);
		expect(report.text).toMatch(/this session/);
		expect(report.code).toBe(0);
	});

	it("does not list a crashed session as live", async () => {
		const env = logs({
			hooks: [...selfHooks, hook("crashed", 555, "2026-12-04T21:30:00Z")],
			events: [
				...selfEvents,
				event("crashed", "2026-12-04T21:30:00Z", "session.start", {
					working_directory: "/work/other",
				}),
			],
		});
		const report = await check(env, fake({ procs: selfProcs }));
		expect(report.text).toMatch(/1 live/);
		expect(report.text).not.toContain("/work/other");
	});

	// session.start records the branch once. On 2026-12-04 the one live
	// session's recorded branch was one it had left three days earlier.
	it("shows the branch checked out now, not the one recorded at start", async () => {
		const env = logs({
			hooks: [...selfHooks, hook("other", 200, "2026-12-04T20:00:00Z")],
			events: [
				...selfEvents,
				event("other", "2026-12-01T00:00:00Z", "session.start", {
					working_directory: "/work/other",
					git_branch: "fix/left-days-ago",
				}),
			],
		});
		const report = await check(
			env,
			fake({
				procs: [
					...selfProcs,
					{ pid: 200, ppid: 1, started: "2026-12-01T00:00:00Z" },
				],
				branches: { "/work/other": "feat/today" },
			}),
		);
		expect(report.text).toContain("feat/today");
		expect(report.text).not.toContain("fix/left-days-ago");
	});

	// A session's latest command says where it works now; session.start only
	// says where it began, often the main checkout before it made a worktree.
	it("places a session by the directory it last worked in", async () => {
		const env = logs({
			hooks: [...selfHooks, hook("other", 200, "2026-12-04T20:00:00Z")],
			events: [
				...selfEvents,
				event("other", "2026-12-04T19:00:00Z", "session.start", {
					working_directory: HERE,
				}),
				event("other", "2026-12-04T20:00:00Z", "tool.shell.exec", {
					working_directory: "/work/onlooker-onl-1",
				}),
			],
		});
		const report = await check(
			env,
			fake({
				procs: [
					...selfProcs,
					{ pid: 200, ppid: 1, started: "2026-12-04T18:00:00Z" },
				],
			}),
		);
		expect(report.text).toContain("/work/onlooker-onl-1");
		expect(report.text).not.toMatch(/also works in this checkout/);
		expect(report.code).toBe(0);
	});

	it("fails when another live session works in this checkout", async () => {
		const env = logs({
			hooks: [...selfHooks, hook("other", 200, "2026-12-04T20:00:00Z")],
			events: [
				...selfEvents,
				event("other", "2026-12-04T20:00:00Z", "tool.shell.exec", {
					working_directory: `${HERE}/apps/cli`,
				}),
			],
		});
		const report = await check(
			env,
			fake({
				procs: [
					...selfProcs,
					{ pid: 200, ppid: 1, started: "2026-12-04T18:00:00Z" },
				],
				toplevels: { [`${HERE}/apps/cli`]: HERE },
			}),
		);
		expect(report.text).toMatch(/also works in this checkout/);
		expect(report.code).toBe(1);
	});

	it("says what it could not read rather than reporting no sessions", async () => {
		const env = { ONLOOKER_DIR: mkdtempSync(join(tmpdir(), "onlooker-sc-")) };
		const report = await check(env, fake({ procs: selfProcs }));
		expect(report.text).toMatch(/hook-health\.jsonl/);
		expect(report.text).not.toMatch(/\b0 live/);
	});

	describe("claims on an issue", () => {
		const env = () => logs({ hooks: selfHooks, events: selfEvents });

		it("lists branches, an in-progress bead and pull requests named for it", async () => {
			const report = await check(
				env(),
				fake({
					procs: selfProcs,
					refs: [
						"meagan/onl-322-start-check",
						"origin/meagan/onl-322-start-check",
						"meagan/onl-3220-other",
					],
					beads: [
						{
							id: "onlooker-w4xh3c",
							status: "in_progress",
							external_ref: "https://linear.app/onlooker/issue/ONL-322",
						},
					],
					prs: [
						{
							number: 360,
							state: "OPEN",
							title: "feat(cli): add start-check",
							headRefName: "meagan/onl-322-start-check",
						},
						{
							number: 12,
							state: "MERGED",
							title: "unrelated, matched by gh's fuzzy search",
							headRefName: "meagan/something-else",
						},
					],
				}),
				"ONL-322",
			);
			expect(report.text).toContain("meagan/onl-322-start-check");
			expect(report.text).not.toContain("onl-3220");
			expect(report.text).toContain("onlooker-w4xh3c");
			expect(report.text).toMatch(/#360 open/);
			expect(report.text).not.toContain("#12");
		});

		it("says none when nothing claims it", async () => {
			const report = await check(env(), fake({ procs: selfProcs }), "onl-9");
			expect(report.text).toMatch(/Claims:\s+none for ONL-9/);
		});

		it("says which sources it could not ask", async () => {
			const report = await check(
				env(),
				fake({ procs: selfProcs, beads: null, prs: null }),
				"ONL-9",
			);
			expect(report.text).toMatch(/could not ask bd, gh/);
		});

		it("asks nothing about claims without an issue", async () => {
			const exec = fake({ procs: selfProcs });
			const report = await check(env(), exec);
			expect(report.text).not.toMatch(/Claims:/);
			expect(exec.calls.some((c) => c.startsWith("bd "))).toBe(false);
		});
	});

	describe("leftovers", () => {
		const env = () => logs({ hooks: selfHooks, events: selfEvents });

		it("names another checkout whose branch merged", async () => {
			const report = await check(
				env(),
				fake({
					procs: selfProcs,
					worktrees: [
						`worktree ${HERE}`,
						"branch refs/heads/main",
						"",
						"worktree /work/onlooker-onl-300",
						"branch refs/heads/meagan/onl-300-x",
						"",
						"worktree /work/onlooker-onl-301",
						"branch refs/heads/meagan/onl-301-y",
						"",
					].join("\n"),
					merged: [{ number: 340, headRefName: "meagan/onl-300-x" }],
				}),
			);
			expect(report.text).toContain("/work/onlooker-onl-300");
			expect(report.text).toMatch(/onl-300-x, merged in #340/);
			expect(report.text).not.toContain("/work/onlooker-onl-301");
		});

		it("names an untracked handoff file in this checkout", async () => {
			const report = await check(
				env(),
				fake({
					procs: selfProcs,
					status: "?? SESSION_HANDOFF.md\n?? notes.txt\n M README.md\n",
				}),
			);
			expect(report.text).toContain("SESSION_HANDOFF.md");
			expect(report.text).not.toContain("notes.txt");
		});

		it("says none when the checkout is clean", async () => {
			const report = await check(env(), fake({ procs: selfProcs }));
			expect(report.text).toMatch(/Leftovers:\s+none/);
		});
	});
});
