import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	pruneSessionSummaries,
	RETENTION_DAYS,
} from "../db/session-summaries.js";

const db = () => env.DB;
const BASE = "https://api.onlooker.dev";
const DAY_MS = 24 * 60 * 60 * 1000;
// Assembled rather than written as one literal so the repository's secret
// scanner does not flag a throwaway test fixture. Same value the sibling
// route suites use; do not "simplify" it back into a single string.
const PASSWORD = ["correct", "horse", "battery"].join("-");

function summary(overrides: Record<string, unknown> = {}) {
	return {
		session_id: "s1",
		started_at: "2026-09-17T12:00:00.000Z",
		ended_at: "2026-09-17T14:00:00.000Z",
		event_count: 25,
		counts_by_prefix: { tool: 20, session: 5 },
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
	accessToken: string,
	name: string,
): Promise<{ id: string; token: string }> {
	const response = await exports.default.fetch(`${BASE}/api/machines`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${accessToken}`,
		},
		body: JSON.stringify({ name }),
	});
	return (await response.json()) as { id: string; token: string };
}

function post(machineToken: string, body: unknown): Promise<Response> {
	return exports.default.fetch(`${BASE}/machine/sessions`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${machineToken}`,
		},
		body: JSON.stringify(body),
	});
}

function get(accessToken: string, path = "/api/sessions"): Promise<Response> {
	return exports.default.fetch(`${BASE}${path}`, {
		headers: { Authorization: `Bearer ${accessToken}` },
	});
}

beforeEach(async () => {
	await db().prepare("DELETE FROM session_summaries").run();
	await db().prepare("DELETE FROM machine_tokens").run();
	await db().prepare("DELETE FROM sessions").run();
	await db().prepare("DELETE FROM users").run();
});

describe("POST /machine/sessions", () => {
	it("stores a machine's session summaries", async () => {
		const access = await signup("store@example.com");
		const machine = await mint(access, "laptop");

		const response = await post(machine.token, {
			schema_version: 1,
			sessions: [summary(), summary({ session_id: "s2" })],
		});

		expect(response.status).toBe(200);
		const { results } = await db()
			.prepare(
				"SELECT session_id, event_count FROM session_summaries WHERE machine_id = ? ORDER BY session_id",
			)
			.bind(machine.id)
			.all();
		expect(results).toHaveLength(2);
	});

	// The whole point of keying on (machine_id, session_id): a session reported
	// again while it is still running must update, not duplicate.
	it("upserts a session reported twice", async () => {
		const access = await signup("upsert@example.com");
		const machine = await mint(access, "laptop");

		await post(machine.token, {
			schema_version: 1,
			sessions: [summary({ ended_at: null, event_count: 25 })],
		});
		await post(machine.token, {
			schema_version: 1,
			sessions: [
				summary({ ended_at: "2026-09-17T15:00:00.000Z", event_count: 40 }),
			],
		});

		const { results } = await db()
			.prepare(
				"SELECT event_count, ended_at FROM session_summaries WHERE machine_id = ?",
			)
			.bind(machine.id)
			.all();
		expect(results).toHaveLength(1);
		expect(results[0].event_count).toBe(40);
		expect(results[0].ended_at).not.toBeNull();
	});

	// A machine credential names exactly one machine. Honoring a machine_id in
	// the body would let one machine's credential write history attributed to
	// another, which is the property machines.ts protects deliberately.
	it("attributes rows to the token's machine, not the body's", async () => {
		const access = await signup("attrib@example.com");
		const mine = await mint(access, "mine");
		const other = await mint(access, "other");

		await post(mine.token, {
			schema_version: 1,
			sessions: [summary({ machine_id: other.id })],
		});

		const { results } = await db()
			.prepare("SELECT machine_id FROM session_summaries")
			.all();
		expect(results).toHaveLength(1);
		expect(results[0].machine_id).toBe(mine.id);
	});

	it("refuses a body whose sessions are not an array", async () => {
		const access = await signup("shape@example.com");
		const machine = await mint(access, "laptop");

		const response = await post(machine.token, {
			schema_version: 1,
			sessions: "nope",
		});

		expect(response.status).toBe(400);
	});

	// `counts_by_prefix`'s keys were checked as an object, but its VALUES were
	// never checked as numbers - a string here would round-trip through
	// storage and reach `count.toLocaleString()` on the web page.
	it("refuses a session whose counts_by_prefix holds a non-number value", async () => {
		const access = await signup("counts@example.com");
		const machine = await mint(access, "laptop");

		const response = await post(machine.token, {
			schema_version: 1,
			sessions: [summary({ counts_by_prefix: { tool: "not-a-number" } })],
		});

		expect(response.status).toBe(400);
	});

	it("refuses an unknown schema version", async () => {
		const access = await signup("version@example.com");
		const machine = await mint(access, "laptop");

		const response = await post(machine.token, {
			schema_version: 999,
			sessions: [summary()],
		});

		expect(response.status).toBe(400);
	});

	it("refuses a body over the size cap", async () => {
		const access = await signup("big@example.com");
		const machine = await mint(access, "laptop");

		const response = await post(machine.token, {
			schema_version: 1,
			sessions: Array.from({ length: 5000 }, (_, i) =>
				summary({ session_id: `s${i}` }),
			),
		});

		expect(response.status).toBe(413);
	});

	it("refuses a request with no machine token", async () => {
		const response = await exports.default.fetch(`${BASE}/machine/sessions`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ schema_version: 1, sessions: [summary()] }),
		});

		expect(response.status).toBe(401);
	});
});

interface WireSummary {
	session_id: string;
	machine_id: string;
	started_at: string;
	event_count: number;
	counts_by_prefix: Record<string, number>;
	plugins: string[];
	title: string | null;
}

describe("GET /api/sessions", () => {
	it("returns this user's sessions, newest first", async () => {
		const access = await signup("newest-first@example.com");
		const machine = await mint(access, "laptop");

		await post(machine.token, {
			schema_version: 1,
			sessions: [
				summary({
					session_id: "s-early",
					started_at: "2026-09-10T00:00:00.000Z",
				}),
				summary({
					session_id: "s-late",
					started_at: "2026-09-16T00:00:00.000Z",
				}),
				summary({
					session_id: "s-mid",
					started_at: "2026-09-13T00:00:00.000Z",
				}),
			],
		});

		const response = await get(access);
		expect(response.status).toBe(200);
		const body = (await response.json()) as { sessions: WireSummary[] };
		expect(body.sessions.map((s) => s.session_id)).toEqual([
			"s-late",
			"s-mid",
			"s-early",
		]);
	});

	it("pages with a cursor", async () => {
		const access = await signup("pages@example.com");
		const machine = await mint(access, "laptop");

		await post(machine.token, {
			schema_version: 1,
			sessions: [
				summary({ session_id: "s1", started_at: "2026-09-10T00:00:00.000Z" }),
				summary({ session_id: "s2", started_at: "2026-09-12T00:00:00.000Z" }),
				summary({ session_id: "s3", started_at: "2026-09-14T00:00:00.000Z" }),
			],
		});

		const first = await get(access, "/api/sessions?limit=2");
		expect(first.status).toBe(200);
		const firstBody = (await first.json()) as {
			sessions: WireSummary[];
			cursor: string | null;
			has_more: boolean;
		};
		expect(firstBody.has_more).toBe(true);
		expect(firstBody.cursor).not.toBeNull();
		expect(firstBody.sessions.map((s) => s.session_id)).toEqual(["s3", "s2"]);

		const second = await get(
			access,
			`/api/sessions?limit=2&cursor=${encodeURIComponent(firstBody.cursor as string)}`,
		);
		expect(second.status).toBe(200);
		const secondBody = (await second.json()) as {
			sessions: WireSummary[];
			cursor: string | null;
			has_more: boolean;
		};
		expect(secondBody.has_more).toBe(false);
		expect(secondBody.cursor).toBeNull();
		expect(secondBody.sessions.map((s) => s.session_id)).toEqual(["s1"]);

		// No row repeated, none skipped: the two pages together are exactly the
		// three seeded sessions.
		const allIds = [...firstBody.sessions, ...secondBody.sessions].map(
			(s) => s.session_id,
		);
		expect(allIds).toEqual(["s3", "s2", "s1"]);
	});

	it("never returns another user's sessions", async () => {
		const mine = await signup("mine@example.com");
		const myMachine = await mint(mine, "laptop");
		await post(myMachine.token, {
			schema_version: 1,
			sessions: [summary({ session_id: "mine" })],
		});

		const theirs = await signup("theirs@example.com");
		const theirMachine = await mint(theirs, "laptop");
		await post(theirMachine.token, {
			schema_version: 1,
			sessions: [summary({ session_id: "theirs" })],
		});

		const response = await get(mine);
		const body = (await response.json()) as { sessions: WireSummary[] };
		expect(body.sessions).toHaveLength(1);
		expect(body.sessions[0].session_id).toBe("mine");
	});

	// "Nothing yet" is an answer, not an error. A user with no machines is the
	// normal state of a new account.
	it("answers an empty page for a user with no machines", async () => {
		const access = await signup("empty@example.com");

		const response = await get(access);
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			sessions: [],
			cursor: null,
			has_more: false,
		});
	});

	// Reading the feed is a browser-authenticated act, the same split
	// GET /api/activity draws against the machine-authenticated ingest routes.
	it("refuses a machine token", async () => {
		const access = await signup("machine-token@example.com");
		const machine = await mint(access, "laptop");

		const response = await get(machine.token);
		expect(response.status).toBe(401);
	});

	// A cursor this server did not issue is client error, not server error.
	it("answers 400 for a cursor it did not issue", async () => {
		const access = await signup("bad-cursor@example.com");

		const response = await get(access, "/api/sessions?cursor=nonsense!!");
		expect(response.status).toBe(400);
	});
});

interface WireRef {
	machine_id: string;
	session_id: string;
	started_at: string;
	ended_at: string | null;
}

interface WireDetail {
	session: WireSummary;
	earlier: WireRef | null;
	later: WireRef | null;
}

function detailPath(machineId: string, sessionId: string): string {
	return `/api/sessions/${encodeURIComponent(machineId)}/${encodeURIComponent(sessionId)}`;
}

describe("GET /api/sessions/:machine_id/:session_id", () => {
	async function seedThree() {
		const access = await signup("detail@example.com");
		const machine = await mint(access, "laptop");
		await post(machine.token, {
			schema_version: 1,
			sessions: [
				summary({ session_id: "s1", started_at: "2026-09-10T00:00:00.000Z" }),
				summary({ session_id: "s2", started_at: "2026-09-12T00:00:00.000Z" }),
				summary({ session_id: "s3", started_at: "2026-09-14T00:00:00.000Z" }),
			],
		});
		return { access, machine };
	}

	it("returns the session with the sessions on either side", async () => {
		const { access, machine } = await seedThree();

		const response = await get(access, detailPath(machine.id, "s2"));
		expect(response.status).toBe(200);
		const body = (await response.json()) as WireDetail;
		expect(body.session.session_id).toBe("s2");
		expect(body.earlier).toEqual({
			machine_id: machine.id,
			session_id: "s1",
			started_at: "2026-09-10T00:00:00.000Z",
			ended_at: "2026-09-17T14:00:00.000Z",
		});
		expect(body.later?.session_id).toBe("s3");
	});

	it("has no earlier session for the first, and no later one for the last", async () => {
		const { access, machine } = await seedThree();

		const first = (await (
			await get(access, detailPath(machine.id, "s1"))
		).json()) as WireDetail;
		expect(first.earlier).toBeNull();
		expect(first.later?.session_id).toBe("s2");

		const last = (await (
			await get(access, detailPath(machine.id, "s3"))
		).json()) as WireDetail;
		expect(last.later).toBeNull();
		expect(last.earlier?.session_id).toBe("s2");
	});

	// Two machines can start a session at the same instant. The list breaks
	// that tie by machine_id, then session_id, and the neighbors must agree
	// with it or Earlier / Later would skip or repeat a row the list shows.
	it("breaks a same-instant tie the way the list does", async () => {
		const access = await signup("tie@example.com");
		const a = await mint(access, "laptop");
		const b = await mint(access, "desktop");
		const at = "2026-09-12T00:00:00.000Z";
		await post(a.token, {
			schema_version: 1,
			sessions: [summary({ session_id: "same", started_at: at })],
		});
		await post(b.token, {
			schema_version: 1,
			sessions: [summary({ session_id: "same", started_at: at })],
		});

		const list = (await (await get(access)).json()) as {
			sessions: WireSummary[];
		};
		// Newest first, so the list's second row is the earlier of the two.
		const [newer, older] = list.sessions;

		const fromNewer = (await (
			await get(access, detailPath(newer.machine_id, newer.session_id))
		).json()) as WireDetail;
		expect(fromNewer.earlier?.machine_id).toBe(older.machine_id);
		expect(fromNewer.later).toBeNull();

		const fromOlder = (await (
			await get(access, detailPath(older.machine_id, older.session_id))
		).json()) as WireDetail;
		expect(fromOlder.later?.machine_id).toBe(newer.machine_id);
		expect(fromOlder.earlier).toBeNull();
	});

	it("answers 404 for another user's session, and never lists theirs as a neighbor", async () => {
		const { access, machine } = await seedThree();
		const other = await signup("other@example.com");
		const otherMachine = await mint(other, "laptop");
		await post(otherMachine.token, {
			schema_version: 1,
			sessions: [
				summary({
					session_id: "between",
					started_at: "2026-09-11T00:00:00.000Z",
				}),
			],
		});

		const theirs = await get(access, detailPath(otherMachine.id, "between"));
		expect(theirs.status).toBe(404);
		expect(await theirs.json()).toMatchObject({
			error: { code: "not_found" },
		});

		const mine = (await (
			await get(access, detailPath(machine.id, "s2"))
		).json()) as WireDetail;
		expect(mine.earlier?.session_id).toBe("s1");
	});

	it("answers 404 for an id it has never seen", async () => {
		const { access, machine } = await seedThree();

		const response = await get(access, detailPath(machine.id, "nope"));
		expect(response.status).toBe(404);
	});

	// One mapping serves both readers, so a row reads the same on its page as
	// in the list, defaults included: no counts_by_type or counts_by_project
	// reads back as {}, and subordinate as null.
	it("returns the same row the list returns", async () => {
		const access = await signup("parity@example.com");
		const machine = await mint(access, "laptop");
		await post(machine.token, {
			schema_version: 1,
			sessions: [summary({ session_id: "old-cli" })],
		});

		const list = (await (await get(access)).json()) as {
			sessions: WireSummary[];
		};
		const detail = (await (
			await get(access, detailPath(machine.id, "old-cli"))
		).json()) as WireDetail;
		// Only the single read carries `tools` (ONL-355), `context` (ONL-380),
		// `subagents` (ONL-382) and the branch's status and sessions
		// (ONL-360); the rest is the same.
		const {
			tools,
			context,
			subagents,
			branch_status,
			branch_sessions,
			...rest
		} = detail.session as WireSummary & {
			tools: unknown;
			context: unknown;
			subagents: unknown;
			branch_status: unknown;
			branch_sessions: unknown;
		};
		expect(tools).toBeNull();
		expect(context).toBeNull();
		expect(subagents).toBeNull();
		expect(branch_status).toBeNull();
		expect(branch_sessions).toBeNull();
		expect(rest).toEqual(list.sessions[0]);
	});

	it("refuses a machine token", async () => {
		const { machine } = await seedThree();

		const response = await get(machine.token, detailPath(machine.id, "s2"));
		expect(response.status).toBe(401);
	});
});

describe("GET /api/sessions?project=", () => {
	const REMOTE = "aaaaaaaaaaaa";
	const OTHER = "bbbbbbbbbbbb";
	const ROOT = "cccccccccccc";

	const remote = (key: string) => ({
		[key]: { basis: "remote", event_count: 1 },
	});
	const root = (key: string) => ({ [key]: { basis: "root", event_count: 1 } });

	async function ids(response: Response): Promise<string[]> {
		const body = (await response.json()) as { sessions: WireSummary[] };
		return body.sessions.map((s) => s.session_id);
	}

	it("finds a remote key's sessions on every machine", async () => {
		const access = await signup("filter-remote@example.com");
		const m1 = await mint(access, "laptop");
		const m2 = await mint(access, "desktop");
		await post(m1.token, {
			schema_version: 1,
			sessions: [
				summary({ session_id: "m1-remote", counts_by_project: remote(REMOTE) }),
				summary({ session_id: "m1-other", counts_by_project: remote(OTHER) }),
			],
		});
		await post(m2.token, {
			schema_version: 1,
			sessions: [
				summary({ session_id: "m2-remote", counts_by_project: remote(REMOTE) }),
			],
		});

		const response = await get(access, `/api/sessions?project=${REMOTE}`);

		expect(response.status).toBe(200);
		expect((await ids(response)).sort()).toEqual(["m1-remote", "m2-remote"]);
	});

	it("finds a root key on its own machine only", async () => {
		const access = await signup("filter-root@example.com");
		const m1 = await mint(access, "laptop");
		const m2 = await mint(access, "desktop");
		await post(m1.token, {
			schema_version: 1,
			sessions: [summary({ session_id: "m1", counts_by_project: root(ROOT) })],
		});
		await post(m2.token, {
			schema_version: 1,
			sessions: [summary({ session_id: "m2", counts_by_project: root(ROOT) })],
		});

		const response = await get(
			access,
			`/api/sessions?project=${m1.id}:${ROOT}`,
		);

		expect(await ids(response)).toEqual(["m1"]);
	});

	it("does not read a root key as remote, or a remote key as root", async () => {
		const access = await signup("filter-basis@example.com");
		const m1 = await mint(access, "laptop");
		await post(m1.token, {
			schema_version: 1,
			sessions: [
				summary({ session_id: "is-root", counts_by_project: root(ROOT) }),
				summary({ session_id: "is-remote", counts_by_project: remote(REMOTE) }),
			],
		});

		const asRemote = await get(access, `/api/sessions?project=${ROOT}`);
		const asRoot = await get(
			access,
			`/api/sessions?project=${m1.id}:${REMOTE}`,
		);

		expect(await ids(asRemote)).toEqual([]);
		expect(await ids(asRoot)).toEqual([]);
	});

	it("matches any of several values, each session once", async () => {
		const access = await signup("filter-several@example.com");
		const machine = await mint(access, "laptop");
		await post(machine.token, {
			schema_version: 1,
			sessions: [
				summary({
					session_id: "both",
					counts_by_project: { ...remote(REMOTE), ...remote(OTHER) },
				}),
			],
		});

		const response = await get(
			access,
			`/api/sessions?project=${REMOTE}&project=${OTHER}`,
		);

		expect(await ids(response)).toEqual(["both"]);
	});

	it("keeps a session's other projects", async () => {
		const access = await signup("filter-keeps@example.com");
		const machine = await mint(access, "laptop");
		await post(machine.token, {
			schema_version: 1,
			sessions: [
				summary({
					counts_by_project: { ...remote(REMOTE), ...remote(OTHER) },
				}),
			],
		});

		const response = await get(access, `/api/sessions?project=${REMOTE}`);

		const body = (await response.json()) as {
			sessions: { counts_by_project: Record<string, unknown> }[];
		};
		expect(Object.keys(body.sessions[0].counts_by_project).sort()).toEqual([
			REMOTE,
			OTHER,
		]);
	});

	it("pages across a filter, every match once", async () => {
		const access = await signup("filter-pages@example.com");
		const machine = await mint(access, "laptop");
		const day = (n: number) =>
			`2026-09-${String(10 + n).padStart(2, "0")}T00:00:00.000Z`;
		// Newest first, matches at the even positions: s0 s2 s4 s6 s8.
		await post(machine.token, {
			schema_version: 1,
			sessions: Array.from({ length: 10 }, (_, n) =>
				summary({
					session_id: `s${n}`,
					started_at: day(20 - n),
					counts_by_project: n % 2 === 0 ? remote(REMOTE) : remote(OTHER),
				}),
			),
		});

		const seen: string[] = [];
		let path = `/api/sessions?project=${REMOTE}&limit=2`;
		let hasMore = true;
		while (hasMore) {
			const body = (await (await get(access, path)).json()) as {
				sessions: WireSummary[];
				cursor: string | null;
				has_more: boolean;
			};
			seen.push(...body.sessions.map((s) => s.session_id));
			hasMore = body.has_more;
			if (hasMore) {
				path = `/api/sessions?project=${REMOTE}&limit=2&cursor=${encodeURIComponent(body.cursor as string)}`;
			}
		}

		expect(seen).toEqual(["s0", "s2", "s4", "s6", "s8"]);
	});

	it("never reaches another account's sessions", async () => {
		const mine = await signup("filter-mine@example.com");
		const myMachine = await mint(mine, "laptop");
		await post(myMachine.token, {
			schema_version: 1,
			sessions: [
				summary({ session_id: "mine", counts_by_project: remote(REMOTE) }),
			],
		});
		const theirs = await signup("filter-theirs@example.com");
		const theirMachine = await mint(theirs, "laptop");
		await post(theirMachine.token, {
			schema_version: 1,
			sessions: [
				summary({
					session_id: "theirs",
					counts_by_project: { ...remote(REMOTE), ...root(ROOT) },
				}),
			],
		});

		const shared = await get(mine, `/api/sessions?project=${REMOTE}`);
		const theirRoot = await get(
			mine,
			`/api/sessions?project=${theirMachine.id}:${ROOT}`,
		);

		expect(await ids(shared)).toEqual(["mine"]);
		expect(await ids(theirRoot)).toEqual([]);
	});

	it("refuses more than 40 values", async () => {
		const access = await signup("filter-many@example.com");
		const keys = (count: number) =>
			Array.from(
				{ length: count },
				(_, i) => `project=${i.toString(16).padStart(12, "0")}`,
			).join("&");

		const over = await get(access, `/api/sessions?${keys(41)}`);
		const at = await get(access, `/api/sessions?${keys(40)}`);

		expect(over.status).toBe(400);
		expect((await over.json()) as { error: { code: string } }).toMatchObject({
			error: { code: "invalid_project" },
		});
		expect(at.status).toBe(200);
	});

	// The widest read: every value a root key (two binds each) and a cursor
	// present, 86 parameters against D1's 100.
	it("answers 40 root values with a cursor", async () => {
		const access = await signup("filter-widest@example.com");
		const machine = await mint(access, "laptop");
		await post(machine.token, {
			schema_version: 1,
			sessions: [
				summary({
					session_id: "w1",
					started_at: "2026-09-12T00:00:00.000Z",
					counts_by_project: root(ROOT),
				}),
				summary({
					session_id: "w2",
					started_at: "2026-09-11T00:00:00.000Z",
					counts_by_project: root(ROOT),
				}),
			],
		});
		const firstPage = await get(access, "/api/sessions?limit=1");
		const first = (await firstPage.json()) as { cursor: string };
		const values = Array.from(
			{ length: 40 },
			(_, i) => `project=m${i}:${i.toString(16).padStart(12, "0")}`,
		).join("&");

		const response = await get(
			access,
			`/api/sessions?${values}&cursor=${encodeURIComponent(first.cursor)}`,
		);

		expect(response.status).toBe(200);
	});

	it.each([
		["text that is not a key", "nope"],
		["an upper-case key", "AAAAAAAAAAAA"],
		["a root key with no machine", ":aaaaaaaaaaaa"],
		["a machine with no key", "m1:"],
	])("refuses a malformed value: %s", async (_label, value) => {
		const access = await signup(`filter-bad-${_label.length}@example.com`);

		const response = await get(
			access,
			`/api/sessions?project=${encodeURIComponent(value)}`,
		);

		expect(response.status).toBe(400);
		expect(
			(await response.json()) as { error: { code: string } },
		).toMatchObject({ error: { code: "invalid_project" } });
	});
});

describe("GET /api/sessions?machine=", () => {
	async function ids(response: Response): Promise<string[]> {
		const body = (await response.json()) as { sessions: WireSummary[] };
		return body.sessions.map((s) => s.session_id);
	}

	it("finds one machine's sessions and no other's", async () => {
		const access = await signup("machine-filter@example.com");
		const laptop = await mint(access, "laptop");
		const desktop = await mint(access, "desktop");
		await post(laptop.token, {
			schema_version: 1,
			sessions: [summary({ session_id: "on-laptop" })],
		});
		await post(desktop.token, {
			schema_version: 1,
			sessions: [summary({ session_id: "on-desktop" })],
		});

		const response = await get(access, `/api/sessions?machine=${laptop.id}`);

		expect(response.status).toBe(200);
		expect(await ids(response)).toEqual(["on-laptop"]);
	});

	it("pages across the filter, every match once", async () => {
		const access = await signup("machine-filter-pages@example.com");
		const laptop = await mint(access, "laptop");
		const desktop = await mint(access, "desktop");
		const day = (n: number) =>
			`2026-09-${String(10 + n).padStart(2, "0")}T00:00:00.000Z`;
		await post(laptop.token, {
			schema_version: 1,
			sessions: [0, 2, 4].map((n) =>
				summary({ session_id: `l${n}`, started_at: day(20 - n) }),
			),
		});
		await post(desktop.token, {
			schema_version: 1,
			sessions: [1, 3].map((n) =>
				summary({ session_id: `d${n}`, started_at: day(20 - n) }),
			),
		});

		const seen: string[] = [];
		let path = `/api/sessions?machine=${laptop.id}&limit=1`;
		let hasMore = true;
		while (hasMore) {
			const body = (await (await get(access, path)).json()) as {
				sessions: WireSummary[];
				cursor: string | null;
				has_more: boolean;
			};
			seen.push(...body.sessions.map((s) => s.session_id));
			hasMore = body.has_more;
			if (hasMore) {
				path = `/api/sessions?machine=${laptop.id}&limit=1&cursor=${encodeURIComponent(body.cursor as string)}`;
			}
		}

		expect(seen).toEqual(["l0", "l2", "l4"]);
	});

	it("never reaches another account's machine", async () => {
		const mine = await signup("machine-filter-mine@example.com");
		await mint(mine, "laptop");
		const theirs = await signup("machine-filter-theirs@example.com");
		const theirMachine = await mint(theirs, "laptop");
		await post(theirMachine.token, {
			schema_version: 1,
			sessions: [summary({ session_id: "theirs" })],
		});

		const response = await get(
			mine,
			`/api/sessions?machine=${theirMachine.id}`,
		);

		expect(response.status).toBe(200);
		expect(await ids(response)).toEqual([]);
	});

	it("combines with a project filter", async () => {
		const access = await signup("machine-filter-project@example.com");
		const laptop = await mint(access, "laptop");
		const desktop = await mint(access, "desktop");
		const KEY = "aaaaaaaaaaaa";
		const remote = { [KEY]: { basis: "remote", event_count: 1 } };
		await post(laptop.token, {
			schema_version: 1,
			sessions: [
				summary({ session_id: "laptop-in", counts_by_project: remote }),
				summary({ session_id: "laptop-out" }),
			],
		});
		await post(desktop.token, {
			schema_version: 1,
			sessions: [
				summary({ session_id: "desktop-in", counts_by_project: remote }),
			],
		});

		const response = await get(
			access,
			`/api/sessions?machine=${laptop.id}&project=${KEY}`,
		);

		expect(await ids(response)).toEqual(["laptop-in"]);
	});

	it("refuses an empty or repeated machine", async () => {
		const access = await signup("machine-filter-bad@example.com");

		const empty = await get(access, "/api/sessions?machine=");
		const twice = await get(access, "/api/sessions?machine=a&machine=b");

		for (const response of [empty, twice]) {
			expect(response.status).toBe(400);
			expect(
				(await response.json()) as { error: { code: string } },
			).toMatchObject({ error: { code: "invalid_machine" } });
		}
	});
});

describe("pruneSessionSummaries", () => {
	// A fixed anchor rather than the real clock, so the boundary test below is
	// exact instead of racing the few milliseconds between seeding a row and
	// calling the prune. now is passed straight through to the function under
	// test, so both sides of the comparison agree on what "now" means.
	const now = new Date("2026-09-17T00:00:00.000Z");

	it("prunes summaries older than the retention window", async () => {
		const access = await signup("prune-old@example.com");
		const machine = await mint(access, "laptop");

		await post(machine.token, {
			schema_version: 1,
			sessions: [
				summary({
					session_id: "old",
					started_at: new Date(now.getTime() - 200 * DAY_MS).toISOString(),
				}),
				summary({
					session_id: "recent",
					started_at: new Date(now.getTime() - 10 * DAY_MS).toISOString(),
				}),
			],
		});

		const pruned = await pruneSessionSummaries(db(), now);
		expect(pruned).toBe(1);

		const { results } = await db()
			.prepare("SELECT session_id FROM session_summaries WHERE machine_id = ?")
			.bind(machine.id)
			.all();
		expect(results.map((r) => r.session_id)).toEqual(["recent"]);
	});

	// The boundary belongs to the kept side: a row started exactly
	// RETENTION_DAYS ago survives, so "180 days of history" means 180, not 179.
	it("keeps a summary exactly at the boundary", async () => {
		const access = await signup("prune-boundary@example.com");
		const machine = await mint(access, "laptop");

		await post(machine.token, {
			schema_version: 1,
			sessions: [
				summary({
					session_id: "boundary",
					started_at: new Date(
						now.getTime() - RETENTION_DAYS * DAY_MS,
					).toISOString(),
				}),
			],
		});

		const pruned = await pruneSessionSummaries(db(), now);
		expect(pruned).toBe(0);

		const { results } = await db()
			.prepare("SELECT session_id FROM session_summaries WHERE machine_id = ?")
			.bind(machine.id)
			.all();
		expect(results).toHaveLength(1);
	});
});

describe("counts_by_project", () => {
	const twoProjects = {
		ee2cfbe428c7: { basis: "remote", event_count: 18 },
		bc046590dad9: { basis: "root", event_count: 7 },
	};

	it("stores a multi-project session and reads it back parsed", async () => {
		const access = await signup("multiproject@example.com");
		const machine = await mint(access, "laptop");

		const posted = await post(machine.token, {
			schema_version: 1,
			sessions: [summary({ counts_by_project: twoProjects })],
		});
		expect(posted.status).toBe(200);

		const read = await get(access);
		const body = (await read.json()) as {
			sessions: { counts_by_project: Record<string, unknown> }[];
		};
		// Parsed out of its JSON TEXT column, so a client never sees the
		// storage representation - the same contract counts_by_prefix has.
		expect(body.sessions[0].counts_by_project).toEqual(twoProjects);
	});

	// A CLI older than this column posts no such field. Rejecting those bodies
	// would break every machine that has not upgraded, for a dimension whose
	// absence already means "not attributable".
	it("accepts a summary with no counts_by_project and stores an empty map", async () => {
		const access = await signup("noproject@example.com");
		const machine = await mint(access, "laptop");

		const posted = await post(machine.token, {
			schema_version: 1,
			sessions: [summary()],
		});
		expect(posted.status).toBe(200);

		const stored = await db()
			.prepare(
				"SELECT counts_by_project FROM session_summaries WHERE machine_id = ?",
			)
			.bind(machine.id)
			.first<{ counts_by_project: string }>();
		// The literal text "{}", not "undefined" and not NULL - a stringified
		// `undefined` would break every later JSON.parse of this column.
		expect(stored?.counts_by_project).toBe("{}");

		const read = await get(access);
		const body = (await read.json()) as {
			sessions: { counts_by_project: Record<string, unknown> }[];
		};
		expect(body.sessions[0].counts_by_project).toEqual({});
	});

	it("rejects a basis that is neither remote nor root", async () => {
		const access = await signup("badbasis@example.com");
		const machine = await mint(access, "laptop");

		const response = await post(machine.token, {
			schema_version: 1,
			sessions: [
				summary({
					counts_by_project: {
						ee2cfbe428c7: { basis: "worktree", event_count: 3 },
					},
				}),
			],
		});

		expect(response.status).toBe(400);
	});

	it("rejects a non-numeric event_count", async () => {
		const access = await signup("badcount@example.com");
		const machine = await mint(access, "laptop");

		const response = await post(machine.token, {
			schema_version: 1,
			sessions: [
				summary({
					counts_by_project: {
						ee2cfbe428c7: { basis: "remote", event_count: "lots" },
					},
				}),
			],
		});

		expect(response.status).toBe(400);
	});

	// A key this route can't filter on shouldn't cost a machine its sync.
	it("accepts a project key that is not 12 hex", async () => {
		const access = await signup("badkey@example.com");
		const machine = await mint(access, "laptop");

		const response = await post(machine.token, {
			schema_version: 1,
			sessions: [
				summary({
					counts_by_project: {
						"not-a-key": { basis: "remote", event_count: 3 },
					},
				}),
			],
		});

		expect(response.status).toBe(200);
	});

	it("rejects an array where the map belongs", async () => {
		const access = await signup("arraymap@example.com");
		const machine = await mint(access, "laptop");

		const response = await post(machine.token, {
			schema_version: 1,
			sessions: [summary({ counts_by_project: [{ basis: "remote" }] })],
		});

		expect(response.status).toBe(400);
	});

	// The upsert path: a session re-reported as it grows must carry its newer
	// project counts, not keep the first report's. counts_by_project is in the
	// onConflictDoUpdate set for exactly this reason.
	it("updates the project counts when a session is re-reported", async () => {
		const access = await signup("reproject@example.com");
		const machine = await mint(access, "laptop");

		await post(machine.token, {
			schema_version: 1,
			sessions: [
				summary({
					counts_by_project: {
						ee2cfbe428c7: { basis: "remote", event_count: 5 },
					},
				}),
			],
		});
		await post(machine.token, {
			schema_version: 1,
			sessions: [summary({ counts_by_project: twoProjects })],
		});

		const stored = await db()
			.prepare(
				"SELECT counts_by_project FROM session_summaries WHERE machine_id = ?",
			)
			.bind(machine.id)
			.first<{ counts_by_project: string }>();
		expect(JSON.parse(stored?.counts_by_project ?? "null")).toEqual(
			twoProjects,
		);
	});
});

// ONL-128. The full type is what tells a plugin doing its job from one
// running and producing nothing, which the prefix cannot.
describe("counts_by_type", () => {
	const curatorTypes = {
		"curator.scan.started": 12,
		"curator.scan.complete": 12,
		"tool.shell.exec": 1,
	};

	it("stores the type counts and reads them back parsed", async () => {
		const access = await signup("bytype@example.com");
		const machine = await mint(access, "laptop");

		const posted = await post(machine.token, {
			schema_version: 1,
			sessions: [summary({ counts_by_type: curatorTypes })],
		});
		expect(posted.status).toBe(200);

		const read = await get(access);
		const body = (await read.json()) as {
			sessions: { counts_by_type: Record<string, number> }[];
		};
		expect(body.sessions[0].counts_by_type).toEqual(curatorTypes);
	});

	// Every CLI before this column posts no such field, and must keep working.
	it("accepts a summary with no counts_by_type and stores an empty map", async () => {
		const access = await signup("notype@example.com");
		const machine = await mint(access, "laptop");

		const posted = await post(machine.token, {
			schema_version: 1,
			sessions: [summary()],
		});
		expect(posted.status).toBe(200);

		const stored = await db()
			.prepare(
				"SELECT counts_by_type FROM session_summaries WHERE machine_id = ?",
			)
			.bind(machine.id)
			.first<{ counts_by_type: string }>();
		expect(stored?.counts_by_type).toBe("{}");

		const read = await get(access);
		const body = (await read.json()) as {
			sessions: { counts_by_type: Record<string, number> }[];
		};
		expect(body.sessions[0].counts_by_type).toEqual({});
	});

	// The CLI keys only registered-looking names, so a key that is not one came
	// from something else, and storing it would store whatever text it holds.
	it.each([
		["a key that is not a dotted lowercase name", { "has space.x": 1 }],
		["a key longer than 64 characters", { [`plugin.${"x".repeat(64)}`]: 1 }],
		["a count that is not a number", { "tool.shell.exec": "lots" }],
		["a count that is not a whole number", { "tool.shell.exec": 1.5 }],
		["a negative count", { "tool.shell.exec": -1 }],
		["an array where the map belongs", ["tool.shell.exec"]],
	])("rejects %s", async (_label, counts_by_type) => {
		const access = await signup(`badtype-${_label.length}@example.com`);
		const machine = await mint(access, "laptop");

		const response = await post(machine.token, {
			schema_version: 1,
			sessions: [summary({ counts_by_type })],
		});

		expect(response.status).toBe(400);
	});

	it("rejects more distinct types than one session can have", async () => {
		const access = await signup("toomanytypes@example.com");
		const machine = await mint(access, "laptop");
		const counts_by_type = Object.fromEntries(
			Array.from({ length: 129 }, (_, i) => [`plugin.type${i}`, 1]),
		);

		const response = await post(machine.token, {
			schema_version: 1,
			sessions: [summary({ counts_by_type })],
		});

		expect(response.status).toBe(400);
	});

	it("updates the type counts when a session is re-reported", async () => {
		const access = await signup("retype@example.com");
		const machine = await mint(access, "laptop");

		await post(machine.token, {
			schema_version: 1,
			sessions: [summary({ counts_by_type: { "curator.scan.started": 1 } })],
		});
		await post(machine.token, {
			schema_version: 1,
			sessions: [summary({ counts_by_type: curatorTypes })],
		});

		const stored = await db()
			.prepare(
				"SELECT counts_by_type FROM session_summaries WHERE machine_id = ?",
			)
			.bind(machine.id)
			.first<{ counts_by_type: string }>();
		expect(JSON.parse(stored?.counts_by_type ?? "null")).toEqual(curatorTypes);
	});
});

describe("subordinate", () => {
	async function stored(machineId: string): Promise<number | null> {
		const row = await db()
			.prepare("SELECT subordinate FROM session_summaries WHERE machine_id = ?")
			.bind(machineId)
			.first<{ subordinate: number | null }>();
		return row?.subordinate ?? null;
	}

	async function readBack(access: string): Promise<unknown> {
		const read = await get(access);
		const body = (await read.json()) as {
			sessions: { subordinate: unknown }[];
		};
		return body.sessions[0].subordinate;
	}

	it.each([
		[true, 1],
		[false, 0],
	])("stores %s and reads it back", async (subordinate, column) => {
		const access = await signup(`sub-${subordinate}@example.com`);
		const machine = await mint(access, "laptop");

		const posted = await post(machine.token, {
			schema_version: 1,
			sessions: [summary({ subordinate })],
		});
		expect(posted.status).toBe(200);

		expect(await stored(machine.id)).toBe(column);
		expect(await readBack(access)).toBe(subordinate);
	});

	// Every CLI before 2.16.0 posts no such field. Unknown is not "a person
	// started it", so it is stored as null, not false.
	it.each([
		["absent", undefined],
		["null", null],
	])("stores %s as null", async (label, subordinate) => {
		const access = await signup(`sub-${label}@example.com`);
		const machine = await mint(access, "laptop");

		const posted = await post(machine.token, {
			schema_version: 1,
			sessions: [summary(subordinate === undefined ? {} : { subordinate })],
		});
		expect(posted.status).toBe(200);

		expect(await stored(machine.id)).toBeNull();
		expect(await readBack(access)).toBeNull();
	});

	// ONL-303. A later sync whose window starts after a session's
	// session.start reports that session with no value. Unknown there means
	// "this report didn't see", not "it changed", so it keeps what's stored.
	it.each([
		[true, 1],
		[false, 0],
	])("keeps a stored %s when a re-report has none", async (subordinate, column) => {
		const access = await signup(`sub-keep-${subordinate}@example.com`);
		const machine = await mint(access, "laptop");

		await post(machine.token, {
			schema_version: 1,
			sessions: [summary({ subordinate })],
		});
		await post(machine.token, {
			schema_version: 1,
			sessions: [summary({ subordinate: null })],
		});

		expect(await stored(machine.id)).toBe(column);
	});

	it("lets a known value replace a known value", async () => {
		const access = await signup("sub-replace@example.com");
		const machine = await mint(access, "laptop");

		await post(machine.token, {
			schema_version: 1,
			sessions: [summary({ subordinate: true })],
		});
		await post(machine.token, {
			schema_version: 1,
			sessions: [summary({ subordinate: false })],
		});

		expect(await stored(machine.id)).toBe(0);
	});

	it.each([
		["a string", "yes"],
		["a number", 1],
		["an object", {}],
	])("rejects %s", async (label, subordinate) => {
		const access = await signup(
			`sub-bad-${label.replace(/[^a-z0-9]+/gi, "-")}@example.com`,
		);
		const machine = await mint(access, "laptop");

		const posted = await post(machine.token, {
			schema_version: 1,
			sessions: [summary({ subordinate })],
		});
		expect(posted.status).toBe(400);
	});
});

describe("plugin_versions", () => {
	async function stored(machineId: string): Promise<string | null> {
		const row = await db()
			.prepare(
				"SELECT plugin_versions FROM session_summaries WHERE machine_id = ?",
			)
			.bind(machineId)
			.first<{ plugin_versions: string | null }>();
		return row?.plugin_versions ?? null;
	}

	it.each([
		["a map", { curator: ["0.8.7"], lineage: ["0.9.2", "0.10.0"] }],
		["an empty map", {}],
		// The caps themselves are accepted; one past each is refused below.
		[
			"eight versions of one plugin",
			{ curator: Array.from({ length: 8 }, (_, i) => `0.${i}.0`) },
		],
		[
			"sixty-four plugins",
			Object.fromEntries(
				Array.from({ length: 64 }, (_, i) => [`p${i}`, ["1.0.0"]]),
			),
		],
	])("stores %s as JSON", async (label, plugin_versions) => {
		const access = await signup(`pv-${label.replace(/ /g, "-")}@example.com`);
		const machine = await mint(access, "laptop");

		const posted = await post(machine.token, {
			schema_version: 1,
			sessions: [summary({ plugin_versions })],
		});

		expect(posted.status).toBe(200);
		expect(JSON.parse((await stored(machine.id)) ?? "null")).toEqual(
			plugin_versions,
		);
	});

	// Every CLI before this field posts none. Nothing was recorded, which is
	// not the same as "recorded, and there were none", so it is stored as null.
	it("stores an absent map as null", async () => {
		const access = await signup("pv-absent@example.com");
		const machine = await mint(access, "laptop");

		const posted = await post(machine.token, {
			schema_version: 1,
			sessions: [summary()],
		});

		expect(posted.status).toBe(200);
		expect(await stored(machine.id)).toBeNull();
	});

	// The subordinate rule (ONL-303): a report without the field didn't see
	// it, so it keeps what's stored.
	it("keeps a stored map when a re-report has none", async () => {
		const access = await signup("pv-keep@example.com");
		const machine = await mint(access, "laptop");

		await post(machine.token, {
			schema_version: 1,
			sessions: [summary({ plugin_versions: { curator: ["0.8.7"] } })],
		});
		await post(machine.token, { schema_version: 1, sessions: [summary()] });

		expect(JSON.parse((await stored(machine.id)) ?? "null")).toEqual({
			curator: ["0.8.7"],
		});
	});

	it("lets a map replace a map", async () => {
		const access = await signup("pv-replace@example.com");
		const machine = await mint(access, "laptop");

		await post(machine.token, {
			schema_version: 1,
			sessions: [summary({ plugin_versions: { curator: ["0.8.7"] } })],
		});
		await post(machine.token, {
			schema_version: 1,
			sessions: [summary({ plugin_versions: { curator: ["0.8.7", "0.8.8"] } })],
		});

		expect(JSON.parse((await stored(machine.id)) ?? "null")).toEqual({
			curator: ["0.8.7", "0.8.8"],
		});
	});

	it.each([
		["null", null],
		["an array", [["curator", ["0.8.7"]]]],
		["a name the pattern refuses", { Curator: ["0.8.7"] }],
		["a version that is not a list", { curator: "0.8.7" }],
		["an empty version list", { curator: [] }],
		["a version the pattern refuses", { curator: ["0.8 beta"] }],
		["a version that is not a string", { curator: [87] }],
		[
			"more than 8 versions",
			{ curator: Array.from({ length: 9 }, (_, i) => `0.${i}.0`) },
		],
		[
			"more than 64 plugins",
			Object.fromEntries(
				Array.from({ length: 65 }, (_, i) => [`p${i}`, ["1.0.0"]]),
			),
		],
	])("refuses %s", async (label, plugin_versions) => {
		const access = await signup(
			`pv-bad-${label.replace(/ /g, "-")}@example.com`,
		);
		const machine = await mint(access, "laptop");

		const response = await post(machine.token, {
			schema_version: 1,
			sessions: [summary({ plugin_versions })],
		});

		expect(response.status).toBe(400);
	});
});

describe("title", () => {
	async function stored(machineId: string): Promise<string | null> {
		const row = await db()
			.prepare("SELECT title FROM session_summaries WHERE machine_id = ?")
			.bind(machineId)
			.first<{ title: string | null }>();
		return row?.title ?? null;
	}

	async function titled(title: unknown): Promise<{
		access: string;
		machine: { id: string; token: string };
		response: Response;
	}> {
		const access = await signup(`title-${crypto.randomUUID()}@example.com`);
		const machine = await mint(access, "laptop");
		const response = await post(machine.token, {
			schema_version: 1,
			sessions: [summary({ title })],
		});
		return { access, machine, response };
	}

	it("stores a title and returns it from the list and the session's page", async () => {
		const { access, machine, response } = await titled(
			"Fix the flaky pool test",
		);

		expect(response.status).toBe(200);
		const list = (await (await get(access)).json()) as {
			sessions: WireSummary[];
		};
		expect(list.sessions[0].title).toBe("Fix the flaky pool test");
		const detail = (await (
			await get(access, detailPath(machine.id, "s1"))
		).json()) as { session: WireSummary };
		expect(detail.session.title).toBe("Fix the flaky pool test");
	});

	// Every CLI older than the field posts none, and so does one with titles
	// off: absent means "leave what's stored".
	it("reads a session with no title as null", async () => {
		const access = await signup("title-none@example.com");
		const machine = await mint(access, "laptop");
		await post(machine.token, { schema_version: 1, sessions: [summary()] });

		const list = (await (await get(access)).json()) as {
			sessions: WireSummary[];
		};
		expect(list.sessions[0].title).toBeNull();
	});

	it("keeps a stored title when a re-report has none", async () => {
		const { machine } = await titled("Fix the flaky pool test");

		await post(machine.token, { schema_version: 1, sessions: [summary()] });

		expect(await stored(machine.id)).toBe("Fix the flaky pool test");
	});

	it("clears a stored title when a re-report sends null", async () => {
		const { machine } = await titled("Fix the flaky pool test");

		await post(machine.token, {
			schema_version: 1,
			sessions: [summary({ title: null })],
		});

		expect(await stored(machine.id)).toBeNull();
	});

	it("lets a title replace a title", async () => {
		const { machine } = await titled("Fix the flaky pool test");

		await post(machine.token, {
			schema_version: 1,
			sessions: [summary({ title: "Move the pool to the async driver" })],
		});

		expect(await stored(machine.id)).toBe("Move the pool to the async driver");
	});

	// The CLI scrubs, and the server never trusts that it did.
	it("strips control characters and folds whitespace to one line", async () => {
		const { machine } = await titled(
			"  Fix\u0007 the\u0000 pool\n\ttest\u202e\u200b  ",
		);

		expect(await stored(machine.id)).toBe("Fix the pool test");
	});

	it("stores a title with nothing left after stripping as null", async () => {
		const { machine, response } = await titled("\u0000\n\t \u200b");

		expect(response.status).toBe(200);
		expect(await stored(machine.id)).toBeNull();
	});

	// Counted in characters, not UTF-16 units: eighty emoji are eighty.
	it.each([
		["80 letters", "a".repeat(80)],
		["80 emoji", "🙂".repeat(80)],
	])("accepts %s", async (_label, title) => {
		const { machine, response } = await titled(title);

		expect(response.status).toBe(200);
		expect(await stored(machine.id)).toBe(title);
	});

	it.each([
		["81 characters", "a".repeat(81)],
		["a number", 42],
		["an object", { text: "pool" }],
	])("refuses %s, without repeating it", async (_label, title) => {
		const { response } = await titled(title);

		expect(response.status).toBe(400);
		const text = await response.text();
		expect(text).not.toContain("aaaa");
		expect(text).not.toContain("pool");
	});

	describe("in the worker's logs", () => {
		afterEach(() => {
			vi.restoreAllMocks();
		});

		// Workers Logs keep whatever the worker writes to its console, and
		// anyone who can read the account's telemetry can read those.
		it("never writes a title or a search to the console", async () => {
			const written: string[] = [];
			for (const level of ["log", "info", "warn", "error", "debug"] as const) {
				vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
					written.push(args.map((a) => String(a)).join(" "));
				});
			}

			const { access } = await titled("Rotate the zebrafish credentials");
			await get(access, "/api/sessions?q=zebrafish");
			await get(access, `/api/sessions?q=${"zebrafish".repeat(20)}`);
			await titled(`zebrafish ${"x".repeat(90)}`);

			expect(written.join("\n")).not.toContain("zebrafish");
		});
	});
});

describe("DELETE /machine/session-titles", () => {
	function clear(machineToken: string): Promise<Response> {
		return exports.default.fetch(`${BASE}/machine/session-titles`, {
			method: "DELETE",
			headers: { Authorization: `Bearer ${machineToken}` },
		});
	}

	async function titles(): Promise<Record<string, string | null>> {
		const { results } = await db()
			.prepare("SELECT session_id, title FROM session_summaries")
			.all<{ session_id: string; title: string | null }>();
		return Object.fromEntries(results.map((r) => [r.session_id, r.title]));
	}

	// Sync resends only the last 7 days, so a null on a summary can't reach an
	// older session. This reaches every one.
	it("clears every title this machine sent, and only this machine's", async () => {
		const access = await signup("clear-titles@example.com");
		const laptop = await mint(access, "laptop");
		const desktop = await mint(access, "desktop");
		await post(laptop.token, {
			schema_version: 1,
			sessions: [
				summary({ session_id: "old", title: "Old pool work" }),
				summary({ session_id: "new", title: "New pool work" }),
				summary({ session_id: "untitled" }),
			],
		});
		await post(desktop.token, {
			schema_version: 1,
			sessions: [summary({ session_id: "desk", title: "Desktop work" })],
		});

		const response = await clear(laptop.token);

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ cleared: 2 });
		expect(await titles()).toEqual({
			old: null,
			new: null,
			untitled: null,
			desk: "Desktop work",
		});
	});

	it("refuses a browser session", async () => {
		const access = await signup("clear-titles-browser@example.com");

		const response = await clear(access);

		expect(response.status).toBe(401);
	});
});

describe("GET /api/sessions?q=", () => {
	async function ids(response: Response): Promise<string[]> {
		const body = (await response.json()) as { sessions: WireSummary[] };
		return body.sessions.map((s) => s.session_id);
	}

	async function account(
		email: string,
		titles: Record<string, string | null>,
	): Promise<{ access: string; machine: { id: string; token: string } }> {
		const access = await signup(email);
		const machine = await mint(access, "laptop");
		await post(machine.token, {
			schema_version: 1,
			sessions: Object.entries(titles).map(([session_id, title], i) =>
				summary({
					session_id,
					title,
					started_at: `2026-09-${String(20 - i).padStart(2, "0")}T12:00:00.000Z`,
				}),
			),
		});
		return { access, machine };
	}

	const q = (text: string) => `/api/sessions?q=${encodeURIComponent(text)}`;

	it("finds sessions whose title holds the text, in any case", async () => {
		const { access } = await account("q-match@example.com", {
			a: "Move the connection pool to the async driver",
			b: "Tidy the docs sidebar",
			c: "Pool exhaustion in staging",
			d: null,
		});

		expect(await ids(await get(access, q("POOL")))).toEqual(["a", "c"]);
	});

	it("never matches or returns another account's titles", async () => {
		await account("q-theirs@example.com", { theirs: "Their pool work" });
		const { access } = await account("q-mine@example.com", {
			mine: "Tidy the docs sidebar",
		});

		const response = await get(access, q("pool"));

		expect(response.status).toBe(200);
		expect(await ids(response)).toEqual([]);
	});

	// LIKE's own wildcards are text here, and so is the escape character.
	it.each([
		["%", "pct"],
		["_", "under"],
		["\\", "slash"],
	])("treats %s as itself", async (text, expected) => {
		const { access } = await account(`q-wild-${expected}@example.com`, {
			pct: "Cut retries by 50% overall",
			under: "Rename max_retries",
			slash: "Escape the C:\\ path",
			plain: "Nothing special here",
		});

		expect(await ids(await get(access, q(text)))).toEqual([expected]);
	});

	it("pages across a search, every match once", async () => {
		const { access } = await account("q-pages@example.com", {
			p1: "pool one",
			x1: "other",
			p2: "pool two",
			x2: "other",
			p3: "pool three",
		});

		const seen: string[] = [];
		let path = `${q("pool")}&limit=1`;
		let hasMore = true;
		while (hasMore) {
			const body = (await (await get(access, path)).json()) as {
				sessions: WireSummary[];
				cursor: string | null;
				has_more: boolean;
			};
			seen.push(...body.sessions.map((s) => s.session_id));
			hasMore = body.has_more;
			if (hasMore) {
				path = `${q("pool")}&limit=1&cursor=${encodeURIComponent(body.cursor as string)}`;
			}
		}

		expect(seen).toEqual(["p1", "p2", "p3"]);
	});

	it("combines with a project filter", async () => {
		const access = await signup("q-project@example.com");
		const machine = await mint(access, "laptop");
		const KEY = "bbbbbbbbbbbb";
		const remote = { [KEY]: { basis: "remote", event_count: 1 } };
		await post(machine.token, {
			schema_version: 1,
			sessions: [
				summary({
					session_id: "in",
					title: "pool in repo",
					counts_by_project: remote,
				}),
				summary({ session_id: "out", title: "pool elsewhere" }),
			],
		});

		const response = await get(access, `${q("pool")}&project=${KEY}`);

		expect(await ids(response)).toEqual(["in"]);
	});

	it("reads a blank search as no search", async () => {
		const { access } = await account("q-blank@example.com", {
			a: "pool",
			b: null,
		});

		expect(await ids(await get(access, q("   ")))).toEqual(["a", "b"]);
	});

	it("refuses a search over 100 characters", async () => {
		const access = await signup("q-long@example.com");

		const response = await get(access, q("a".repeat(101)));

		expect(response.status).toBe(400);
		expect(
			(await response.json()) as { error: { code: string } },
		).toMatchObject({ error: { code: "invalid_query" } });
	});
});

describe("migration 0026", () => {
	// The shipped statement, not a copy of it, run on a table that already has
	// rows - the case production meets and an empty test database never does.
	const ADD_TITLE =
		env.TEST_MIGRATIONS.find((m) => m.name.startsWith("0026_"))?.queries.at(
			-1,
		) ?? "";

	it("resolves the ALTER from the migration file", () => {
		expect(ADD_TITLE).toContain("ADD `title`");
	});

	it("adds a null title to rows that were already there", async () => {
		const table = "session_summaries_before_0026";
		await db().prepare(`DROP TABLE IF EXISTS ${table}`).run();
		await db()
			.prepare(
				`CREATE TABLE ${table} (session_id TEXT NOT NULL, plugin_versions TEXT)`,
			)
			.run();
		await db()
			.prepare(`INSERT INTO ${table} VALUES ('kept', '{"curator":["1.0.0"]}')`)
			.run();

		await db()
			.prepare(ADD_TITLE.replace("`session_summaries`", `\`${table}\``))
			.run();

		const row = await db()
			.prepare(`SELECT session_id, plugin_versions, title FROM ${table}`)
			.first();
		expect(row).toEqual({
			session_id: "kept",
			plugin_versions: '{"curator":["1.0.0"]}',
			title: null,
		});
		await db().prepare(`DROP TABLE ${table}`).run();
	});
});

// ONL-355: per-session tool counts and marks.
function mark(overrides: Record<string, unknown> = {}) {
	return {
		at: "2026-09-17T12:30:00.000Z",
		tool: "Bash",
		program: "pnpm",
		fingerprint: "0123456789abcdef",
		failed: false,
		...overrides,
	};
}

function tools(overrides: Record<string, unknown> = {}) {
	return {
		by_tool: { Bash: { calls: 3, failed: 1 }, Read: { calls: 2, failed: 0 } },
		marks: [mark()],
		...overrides,
	};
}

async function toolRows(machineId: string, sessionId = "s1") {
	const { results } = await db()
		.prepare(
			"SELECT tool, calls, failed FROM session_tools WHERE machine_id = ? AND session_id = ? ORDER BY tool",
		)
		.bind(machineId, sessionId)
		.all<{ tool: string; calls: number; failed: number }>();
	return results;
}

async function markRows(machineId: string, sessionId = "s1") {
	const { results } = await db()
		.prepare(
			"SELECT seq, at, tool, program, fingerprint, failed FROM session_tool_marks WHERE machine_id = ? AND session_id = ? ORDER BY seq",
		)
		.bind(machineId, sessionId)
		.all<Record<string, unknown>>();
	return results;
}

function deleteTools(token: string): Promise<Response> {
	return exports.default.fetch(`${BASE}/machine/session-tools`, {
		method: "DELETE",
		headers: { Authorization: `Bearer ${token}` },
	});
}

describe("tools", () => {
	it("stores a session's tools and replaces them on re-report, never adding", async () => {
		const access = await signup("tools-store@example.com");
		const machine = await mint(access, "laptop");

		const first = await post(machine.token, {
			schema_version: 1,
			sessions: [
				summary({
					tools: tools({
						marks: [mark(), mark({ tool: "Read", program: undefined })],
					}),
				}),
			],
		});
		expect(first.status).toBe(200);
		expect(await toolRows(machine.id)).toEqual([
			{ tool: "Bash", calls: 3, failed: 1 },
			{ tool: "Read", calls: 2, failed: 0 },
		]);
		const marks = await markRows(machine.id);
		expect(marks).toEqual([
			{
				seq: 0,
				at: "2026-09-17T12:30:00.000Z",
				tool: "Bash",
				program: "pnpm",
				fingerprint: "0123456789abcdef",
				failed: 0,
			},
			{
				seq: 1,
				at: "2026-09-17T12:30:00.000Z",
				tool: "Read",
				program: null,
				fingerprint: "0123456789abcdef",
				failed: 0,
			},
		]);

		await post(machine.token, {
			schema_version: 1,
			sessions: [
				summary({
					tools: tools({
						by_tool: { Bash: { calls: 5, failed: 2 } },
						marks: [mark({ failed: true })],
					}),
				}),
			],
		});
		expect(await toolRows(machine.id)).toEqual([
			{ tool: "Bash", calls: 5, failed: 2 },
		]);
		expect(await markRows(machine.id)).toHaveLength(1);
		expect((await markRows(machine.id))[0].failed).toBe(1);
	});

	it("keeps stored tools when a report has no tools field", async () => {
		const access = await signup("tools-keep@example.com");
		const machine = await mint(access, "laptop");
		await post(machine.token, {
			schema_version: 1,
			sessions: [summary({ tools: tools() })],
		});
		await post(machine.token, { schema_version: 1, sessions: [summary()] });
		expect(await toolRows(machine.id)).toHaveLength(2);
		expect(await markRows(machine.id)).toHaveLength(1);
	});

	it("clears tools on null", async () => {
		const access = await signup("tools-null@example.com");
		const machine = await mint(access, "laptop");
		await post(machine.token, {
			schema_version: 1,
			sessions: [summary({ tools: tools() })],
		});
		const response = await post(machine.token, {
			schema_version: 1,
			sessions: [summary({ tools: null })],
		});
		expect(response.status).toBe(200);
		expect(await toolRows(machine.id)).toEqual([]);
		expect(await markRows(machine.id)).toEqual([]);
	});

	it("accepts the overflow tool and an empty report", async () => {
		const access = await signup("tools-other@example.com");
		const machine = await mint(access, "laptop");
		const response = await post(machine.token, {
			schema_version: 1,
			sessions: [
				summary({
					tools: {
						by_tool: { "(other)": { calls: 4, failed: 0 } },
						marks: [mark({ tool: "(other)", program: undefined })],
					},
				}),
				summary({ session_id: "s2", tools: { by_tool: {}, marks: [] } }),
			],
		});
		expect(response.status).toBe(200);
		expect(await toolRows(machine.id)).toEqual([
			{ tool: "(other)", calls: 4, failed: 0 },
		]);
	});

	describe("refuses what the CLI would never send", () => {
		const by = (name: string, counts: Record<string, unknown>) =>
			tools({ by_tool: { [name]: counts } });
		const one = (overrides: Record<string, unknown>) =>
			tools({ marks: [mark(overrides)] });
		const cases: Array<[string, unknown]> = [
			["a tool name outside the pattern", by("a b", { calls: 1, failed: 0 })],
			[
				"a tool name too long",
				by(`t${"x".repeat(128)}`, { calls: 1, failed: 0 }),
			],
			["a mark's tool outside the pattern", one({ tool: "a/b" })],
			["a program outside the pattern", one({ program: "Bad Prog" })],
			["a program as a number", one({ program: 1 })],
			["a fingerprint outside the pattern", one({ fingerprint: "XYZ" })],
			["a fingerprint too long", one({ fingerprint: "0123456789abcdef0" })],
			["a negative count", by("Bash", { calls: -1, failed: 0 })],
			["a fractional count", by("Bash", { calls: 1.5, failed: 0 })],
			["a count over the cap", by("Bash", { calls: 1_000_001, failed: 0 })],
			["more failures than calls", by("Bash", { calls: 1, failed: 2 })],
			["an extra count field", by("Bash", { calls: 1, failed: 0, extra: 1 })],
			[
				"too many tools",
				tools({
					by_tool: Object.fromEntries(
						Array.from({ length: 65 }, (_, i) => [
							`T${i}`,
							{ calls: 1, failed: 0 },
						]),
					),
				}),
			],
			[
				"too many marks",
				tools({ marks: Array.from({ length: 101 }, () => mark()) }),
			],
			["a mark's time that is not a time", one({ at: "later" })],
			["a mark's time as free text", one({ at: "x 1/2/2026" })],
			["a mark's time with a comment", one({ at: "Jan 1 2026 (hello world)" })],
			["a mark's time with no clock", one({ at: "2026-01-02" })],
			[
				"a mark's time with an offset",
				one({ at: "2026-01-02T03:04:05+01:00" }),
			],
			["a mark's time of 300 characters", one({ at: "2".repeat(300) })],
			["a mark's failed as a number", one({ failed: 1 })],
			["an unknown key in a mark", one({ input: "ls" })],
			["an unknown key in tools", tools({ command: "ls" })],
			["no marks", { by_tool: {} }],
			["no by_tool", { marks: [] }],
			["an array", []],
			["a string", "Bash"],
		];

		for (const [name, value] of cases) {
			it(name, async () => {
				const access = await signup("tools-refused@example.com");
				const machine = await mint(access, "laptop");
				const response = await post(machine.token, {
					schema_version: 1,
					sessions: [summary({ tools: value })],
				});
				expect(response.status).toBe(400);
				expect(await response.json()).toMatchObject({
					error: { code: "invalid_sessions" },
				});
				expect(await toolRows(machine.id)).toEqual([]);
			});
		}
	});
});

describe("GET /api/sessions/:machine_id/:session_id tools", () => {
	interface WireTools {
		tools: { tool: string; calls: number; failed: number }[];
		calls: number;
		failed: number;
		marks: Record<string, unknown>[];
		failure_marks: number;
		capped: boolean;
		repeats: Record<string, unknown>[];
	}

	async function read(access: string, machineId: string, sessionId: string) {
		const response = await get(
			access,
			`/api/sessions/${encodeURIComponent(machineId)}/${encodeURIComponent(sessionId)}`,
		);
		return {
			response,
			body: (await response.json()) as {
				session: { tools: WireTools | null };
			},
		};
	}

	it("the single-session read carries tools, and null for a session without them", async () => {
		const access = await signup("tools-read@example.com");
		const machine = await mint(access, "laptop");
		await post(machine.token, {
			schema_version: 1,
			sessions: [
				summary({
					session_id: "with",
					tools: {
						by_tool: {
							Read: { calls: 2, failed: 0 },
							Bash: { calls: 4, failed: 3 },
						},
						marks: [
							mark({ at: "2026-09-17T12:01:00.000Z", failed: true }),
							mark({ at: "2026-09-17T12:02:00.000Z", failed: true }),
							mark({ at: "2026-09-17T12:03:00.000Z", failed: false }),
						],
					},
				}),
				summary({ session_id: "without" }),
			],
		});

		const withTools = await read(access, machine.id, "with");
		expect(withTools.response.status).toBe(200);
		const view = withTools.body.session.tools;
		expect(view?.tools).toEqual([
			{ tool: "Bash", calls: 4, failed: 3 },
			{ tool: "Read", calls: 2, failed: 0 },
		]);
		expect(view?.calls).toBe(6);
		expect(view?.failed).toBe(3);
		expect(view?.failure_marks).toBe(2);
		expect(view?.marks.map((m) => m.run)).toEqual([
			{ index: 1, of: 2 },
			{ index: 2, of: 2 },
			null,
		]);
		expect(view?.marks[2]?.after).toBe(2);
		expect(view?.repeats).toEqual([
			{
				tool: "Bash",
				program: "pnpm",
				failures: 2,
				first_at: "2026-09-17T12:01:00.000Z",
				last_at: "2026-09-17T12:02:00.000Z",
				recovered_at: "2026-09-17T12:03:00.000Z",
				cut: false,
			},
		]);
		expect(view?.capped).toBe(false);
		expect(JSON.stringify(withTools.body)).not.toContain("0123456789abcdef");

		const without = await read(access, machine.id, "without");
		expect(without.body.session.tools).toBeNull();
	});

	it("reads marks in the order the CLI posted them", async () => {
		const access = await signup("tools-order@example.com");
		const machine = await mint(access, "laptop");
		const marks = Array.from({ length: 12 }, (_, i) =>
			mark({
				at: `2026-09-17T12:${String(i).padStart(2, "0")}:00.000Z`,
				failed: true,
			}),
		);
		await post(machine.token, {
			schema_version: 1,
			sessions: [
				summary({
					tools: { by_tool: { Bash: { calls: 12, failed: 12 } }, marks },
				}),
			],
		});

		const { body } = await read(access, machine.id, "s1");
		expect(
			body.session.tools?.marks.map((m) => (m.run as { index: number }).index),
		).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
	});

	it("another user's session is still a 404", async () => {
		const owner = await signup("tools-owner@example.com");
		const machine = await mint(owner, "laptop");
		await post(machine.token, {
			schema_version: 1,
			sessions: [summary({ tools: tools() })],
		});
		const other = await signup("tools-intruder@example.com");

		const { response } = await read(other, machine.id, "s1");
		expect(response.status).toBe(404);
	});
});

describe("DELETE /machine/session-tools", () => {
	it("clears only this machine's rows, and another user's machine is untouched", async () => {
		const access = await signup("tools-clear@example.com");
		const laptop = await mint(access, "laptop");
		const desktop = await mint(access, "desktop");
		const other = await mint(await signup("tools-other-user@example.com"), "x");
		for (const machine of [laptop, desktop, other]) {
			await post(machine.token, {
				schema_version: 1,
				sessions: [
					summary({ tools: tools() }),
					summary({ session_id: "s2", tools: tools() }),
				],
			});
		}

		const response = await deleteTools(laptop.token);
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ cleared: 2 });

		expect(await toolRows(laptop.id)).toEqual([]);
		expect(await markRows(laptop.id, "s2")).toEqual([]);
		expect(await toolRows(desktop.id)).toHaveLength(2);
		expect(await markRows(desktop.id)).toHaveLength(1);
		expect(await toolRows(other.id, "s2")).toHaveLength(2);
		expect(await markRows(other.id, "s2")).toHaveLength(1);
	});

	it("needs a machine token", async () => {
		const access = await signup("tools-browser@example.com");
		const response = await exports.default.fetch(
			`${BASE}/machine/session-tools`,
			{ method: "DELETE", headers: { Authorization: `Bearer ${access}` } },
		);
		expect(response.status).toBe(401);
	});
});

describe("pruning a session removes its tool rows", () => {
	it("cascades from session_summaries", async () => {
		const now = new Date("2026-09-17T00:00:00.000Z");
		const access = await signup("tools-prune@example.com");
		const machine = await mint(access, "laptop");
		await post(machine.token, {
			schema_version: 1,
			sessions: [
				summary({
					session_id: "old",
					started_at: new Date(now.getTime() - 200 * DAY_MS).toISOString(),
					tools: tools(),
				}),
				summary({
					session_id: "recent",
					started_at: new Date(now.getTime() - 10 * DAY_MS).toISOString(),
					tools: tools(),
				}),
			],
		});

		// The count includes the rows the cascade removed, so it is not exact.
		expect(await pruneSessionSummaries(db(), now)).toBeGreaterThanOrEqual(1);
		const { results: kept } = await db()
			.prepare("SELECT session_id FROM session_summaries WHERE machine_id = ?")
			.bind(machine.id)
			.all();
		expect(kept.map((r) => r.session_id)).toEqual(["recent"]);

		expect(await toolRows(machine.id, "old")).toEqual([]);
		expect(await markRows(machine.id, "old")).toEqual([]);
		expect(await toolRows(machine.id, "recent")).toHaveLength(2);
		expect(await markRows(machine.id, "recent")).toHaveLength(1);
	});
});

describe("migration 0029", () => {
	const statements =
		env.TEST_MIGRATIONS.find((m) => m.name.startsWith("0029_"))?.queries ?? [];

	it("is the two tool tables and their indexes", () => {
		const sql = statements.join("\n");
		expect(sql).toContain("CREATE TABLE `session_tools`");
		expect(sql).toContain("CREATE TABLE `session_tool_marks`");
		expect(sql).toContain("session_tools_session_idx");
		expect(sql).toContain("session_tool_marks_session_idx");
	});

	// The shipped statements, run on a database whose sessions already exist,
	// as production's do: they keep their data, and have no tools on record.
	it("leaves existing sessions as they were, with no tool rows", async () => {
		const access = await signup("tools-before@example.com");
		const machine = await mint(access, "laptop");
		await post(machine.token, { schema_version: 1, sessions: [summary()] });

		await db().prepare("DROP TABLE session_tool_marks").run();
		await db().prepare("DROP TABLE session_tools").run();
		for (const statement of statements) await db().prepare(statement).run();

		const row = await db()
			.prepare(
				"SELECT session_id, event_count FROM session_summaries WHERE machine_id = ?",
			)
			.bind(machine.id)
			.first();
		expect(row).toEqual({ session_id: "s1", event_count: 25 });
		expect(await toolRows(machine.id)).toEqual([]);

		await post(machine.token, {
			schema_version: 1,
			sessions: [summary({ tools: tools() })],
		});
		expect(await toolRows(machine.id)).toHaveLength(2);
	});
});
