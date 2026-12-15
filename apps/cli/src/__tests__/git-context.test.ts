import { execFileSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	BRANCH_PATTERN,
	branchAtEnd,
	branchState,
	GitCollector,
	gitIn,
	looksLikeBranch,
	NoGit,
	parseReflog,
	resolveGitContext,
	valueAt,
} from "../git-context";

// Cut off from the developer's global config, which signs commits and seeds
// hooks (see project-key.test.ts). git-context.ts passes these two through.
beforeEach(() => {
	vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
	vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
});
afterEach(() => {
	vi.unstubAllEnvs();
});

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

/** A fixed epoch, so every reflog entry's time is chosen by the test. */
const T0 = 1_765_000_000;
const iso = (at: number) => new Date(at * 1000).toISOString();
const LATER = new Date((T0 + 100_000) * 1000);
const PROJECT = "aaaaaaaaaaaa";

/** Git at a chosen moment: the reflog stamps entries with the committer date. */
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
	writeFileSync(join(dir, name), `${name} ${at}\n`);
	run(dir, at, "add", name);
	run(dir, at, "commit", "-q", "-m", name);
	return run(dir, at, "rev-parse", "HEAD");
}

function repo(at = T0, branch = "main"): string {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "onlooker-git-")));
	run(dir, at, "init", "-q", "-b", branch);
	commit(dir, at, "init");
	return dir;
}

interface Session {
	id: string;
	dir: string;
	start: number;
	/** session.end's time; null for a killed session. */
	end?: number | null;
	/** The last event's time, when it isn't the end. */
	last?: number;
	branch?: string;
	/** The full head at the start; session.start carries its 7-char prefix. */
	commit?: string;
	parent?: string;
}

function collect(sessions: Session[]): GitCollector {
	const collector = new GitCollector();
	for (const s of sessions) {
		collector.start({
			session_id: s.id,
			timestamp: iso(s.start),
			project: PROJECT,
			project_basis: "remote",
			working_directory: s.dir,
			...(s.branch && { git_branch: s.branch }),
			...(s.commit && { git_commit: s.commit.slice(0, 7) }),
			...(s.parent && { parent_session_id: s.parent }),
		});
		collector.observe({
			event_type: "session.start",
			session_id: s.id,
			timestamp: iso(s.start),
		});
		if (s.last !== undefined) {
			collector.observe({
				event_type: "tool.shell.exec",
				session_id: s.id,
				timestamp: iso(s.last),
			});
		}
		if (s.end !== null && s.end !== undefined) {
			collector.observe({
				event_type: "session.end",
				session_id: s.id,
				timestamp: iso(s.end),
			});
		}
	}
	return collector;
}

function resolve(sessions: Session[], now = LATER) {
	return resolveGitContext(collect(sessions), {
		report: sessions.map((s) => s.id),
		now,
		statusSince: iso(T0 - 1),
	});
}

/** One session on feat, T0+100 to T0+400, that started at `start`. */
function ended(
	dir: string,
	start: string,
	overrides: Partial<Session> = {},
): Session {
	return {
		id: "s",
		dir,
		start: T0 + 100,
		end: T0 + 400,
		branch: "feat",
		commit: start,
		...overrides,
	};
}

/** main, then a feature branch cut at T0+50 that the session starts on. */
function featureRepo(): { dir: string; start: string } {
	const dir = repo();
	run(dir, T0 + 50, "checkout", "-q", "-b", "feat");
	const start = commit(dir, T0 + 60, "a");
	return { dir, start };
}

describe("reading the reflog", () => {
	it("parses entries oldest first and skips anything else", () => {
		const a = "a".repeat(40);
		const b = "b".repeat(40);
		const text = [
			`${b}\tHEAD@{200}\tcommit: two`,
			"not a line",
			`${a}\tHEAD@{100}\tcheckout: moving from main to feat`,
		].join("\n");
		expect(parseReflog(text)).toEqual([
			{ hash: a, at: 100, subject: "checkout: moving from main to feat" },
			{ hash: b, at: 200, subject: "commit: two" },
		]);
	});

	it("keeps entries from one second in the order they happened", () => {
		const h = "d".repeat(40);
		const text = [
			`${h}\tHEAD@{100}\trebase (finish): returning to refs/heads/feat`,
			`${h}\tHEAD@{100}\trebase (pick): a`,
			`${h}\tHEAD@{100}\trebase (start): checkout main`,
		].join("\n");
		expect(parseReflog(text).map((e) => e.subject)).toEqual([
			"rebase (start): checkout main",
			"rebase (pick): a",
			"rebase (finish): returning to refs/heads/feat",
		]);
	});

	it("answers a time before the reflog's first entry with null, not the oldest value", () => {
		const entries = [
			{ hash: "a".repeat(40), at: 100, subject: "x" },
			{ hash: "b".repeat(40), at: 200, subject: "y" },
		];
		expect(valueAt(entries, 99)).toBeNull();
		expect(valueAt(entries, 100)).toBe("a".repeat(40));
		expect(valueAt(entries, 199)).toBe("a".repeat(40));
		expect(valueAt(entries, 500)).toBe("b".repeat(40));
	});

	it("follows checkouts and rebases inside the window only", () => {
		const e = (at: number, subject: string) => ({
			hash: "c".repeat(40),
			at,
			subject,
		});
		expect(
			branchAtEnd(
				[
					e(5, "checkout: moving from x to before"),
					e(15, "checkout: moving from feat to other"),
					e(25, "checkout: moving from other to after"),
				],
				10,
				20,
				"feat",
			),
		).toEqual({ branch: "other", switched: true });
		expect(
			branchAtEnd(
				[
					e(12, "rebase (start): checkout main"),
					e(13, "rebase (pick): a"),
					e(14, "rebase (finish): returning to refs/heads/feat"),
				],
				10,
				20,
				"feat",
			),
		).toEqual({ branch: "feat", switched: false });
		expect(
			branchAtEnd([e(12, "rebase (start): checkout main")], 10, 20, "feat"),
		).toEqual({ branch: null, switched: false });
	});

	it("takes neither a hash nor HEAD for a branch", () => {
		expect(looksLikeBranch("feat/pool-async")).toBe(true);
		expect(looksLikeBranch("abc1234")).toBe(false);
		expect(looksLikeBranch("HEAD")).toBe(false);
		expect(looksLikeBranch("has space")).toBe(false);
		expect(BRANCH_PATTERN.test("a".repeat(201))).toBe(false);
	});
});

describe("resolveGitContext", () => {
	it("records the branch, the commits made, the commits ahead and a 12-hex head", () => {
		const { dir, start } = featureRepo();
		commit(dir, T0 + 200, "b");
		const end = commit(dir, T0 + 300, "c");
		commit(dir, T0 + 500, "after-the-session");

		const { sessions } = resolve([ended(dir, start)]);

		expect(sessions.get("s")).toEqual({
			project: PROJECT,
			branch: "feat",
			commits_during: 2,
			ahead_of_default: 3,
			head: end.slice(0, 12),
		});
	});

	it("sends nothing for a detached HEAD at the start", () => {
		const dir = repo();
		const { sessions } = resolve([
			{ id: "s", dir, start: T0 + 100, end: T0 + 400 },
		]);
		expect(sessions.has("s")).toBe(false);
	});

	it("sends nothing outside a repository", () => {
		const dir = realpathSync(mkdtempSync(join(tmpdir(), "onlooker-plain-")));
		const { sessions } = resolve([
			{ id: "s", dir, start: T0 + 100, end: T0 + 400, branch: "main" },
		]);
		expect(sessions.has("s")).toBe(false);
	});

	it("sends nothing when the repository has no default branch", () => {
		const dir = repo(T0, "trunk");
		const start = run(dir, T0, "rev-parse", "HEAD");
		const { sessions } = resolve([ended(dir, start, { branch: "trunk" })]);
		expect(sessions.has("s")).toBe(false);
	});

	it("sends nothing once the working tree is gone", () => {
		const { dir, start } = featureRepo();
		rmSync(dir, { recursive: true, force: true });
		const { sessions } = resolve([ended(dir, start)]);
		expect(sessions.has("s")).toBe(false);
	});

	it("sends nothing once the reflog entries have expired", () => {
		const { dir, start } = featureRepo();
		commit(dir, T0 + 200, "b");
		run(dir, T0 + 300, "reflog", "expire", "--expire=all", "--all");
		const { sessions } = resolve([ended(dir, start)]);
		expect(sessions.has("s")).toBe(false);
	});

	it("sends nothing for a session older than the reflog reaches", () => {
		const { dir, start } = featureRepo();
		const { sessions } = resolve([ended(dir, start, { start: T0 - 500 })]);
		expect(sessions.has("s")).toBe(false);
	});

	it("reads its own HEAD in a worktree, apart from the main checkout's sessions", () => {
		const dir = repo();
		const wt = `${dir}-wt`;
		run(dir, T0 + 50, "worktree", "add", "-q", "-b", "wt", wt);
		const start = run(wt, T0 + 50, "rev-parse", "HEAD");
		const end = commit(wt, T0 + 200, "in-worktree");
		commit(dir, T0 + 210, "on-main-meanwhile");

		const { sessions } = resolve([
			ended(wt, start, { id: "w", end: T0 + 300, branch: "wt" }),
			{ id: "m", dir, start: T0 + 100, end: T0 + 300, branch: "main" },
		]);

		expect(sessions.get("w")).toMatchObject({
			branch: "wt",
			commits_during: 1,
			head: end.slice(0, 12),
		});
	});

	it("counts nothing for a rebase mid-session, and still says the branch", () => {
		const { dir, start } = featureRepo();
		run(dir, T0 + 70, "checkout", "-q", "main");
		commit(dir, T0 + 80, "main-moves");
		run(dir, T0 + 90, "checkout", "-q", "feat");
		// Start, picks and finish all land in one second.
		run(dir, T0 + 200, "rebase", "-q", "main");

		const { sessions } = resolve([ended(dir, start)]);
		expect(sessions.get("s")).toMatchObject({
			branch: "feat",
			commits_during: null,
		});
	});

	it("counts nothing after an amend, which rewrites the start head", () => {
		const { dir, start } = featureRepo();
		run(dir, T0 + 200, "commit", "-q", "--amend", "-m", "amended");
		const { sessions } = resolve([ended(dir, start)]);
		expect(sessions.get("s")?.commits_during).toBeNull();
	});

	it("counts nothing after a reset back past the start", () => {
		const { dir, start } = featureRepo();
		run(dir, T0 + 200, "reset", "-q", "--hard", "HEAD~1");
		const { sessions } = resolve([ended(dir, start)]);
		expect(sessions.get("s")?.commits_during).toBeNull();
	});

	it("takes the branch it ended on after a switch, and counts nothing", () => {
		const { dir, start } = featureRepo();
		run(dir, T0 + 200, "checkout", "-q", "-b", "other");
		commit(dir, T0 + 250, "on-other");
		const { sessions } = resolve([ended(dir, start)]);
		expect(sessions.get("s")).toMatchObject({
			branch: "other",
			commits_during: null,
		});
	});

	it("sends nothing for a session that ended detached at a commit", () => {
		const { dir, start } = featureRepo();
		const main = run(dir, T0, "rev-parse", "main");
		run(dir, T0 + 200, "checkout", "-q", "--detach", main);
		const { sessions } = resolve([ended(dir, start)]);
		expect(sessions.has("s")).toBe(false);
	});

	it("ends a killed session at its last event", () => {
		const { dir, start } = featureRepo();
		const atLast = commit(dir, T0 + 200, "b");
		commit(dir, T0 + 900, "after-it-died");
		const { sessions } = resolve([
			{
				id: "s",
				dir,
				start: T0 + 100,
				end: null,
				last: T0 + 300,
				branch: "feat",
				commit: start,
			},
		]);
		expect(sessions.get("s")).toMatchObject({
			commits_during: 1,
			head: atLast.slice(0, 12),
		});
	});

	it("waits on a session that may still be running", () => {
		const { dir, start } = featureRepo();
		const { sessions } = resolve(
			[
				{
					id: "s",
					dir,
					start: T0 + 100,
					end: null,
					last: T0 + 300,
					branch: "feat",
					commit: start,
				},
			],
			new Date((T0 + 400) * 1000),
		);
		expect(sessions.has("s")).toBe(false);
	});

	it("counts nothing for either of two sessions that overlapped in one working tree", () => {
		const { dir, start } = featureRepo();
		commit(dir, T0 + 200, "b");
		const { sessions } = resolve([
			ended(dir, start, { id: "a" }),
			ended(dir, start, { id: "b", start: T0 + 300, end: T0 + 600 }),
		]);
		expect(sessions.get("a")).toMatchObject({
			branch: "feat",
			commits_during: null,
			ahead_of_default: 2,
		});
		expect(sessions.get("b")?.commits_during).toBeNull();
	});

	it("counts a parent's commits through its own subordinate, and none for the subordinate", () => {
		const { dir, start } = featureRepo();
		commit(dir, T0 + 200, "b");
		const { sessions } = resolve([
			ended(dir, start, { id: "p" }),
			ended(dir, start, {
				id: "c",
				start: T0 + 150,
				end: T0 + 250,
				parent: "p",
			}),
		]);
		expect(sessions.get("p")?.commits_during).toBe(1);
		expect(sessions.get("c")?.commits_during).toBeNull();
	});

	it("counts a grandparent's commits through its whole subtree (p→c→gc), and counts nothing for c or gc", () => {
		// overlapped must exempt the full descendant subtree, not just direct
		// children: a grandchild (gc whose parent is c, which is a child of p)
		// running in the same worktree must not null p's commits_during.
		const { dir, start } = featureRepo();
		commit(dir, T0 + 200, "b");
		const { sessions } = resolve([
			ended(dir, start, { id: "p" }),
			ended(dir, start, {
				id: "c",
				start: T0 + 150,
				end: T0 + 250,
				parent: "p",
			}),
			ended(dir, start, {
				id: "gc",
				start: T0 + 160,
				end: T0 + 240,
				parent: "c",
			}),
		]);
		expect(sessions.get("p")?.commits_during).toBe(1);
		expect(sessions.get("c")?.commits_during).toBeNull();
		expect(sessions.get("gc")?.commits_during).toBeNull();
	});

	it("doesn't count a merge from main into the branch as the session's commits", () => {
		const { dir, start } = featureRepo();
		run(dir, T0 + 110, "checkout", "-q", "main");
		commit(dir, T0 + 120, "m1");
		commit(dir, T0 + 121, "m2");
		run(dir, T0 + 130, "checkout", "-q", "feat");
		run(dir, T0 + 200, "merge", "-q", "--no-edit", "main");
		const { sessions } = resolve([
			// The checkouts before 130 are another session's, outside this one.
			ended(dir, start, { start: T0 + 140 }),
		]);
		expect(sessions.get("s")?.commits_during).toBe(1);
	});

	it("throws NoGit when git isn't on PATH", () => {
		const { dir, start } = featureRepo();
		vi.stubEnv("PATH", "/nonexistent");
		expect(() => resolve([ended(dir, start)])).toThrow(NoGit);
	});
});

describe("branchState", () => {
	/** A feature branch with two commits off main, and its head. */
	function branched(): { dir: string; head: string } {
		const dir = repo();
		run(dir, T0 + 50, "checkout", "-q", "-b", "feat");
		commit(dir, T0 + 60, "a");
		const head = commit(dir, T0 + 70, "b");
		run(dir, T0 + 80, "checkout", "-q", "main");
		commit(dir, T0 + 90, "main-moves");
		return { dir, head };
	}

	it("calls a branch merged once its head is on main, dated by main's merge commit", () => {
		const { dir, head } = branched();
		run(dir, T0 + 300, "merge", "-q", "--no-ff", "--no-edit", "feat");
		expect(branchState(gitIn(dir), "feat", head.slice(0, 12))).toEqual({
			state: "merged",
			merged_at: iso(T0 + 300),
		});
	});

	it("recognizes a squash merge after the branch is deleted", () => {
		const { dir, head } = branched();
		run(dir, T0 + 300, "merge", "-q", "--squash", "feat");
		run(dir, T0 + 300, "commit", "-q", "-m", "squashed");
		run(dir, T0 + 310, "branch", "-q", "-D", "feat");
		expect(branchState(gitIn(dir), "feat", head.slice(0, 12))).toEqual({
			state: "merged",
			merged_at: iso(T0 + 300),
		});
	});

	it("recognizes a squash merge when the branch changed files in a subdirectory", () => {
		const dir = repo();
		run(dir, T0 + 50, "checkout", "-q", "-b", "feat");
		mkdirSync(join(dir, "src"));
		writeFileSync(join(dir, "src", "a.ts"), "export const a = 1;\n");
		run(dir, T0 + 60, "add", "src/a.ts");
		run(dir, T0 + 60, "commit", "-q", "-m", "a");
		const head = run(dir, T0 + 60, "rev-parse", "HEAD");
		run(dir, T0 + 70, "checkout", "-q", "main");
		run(dir, T0 + 300, "merge", "-q", "--squash", "feat");
		run(dir, T0 + 300, "commit", "-q", "-m", "squashed");
		run(dir, T0 + 310, "branch", "-q", "-D", "feat");
		expect(branchState(gitIn(dir), "feat", head.slice(0, 12))).toEqual({
			state: "merged",
			merged_at: iso(T0 + 300),
		});
	});

	it("recognizes a rebase merge, commit by commit", () => {
		const { dir, head } = branched();
		const base = run(dir, T0, "merge-base", "main", "feat");
		const own = run(dir, T0, "rev-list", "--reverse", `${base}..feat`);
		for (const c of own.split("\n")) run(dir, T0 + 300, "cherry-pick", c);
		expect(branchState(gitIn(dir), "feat", head.slice(0, 12)).state).toBe(
			"merged",
		);
	});

	it("says open while the branch exists unmerged", () => {
		const { dir, head } = branched();
		expect(branchState(gitIn(dir), "feat", head.slice(0, 12))).toEqual({
			state: "open",
			merged_at: null,
		});
	});

	it("says deleted, not merged, for a branch gone and not on main", () => {
		const { dir, head } = branched();
		run(dir, T0 + 310, "branch", "-q", "-D", "feat");
		expect(branchState(gitIn(dir), "feat", head.slice(0, 12)).state).toBe(
			"deleted",
		);
	});

	it("says unknown when the head isn't in this repository", () => {
		const dir = repo();
		expect(branchState(gitIn(dir), "feat", "0123456789ab").state).toBe(
			"unknown",
		);
	});

	it("marks the default branch as the default", () => {
		const dir = repo();
		const head = run(dir, T0, "rev-parse", "HEAD");
		expect(branchState(gitIn(dir), "main", head.slice(0, 12)).state).toBe(
			"default",
		);
	});

	it("reports each branch once, from its newest session", () => {
		const { dir, start } = featureRepo();
		commit(dir, T0 + 200, "b");
		const later = commit(dir, T0 + 600, "c");
		const { statuses } = resolve([
			ended(dir, start, { id: "a", end: T0 + 300 }),
			ended(dir, later, { id: "b", start: T0 + 500, end: T0 + 700 }),
		]);
		expect(statuses).toEqual([
			{
				project: PROJECT,
				basis: "remote",
				branch: "feat",
				state: "open",
				merged_at: null,
				checked_at: LATER.toISOString(),
			},
		]);
	});
});
