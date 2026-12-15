import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { decideStatus, readTimeline } from "../db/session-git.js";
import { pruneSessionSummaries } from "../db/session-summaries.js";

/**
 * Git context (ONL-360): a session's branch and counts on the session report,
 * branch statuses on their own route, the reads, and the project timeline.
 */

const db = () => env.DB;
const BASE = "https://api.onlooker.dev";
const PASSWORD = ["correct", "horse", "battery"].join("-");
const KEY = "aaaaaaaaaaaa";
const HOUR = 3_600_000;
const BRANCH = "feat/ACME-1234-client";

const ago = (hours: number) =>
	new Date(Date.now() - hours * HOUR).toISOString();

function git(overrides: Record<string, unknown> = {}) {
	return {
		project: KEY,
		branch: BRANCH,
		commits_during: 2,
		ahead_of_default: 5,
		head: "0123456789ab",
		...overrides,
	};
}

function summary(overrides: Record<string, unknown> = {}) {
	return {
		session_id: "s1",
		started_at: ago(5),
		ended_at: ago(4),
		event_count: 25,
		counts_by_prefix: { tool: 25 },
		counts_by_project: { [KEY]: { basis: "remote", event_count: 25 } },
		plugins: ["onlooker"],
		prompts: 3,
		compactions: 0,
		...overrides,
	};
}

function status(overrides: Record<string, unknown> = {}) {
	return {
		project: KEY,
		basis: "remote",
		branch: BRANCH,
		state: "open",
		merged_at: null,
		checked_at: ago(1),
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

function send(
	token: string,
	path: string,
	body: unknown,
	method = "POST",
): Promise<Response> {
	return exports.default.fetch(`${BASE}${path}`, {
		method,
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${token}`,
		},
		body: body === undefined ? undefined : JSON.stringify(body),
	});
}

const report = (token: string, sessions: unknown[]) =>
	send(token, "/machine/sessions", { schema_version: 1, sessions });
const statuses = (token: string, list: unknown[]) =>
	send(token, "/machine/branch-status", { statuses: list });

function read(access: string, path: string): Promise<Response> {
	return exports.default.fetch(`${BASE}${path}`, {
		headers: { Authorization: `Bearer ${access}` },
	});
}

async function stored(machineId: string, sessionId = "s1") {
	return db()
		.prepare(
			"SELECT branch, commits_during, ahead_of_default, head, basis FROM session_git WHERE machine_id = ? AND session_id = ?",
		)
		.bind(machineId, sessionId)
		.first<Record<string, unknown>>();
}

const timeline = (access: string, query = "days=30&tz=UTC") =>
	read(access, `/api/projects/${KEY}/timeline?${query}`);

beforeEach(async () => {
	await db().prepare("DELETE FROM branch_status").run();
	await db().prepare("DELETE FROM session_summaries").run();
	await db().prepare("DELETE FROM machine_tokens").run();
	await db().prepare("DELETE FROM sessions").run();
	await db().prepare("DELETE FROM users").run();
});

describe("git on a session report", () => {
	it("stores it, keeps it when absent, replaces it, and clears it on null", async () => {
		const access = await signup("git-store@example.com");
		const machine = await mint(access, "laptop");

		expect(
			(await report(machine.token, [summary({ git: git() })])).status,
		).toBe(200);
		expect(await stored(machine.id)).toEqual({
			branch: BRANCH,
			commits_during: 2,
			ahead_of_default: 5,
			head: "0123456789ab",
			basis: "remote",
		});

		await report(machine.token, [summary()]);
		expect((await stored(machine.id))?.branch).toBe(BRANCH);

		await report(machine.token, [
			summary({ git: git({ commits_during: null, branch: null }) }),
		]);
		expect(await stored(machine.id)).toMatchObject({
			branch: null,
			commits_during: null,
		});

		await report(machine.token, [summary({ git: null })]);
		expect(await stored(machine.id)).toBeNull();
	});

	it.each([
		["an unknown key", git({ path: "/home/ada/repo" })],
		["a missing key", (({ head: _h, ...rest }) => rest)(git())],
		["a project the summary didn't count", git({ project: "bbbbbbbbbbbb" })],
		["a branch with a space", git({ branch: "has space" })],
		["a branch too long", git({ branch: "a".repeat(201) })],
		["a negative count", git({ commits_during: -1 })],
		["a fractional count", git({ ahead_of_default: 1.5 })],
		["a full head", git({ head: "0123456789abcdef0123456789abcdef01234567" })],
	])("refuses %s, without echoing it", async (_name, value) => {
		const access = await signup("git-refuse@example.com");
		const machine = await mint(access, "laptop");
		const response = await report(machine.token, [summary({ git: value })]);
		expect(response.status).toBe(400);
		const text = await response.text();
		expect(text).not.toContain("ACME");
		expect(text).not.toContain("/home/ada");
		expect(await stored(machine.id)).toBeNull();
	});

	it("reads back on the list and the single read, without the head", async () => {
		const access = await signup("git-read@example.com");
		const machine = await mint(access, "laptop");
		await report(machine.token, [summary({ git: git() })]);

		const list = await (await read(access, "/api/sessions")).text();
		const detail = await (
			await read(access, `/api/sessions/${machine.id}/s1`)
		).text();
		for (const body of [list, detail]) {
			expect(body).not.toContain("0123456789ab");
			expect(body).not.toContain('"head"');
		}
		expect(JSON.parse(list).sessions[0].git).toEqual({
			project_key: KEY,
			project_machine_id: null,
			branch: BRANCH,
			commits_during: 2,
			ahead_of_default: 5,
		});
	});

	it("reads null for a session from before git context, not zeros", async () => {
		const access = await signup("git-none@example.com");
		const machine = await mint(access, "laptop");
		await report(machine.token, [summary()]);
		const detail = (await (
			await read(access, `/api/sessions/${machine.id}/s1`)
		).json()) as { session: Record<string, unknown> };
		expect(detail.session.git).toBeNull();
		expect(detail.session.branch_status).toBeNull();
		expect(detail.session.branch_sessions).toBeNull();
	});

	it("names a root key's machine, for the project link", async () => {
		const access = await signup("git-root@example.com");
		const machine = await mint(access, "laptop");
		await report(machine.token, [
			summary({
				counts_by_project: { [KEY]: { basis: "root", event_count: 25 } },
				git: git(),
			}),
		]);
		const list = (await (await read(access, "/api/sessions")).json()) as {
			sessions: Array<{ git: { project_machine_id: string } }>;
		};
		expect(list.sessions[0].git.project_machine_id).toBe(machine.id);
	});
});

describe("the branch on Session detail", () => {
	it("lists every session on the branch and its status, and only the reader's", async () => {
		const access = await signup("git-branch@example.com");
		const laptop = await mint(access, "laptop");
		const desktop = await mint(access, "desktop");
		await report(laptop.token, [
			summary({
				session_id: "a",
				started_at: ago(30),
				ended_at: ago(29),
				git: git({ ahead_of_default: 1 }),
			}),
			summary({
				session_id: "b",
				started_at: ago(10),
				ended_at: ago(9),
				git: git({ ahead_of_default: 3 }),
			}),
			summary({ session_id: "other", git: git({ branch: "other" }) }),
		]);
		await report(desktop.token, [
			summary({
				session_id: "c",
				started_at: ago(20),
				ended_at: ago(19),
				git: git({ commits_during: null }),
			}),
		]);
		await statuses(laptop.token, [status()]);

		// Someone else's session on the same project and branch.
		const stranger = await signup("git-stranger@example.com");
		const theirs = await mint(stranger, "theirs");
		await report(theirs.token, [summary({ session_id: "x", git: git() })]);

		const detail = (await (
			await read(access, `/api/sessions/${laptop.id}/b`)
		).json()) as {
			session: {
				branch_status: { state: string };
				branch_sessions: {
					sessions: Array<{
						session_id: string;
						commits_during: number | null;
					}>;
					total: number;
					minutes: number;
					commits: number;
				};
			};
		};
		expect(detail.session.branch_status.state).toBe("open");
		const branch = detail.session.branch_sessions;
		expect(branch.sessions.map((s) => s.session_id)).toEqual(["a", "c", "b"]);
		expect(branch.total).toBe(3);
		expect(branch.minutes).toBe(180);
		// From the newest session's head.
		expect(branch.commits).toBe(3);
		expect(branch.sessions[1].commits_during).toBeNull();
	});

	it("says unknown, never open, when no machine has checked the branch", async () => {
		const access = await signup("git-unknown@example.com");
		const machine = await mint(access, "laptop");
		await report(machine.token, [summary({ git: git() })]);
		const detail = (await (
			await read(access, `/api/sessions/${machine.id}/s1`)
		).json()) as { session: { branch_status: { state: string } } };
		expect(detail.session.branch_status.state).toBe("unknown");
	});
});

describe("POST /machine/branch-status", () => {
	it("stores one row per machine and branch, replaced on the next check", async () => {
		const access = await signup("status-store@example.com");
		const machine = await mint(access, "laptop");
		expect((await statuses(machine.token, [status()])).status).toBe(200);
		await statuses(machine.token, [
			status({ state: "merged", merged_at: ago(2), checked_at: ago(0.5) }),
		]);
		const { results } = await db()
			.prepare("SELECT machine_id, state FROM branch_status")
			.all();
		expect(results).toEqual([{ machine_id: machine.id, state: "merged" }]);
	});

	it.each([
		["an unknown state", status({ state: "shipped" })],
		["a merge date on an open branch", status({ merged_at: ago(1) })],
		["a free-text time", status({ checked_at: "x 1/2/2026" })],
		["an unknown key", status({ url: "git@github.com:acme/x.git" })],
		["a bad basis", status({ basis: "path" })],
	])("refuses %s", async (_name, value) => {
		const access = await signup("status-refuse@example.com");
		const machine = await mint(access, "laptop");
		const response = await statuses(machine.token, [value]);
		expect(response.status).toBe(400);
		expect(await response.text()).not.toContain("ACME");
	});

	it("refuses more than a page at once", async () => {
		const access = await signup("status-many@example.com");
		const machine = await mint(access, "laptop");
		const many = Array.from({ length: 201 }, (_, i) =>
			status({ branch: `b${i}` }),
		);
		expect((await statuses(machine.token, many)).status).toBe(400);
	});

	it("refuses a browser token", async () => {
		const access = await signup("status-browser@example.com");
		expect((await statuses(access, [status()])).status).toBe(401);
	});
});

describe("two machines disagreeing", () => {
	it("takes the newest merged over a newer open", () => {
		expect(
			decideStatus([
				{
					branch: "b",
					state: "merged",
					merged_at: "2026-12-01T00:00:00.000Z",
					checked_at: "2026-12-02T00:00:00.000Z",
				},
				{
					branch: "b",
					state: "open",
					merged_at: null,
					checked_at: "2026-12-03T00:00:00.000Z",
				},
			]),
		).toEqual({
			state: "merged",
			merged_at: "2026-12-01T00:00:00.000Z",
			checked_at: "2026-12-02T00:00:00.000Z",
		});
	});

	it("takes the newest row when none saw a merge", () => {
		expect(
			decideStatus([
				{
					branch: "b",
					state: "unknown",
					merged_at: null,
					checked_at: "2026-12-04T00:00:00.000Z",
				},
				{
					branch: "b",
					state: "open",
					merged_at: null,
					checked_at: "2026-12-03T00:00:00.000Z",
				},
			]).state,
		).toBe("unknown");
	});
});

describe("DELETE /machine/git-context", () => {
	it("clears this machine's sessions and statuses, and leaves another's", async () => {
		const access = await signup("git-clear@example.com");
		const laptop = await mint(access, "laptop");
		const desktop = await mint(access, "desktop");
		await report(laptop.token, [
			summary({ git: git() }),
			summary({ session_id: "s2", git: git() }),
		]);
		await report(desktop.token, [summary({ git: git() })]);
		await statuses(laptop.token, [status()]);
		await statuses(desktop.token, [status()]);

		const response = await send(
			laptop.token,
			"/machine/git-context",
			undefined,
			"DELETE",
		);
		expect(await response.json()).toEqual({ cleared: 2 });
		expect(await stored(laptop.id)).toBeNull();
		expect(await stored(desktop.id)).not.toBeNull();
		const { results } = await db()
			.prepare("SELECT machine_id FROM branch_status")
			.all();
		expect(results).toEqual([{ machine_id: desktop.id }]);
	});
});

describe("GET /api/projects/:key/timeline", () => {
	it.each([
		["no time zone", "days=30"],
		["an invalid time zone", "days=30&tz=Mars/Olympus"],
		["an unknown period", "days=14&tz=UTC"],
		["two machines", "days=30&tz=UTC&machine=a&machine=b"],
	])("refuses %s", async (_name, query) => {
		const access = await signup("tl-refuse@example.com");
		expect((await timeline(access, query)).status).toBe(400);
	});

	it("refuses a key that isn't one", async () => {
		const access = await signup("tl-key@example.com");
		const response = await read(
			access,
			"/api/projects/nope/timeline?days=30&tz=UTC",
		);
		expect(response.status).toBe(400);
	});

	it("groups sessions by branch, sets main apart, and counts what it knows", async () => {
		const access = await signup("tl-group@example.com");
		const machine = await mint(access, "laptop");
		await report(machine.token, [
			summary({
				session_id: "f1",
				started_at: ago(50),
				ended_at: ago(49),
				git: git({ ahead_of_default: 2 }),
			}),
			summary({
				session_id: "f2",
				started_at: ago(30),
				ended_at: ago(29),
				git: git({ ahead_of_default: 4 }),
			}),
			summary({
				session_id: "o1",
				started_at: ago(20),
				ended_at: ago(19),
				git: git({ branch: "fix/open", ahead_of_default: 1 }),
			}),
			summary({
				session_id: "d1",
				started_at: ago(10),
				ended_at: ago(9),
				git: git({ branch: "gone", ahead_of_default: 3 }),
			}),
			summary({
				session_id: "m1",
				started_at: ago(8),
				ended_at: ago(7),
				git: git({ branch: "main", commits_during: 1, ahead_of_default: 0 }),
			}),
			summary({
				session_id: "m2",
				started_at: ago(6),
				ended_at: ago(5),
				git: git({ branch: "main", commits_during: null, ahead_of_default: 0 }),
			}),
			summary({ session_id: "none", started_at: ago(4), ended_at: ago(3) }),
		]);
		await statuses(machine.token, [
			status({ state: "merged", merged_at: ago(25) }),
			status({ branch: "fix/open", state: "open" }),
			status({ branch: "gone", state: "deleted" }),
			status({ branch: "main", state: "default" }),
		]);

		const body = (await (await timeline(access)).json()) as {
			totals: Record<string, unknown>;
			weeks: Array<{ branches: Array<Record<string, unknown>> }>;
			main: Record<string, unknown>;
		};
		const branches = body.weeks.flatMap((w) => w.branches);
		expect(
			branches.map((b) => [b.branch, b.state, b.session_count, b.commits]),
		).toEqual([
			["gone", "deleted", 1, 3],
			["fix/open", "open", 1, 1],
			[BRANCH, "merged", 2, 4],
		]);
		expect(branches[2].minutes).toBe(120);
		expect(
			(branches[2].sessions as Array<{ session_id: string }>).map(
				(s) => s.session_id,
			),
		).toEqual(["f2", "f1"]);
		// One of main's sessions couldn't count its own commits, so no sum.
		expect(body.main).toMatchObject({
			branch: "main",
			session_count: 2,
			commits: null,
		});
		expect(body.totals).toMatchObject({
			sessions: 7,
			sessions_with_git: 6,
			branches_merged: 1,
			branches_open: 1,
			merged_sessions: 2,
			merged_commits: 4,
			commits: 8,
			commits_complete: false,
		});
	});

	it("merges all default-branch rows into one main group rather than dropping earlier ones", async () => {
		// If two branch names (e.g. "main" and "master") both resolve to
		// state "default", the loop must merge them. Without the fix, each
		// default row overwrites main, dropping every session from every
		// earlier default-state row.
		const access = await signup("tl-two-mains@example.com");
		const machine = await mint(access, "laptop");
		await report(machine.token, [
			summary({
				session_id: "m1",
				started_at: ago(10),
				ended_at: ago(9),
				git: git({ branch: "main", commits_during: 2, ahead_of_default: 0 }),
			}),
			summary({
				session_id: "m2",
				started_at: ago(8),
				ended_at: ago(7),
				git: git({ branch: "master", commits_during: 1, ahead_of_default: 0 }),
			}),
		]);
		await statuses(machine.token, [
			status({ branch: "main", state: "default" }),
			status({ branch: "master", state: "default" }),
		]);

		const body = (await (await timeline(access)).json()) as {
			main: { session_count: number; commits: number | null } | null;
			weeks: Array<{ branches: unknown[] }>;
		};
		// Both sessions must appear in main, not just the last one processed.
		expect(body.main?.session_count).toBe(2);
		expect(body.main?.commits).toBe(3);
		// No default-branch sessions leaked into weeks.
		expect(body.weeks.flatMap((w) => w.branches)).toHaveLength(0);
	});

	it("shows a branch with no status as unknown", async () => {
		const access = await signup("tl-unknown@example.com");
		const machine = await mint(access, "laptop");
		await report(machine.token, [summary({ git: git() })]);
		const body = (await (await timeline(access)).json()) as {
			weeks: Array<{ branches: Array<{ state: string }> }>;
		};
		expect(body.weeks[0].branches[0].state).toBe("unknown");
	});

	it("reads only the viewer's sessions, and narrows to one machine", async () => {
		const access = await signup("tl-owner@example.com");
		const laptop = await mint(access, "laptop");
		const desktop = await mint(access, "desktop");
		await report(laptop.token, [summary({ git: git() })]);
		await report(desktop.token, [
			summary({ session_id: "s2", git: git({ branch: "desk" }) }),
		]);
		const stranger = await signup("tl-stranger@example.com");
		const theirs = await mint(stranger, "theirs");
		await report(theirs.token, [
			summary({ session_id: "x", git: git({ branch: "theirs" }) }),
		]);
		await statuses(theirs.token, [
			status({ branch: BRANCH, state: "merged", merged_at: ago(1) }),
		]);

		const all = (await (await timeline(access)).json()) as {
			weeks: Array<{ branches: Array<{ branch: string; state: string }> }>;
		};
		const names = all.weeks
			.flatMap((w) => w.branches.map((b) => b.branch))
			.sort();
		expect(names).toEqual(["desk", BRANCH]);
		// Another account's "merged" doesn't decide this one's branch.
		expect(
			all.weeks.flatMap((w) => w.branches).find((b) => b.branch === BRANCH)
				?.state,
		).toBe("unknown");

		const one = (await (
			await timeline(access, `days=30&tz=UTC&machine=${laptop.id}`)
		).json()) as {
			totals: { sessions: number };
		};
		expect(one.totals.sessions).toBe(1);
	});

	it("is empty, not failing, for a project with no git data", async () => {
		const access = await signup("tl-empty@example.com");
		const machine = await mint(access, "laptop");
		await report(machine.token, [summary()]);
		const body = (await (await timeline(access)).json()) as Record<
			string,
			unknown
		>;
		expect(body.weeks).toEqual([]);
		expect(body.main).toBeNull();
		expect(body.totals).toMatchObject({
			sessions: 1,
			sessions_with_git: 0,
			commits: null,
		});
	});

	it("puts a branch in the reader's week, Monday to Sunday in their zone", async () => {
		const access = await signup("tl-week@example.com");
		const machine = await mint(access, "laptop");
		// Sunday 2026-12-13 20:00 UTC is Monday 05:00 in Tokyo.
		await report(machine.token, [
			summary({
				started_at: "2026-12-13T20:00:00.000Z",
				ended_at: "2026-12-13T21:00:00.000Z",
				git: git(),
			}),
		]);
		const { results } = await db()
			.prepare("SELECT user_id FROM machine_tokens WHERE id = ?")
			.bind(machine.id)
			.all<{ user_id: string }>();
		const userId = results[0].user_id;
		const now = new Date("2026-12-15T00:00:00.000Z");
		const read = (tz: string) =>
			readTimeline(db(), userId, {
				key: KEY,
				days: 7,
				tz,
				machineId: null,
				now,
			});
		expect((await read("Asia/Tokyo")).weeks.map((w) => w.week)).toEqual([
			"2026-12-14",
		]);
		expect((await read("UTC")).weeks.map((w) => w.week)).toEqual([
			"2026-12-07",
		]);
		expect(
			(await read("America/Los_Angeles")).weeks.map((w) => w.week),
		).toEqual(["2026-12-07"]);
	});
});

describe("retention", () => {
	it("prunes a status no machine has checked within the window", async () => {
		const access = await signup("git-prune@example.com");
		const machine = await mint(access, "laptop");
		await statuses(machine.token, [
			status({ checked_at: "2020-01-01T00:00:00.000Z" }),
			status({ branch: "fresh" }),
		]);
		await pruneSessionSummaries(db());
		const { results } = await db()
			.prepare("SELECT branch FROM branch_status")
			.all();
		expect(results).toEqual([{ branch: "fresh" }]);
	});
});
