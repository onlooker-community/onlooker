# Session Detail Page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give every session its own page at `/sessions/:machineId/:sessionId`, reached from the Sessions list, with Earlier / Later links to its neighbors.

**Architecture:** A new `GET /api/sessions/:machine_id/:session_id` reads one `session_summaries` row plus the ids of the rows just before and after it, in the list's own order. A pure `lib/sessionDetail.ts` turns that row into the page's numbers. `SessionDetailPage` renders them with the app's existing `Lead`, `StatBand` and `Panel`, and each Sessions row's time label links to it.

**Tech Stack:** Cloudflare Worker + D1 (`apps/api`, vitest with the workers pool), React + react-router (`apps/web`, vitest + Testing Library), `@onlooker/api-contract` shared cases.

Spec: `docs/superpowers/specs/2026-11-29-session-detail-page-design.md`. Linear: ONL-317. Branch: `meagan/onl-317-session-detail-page`.

## Global Constraints

- No CLI, schema or migration change. Every field is already stored.
- A session is addressed by `(machine_id, session_id)`. Not yours and not found are the same `404 not_found`.
- Earlier / Later use the list's order, `(started_at, machine_id, session_id)`, spawned sessions included.
- The mock API stores no sessions. The new endpoint answers 401 without auth and 404 otherwise. Dev data comes from the dev seed.
- Out of scope: the cross-session "also failed earlier today" note and any parent-session link.
- Edit files with the Edit/Write tools, never shell edits or formatters (`biome check --write`, `lint:fix`). If Biome flags formatting, fix it with Edit.
- Run one test file as `pnpm --filter <pkg> test <name>`, with **no `--`**. `test -- <name>` runs the whole suite.
- Commit through `/git-workflow:commit`, one commit per task, body ending `Refs ONL-317`. American English everywhere.

---

### Task 1: API reads one session and its neighbors

**Files:**
- Modify: `apps/api/src/db/session-summaries.ts` (row mapping in `listSessionSummaries`, ~lines 336-395; new exports after it)
- Modify: `apps/api/src/routes/sessions.ts` (new handler after `handleGetSessions`)
- Modify: `apps/api/src/router.ts` (new route after `GET /api/sessions`, ~line 422)
- Test: `apps/api/src/routes/sessions.test.ts`

**Interfaces:**
- Produces:
  - `export interface SessionRef { machine_id: string; session_id: string; started_at: string; ended_at: string | null }`
  - `export interface SessionDetail { session: SessionSummaryRow; earlier: SessionRef | null; later: SessionRef | null }`
  - `export async function getSessionSummary(db: D1Database, userId: string, machineId: string, sessionId: string): Promise<SessionDetail | null>`
  - `export async function handleGetSession(request, env, params, principal): Promise<Response>`
  - Wire shape: `200 { session, earlier, later }`, `404 { success: false, error: { code: "not_found", message } }`

- [ ] **Step 1: Write the failing tests**

Append to `apps/api/src/routes/sessions.test.ts`, after the `GET /api/sessions` describe block. It reuses the file's `signup`, `mint`, `post`, `get` and `summary` helpers and its `beforeEach` cleanup.

```ts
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
				summary({ session_id: "between", started_at: "2026-09-11T00:00:00.000Z" }),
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
		expect(detail.session).toEqual(list.sessions[0]);
	});

	it("refuses a machine token", async () => {
		const { machine } = await seedThree();

		const response = await get(machine.token, detailPath(machine.id, "s2"));
		expect(response.status).toBe(401);
	});
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm --filter @onlooker/api test sessions`
Expected: the new tests FAIL, with 404s where 200 is expected, because no route matches. Every existing test still passes.

- [ ] **Step 3: Share the row mapping**

In `apps/api/src/db/session-summaries.ts`, move the row type and the `.map((r) => ({...}))` body out of `listSessionSummaries` into module-level declarations above it. Keep every existing comment on its field.

```ts
const SESSION_COLUMNS = `machine_id, session_id, started_at, ended_at, event_count,
	counts_by_prefix, counts_by_type, counts_by_project, plugins,
	prompts, compactions, subordinate`;

/** A session_summaries row as D1 returns it, JSON columns still TEXT. */
interface StoredSessionRow {
	machine_id: string;
	session_id: string;
	started_at: string;
	ended_at: string | null;
	event_count: number;
	counts_by_prefix: string;
	counts_by_type: string | null;
	counts_by_project: string | null;
	plugins: string;
	prompts: number;
	compactions: number;
	subordinate?: number | null;
}

/**
 * The one mapping from a stored row to what the browser reads. Both readers
 * call it - the list and the single-session read - so a session can't read
 * one way on its page and another in the list.
 */
function toSessionSummaryRow(r: StoredSessionRow): SessionSummaryRow {
	return {
		// ...the existing object literal from listSessionSummaries, unchanged,
		// with its comments on counts_by_type, counts_by_project and subordinate.
	};
}
```

Then, in `listSessionSummaries`, the SELECT becomes `SELECT ${SESSION_COLUMNS}`, `.all<StoredSessionRow>()`, and the map becomes `.map(toSessionSummaryRow)`. The comment above `toSessionSummaryRow`'s literal is the body that was there; move it, don't retype it.

- [ ] **Step 4: Add the single-session query**

Below `listSessionSummaries`:

```ts
/** Enough of a session to link to it and say when it ran. */
export interface SessionRef {
	machine_id: string;
	session_id: string;
	started_at: string;
	ended_at: string | null;
}

export interface SessionDetail {
	session: SessionSummaryRow;
	/** The session just before this one in the list's order, or null. */
	earlier: SessionRef | null;
	/** The session just after it, or null. */
	later: SessionRef | null;
}

/**
 * One of a user's sessions and its neighbors, or null when the user has no
 * such session. Another user's session is null too, so a caller can't tell it
 * from one that doesn't exist.
 *
 * The neighbors walk the list's own order, (started_at, machine_id,
 * session_id), over every session the list shows, spawned ones included - so
 * Earlier and Later step through exactly the rows SessionsPage draws. Both
 * read session_summaries_user_started_idx, as the list does.
 */
export async function getSessionSummary(
	db: D1Database,
	userId: string,
	machineId: string,
	sessionId: string,
): Promise<SessionDetail | null> {
	const row = await db
		.prepare(
			`SELECT ${SESSION_COLUMNS}
			 FROM session_summaries
			 WHERE user_id = ? AND machine_id = ? AND session_id = ?`,
		)
		.bind(userId, machineId, sessionId)
		.first<StoredSessionRow>();
	if (!row) return null;

	const neighbor = (side: "earlier" | "later") => {
		const [op, dir] = side === "earlier" ? ["<", "DESC"] : [">", "ASC"];
		return db
			.prepare(
				`SELECT machine_id, session_id, started_at, ended_at
				 FROM session_summaries
				 WHERE user_id = ?
				   AND (started_at, machine_id, session_id) ${op} (?, ?, ?)
				 ORDER BY started_at ${dir}, machine_id ${dir}, session_id ${dir}
				 LIMIT 1`,
			)
			.bind(userId, row.started_at, row.machine_id, row.session_id)
			.first<SessionRef>();
	};

	const [earlier, later] = await Promise.all([
		neighbor("earlier"),
		neighbor("later"),
	]);
	return {
		session: toSessionSummaryRow(row),
		earlier: earlier ?? null,
		later: later ?? null,
	};
}
```

`op` and `dir` come from the two literals above, never from input, so interpolating them is safe. Every value from the request is bound.

- [ ] **Step 5: Add the handler and route**

In `apps/api/src/routes/sessions.ts`, add `getSessionSummary` to the import from `../db/session-summaries.js`, then add after `handleGetSessions`:

```ts
/**
 * GET /api/sessions/:machine_id/:session_id
 *
 * One session and its neighbors, for the session's own page. Browser-
 * authenticated, like the list. Someone else's session is the same 404 as one
 * that doesn't exist, so this never confirms that another account has it.
 */
export async function handleGetSession(
	_request: Request,
	env: WorkerEnv,
	params: RouteParams,
	principal: Principal | null,
): Promise<Response> {
	// Non-null for the reason given in handleGetSessions.
	const { userId } = principal as Principal;
	const detail = await getSessionSummary(
		env.DB,
		userId,
		params.machine_id,
		params.session_id,
	);
	if (!detail) throw new ApiError(404, "not_found", "No such session");
	return Response.json(detail);
}
```

In `apps/api/src/router.ts`, import `handleGetSession` beside `handleGetSessions` and add, directly after the `GET /api/sessions` entry:

```ts
	{
		method: "GET",
		path: "/api/sessions/:machine_id/:session_id",
		auth: "session",
		cors: "app",
		handler: handleGetSession,
	},
```

- [ ] **Step 6: Run the tests to verify they pass**

Run: `pnpm --filter @onlooker/api test sessions`
Expected: PASS, the new describe block included.

Then: `pnpm --filter @onlooker/api typecheck`
Expected: no errors.

- [ ] **Step 7: Commit**

Use `/git-workflow:commit` with `apps/api/src/db/session-summaries.ts`, `apps/api/src/routes/sessions.ts`, `apps/api/src/router.ts` and `apps/api/src/routes/sessions.test.ts`. Suggested subject: `feat(api): read one session and its neighbors`.

---

### Task 2: The contract and the mock agree on the new endpoint

**Files:**
- Modify: `packages/api-contract/src/index.ts` (anonymous list ~line 192, authenticated list ~line 609)
- Modify: `apps/web/src/api/mockApi.ts` (before the `GET /api/sessions` handler, ~line 1111)
- Test: the existing runners `apps/api/src/contract.test.ts` and `apps/web/src/api/api-contract.test.ts` pick up the new cases.

**Interfaces:**
- Consumes: Task 1's route and its 404 body.
- Produces: the mock answers `GET /api/sessions/<a>/<b>` with 401 without auth and `404 not_found` with it.

- [ ] **Step 1: Add the contract cases**

In `anonymousCases`, directly after the `"sessions, no token"` case:

```ts
		{
			name: "session, no token",
			path: "/api/sessions/no-such-machine/no-such-session",
			init: { method: "GET" },
			status: 401,
		},
```

In `authenticatedCases`, directly after `"sessions feed, empty"`:

```ts
		{
			// A fresh account owns no sessions, so any id is unknown. The API
			// answers someone else's session with this same 404, so the case
			// covers both.
			name: "session, unknown",
			path: "/api/sessions/no-such-machine/no-such-session",
			init: { method: "GET" },
			status: 404,
			body: { error: { code: "not_found" } },
			forbidden: NO_SECRETS,
		},
```

- [ ] **Step 2: Run the contract tests to verify the mock fails**

Run: `pnpm --filter @onlooker/api test contract`
Expected: PASS, because Task 1 already serves both answers.

Run: `pnpm --filter @onlooker/web test api-contract`
Expected: FAIL on "session, no token" and "session, unknown", because the mock doesn't know the path.

- [ ] **Step 3: Teach the mock the path**

In `apps/web/src/api/mockApi.ts`, directly above the `// GET /api/sessions is the browser's read...` comment:

```ts
	// GET /api/sessions/:machine_id/:session_id. The store below holds no
	// sessions, for the reason given on the list, so every id is unknown: the
	// same 404 apps/api gives an id it hasn't seen, or someone else's.
	if (
		/^\/api\/sessions\/[^/]+\/[^/]+$/.test(poolPath) &&
		(options.method ?? "GET") === "GET"
	) {
		requireAuth(options);
		throw new AuthApiError(404, "not_found", "No such session");
	}
```

- [ ] **Step 4: Run the contract tests to verify they pass**

Run: `pnpm --filter @onlooker/web test api-contract`
Expected: PASS.

Run: `pnpm --filter @onlooker/api test contract`
Expected: PASS.

- [ ] **Step 5: Commit**

Use `/git-workflow:commit` with `packages/api-contract/src/index.ts` and `apps/web/src/api/mockApi.ts`. Suggested subject: `test(contract): pin the single-session read on both sides`.

---

### Task 3: Web client and paths

**Files:**
- Modify: `apps/web/src/api/sessionsApi.ts`
- Create: `apps/web/src/lib/sessionPath.ts`
- Test: `apps/web/src/__tests__/sessions-api.test.ts`

**Interfaces:**
- Produces:
  - `SESSION_ENDPOINTS.session(machineId: string, sessionId: string): string`
  - `export interface SessionRef { machine_id: string; session_id: string; started_at: string; ended_at: string | null }`
  - `export interface SessionDetail { session: SessionSummary; earlier: SessionRef | null; later: SessionRef | null }`
  - `export function getSession(machineId: string, sessionId: string): Promise<SessionDetail>`
  - `export function sessionPath(machineId: string, sessionId: string): string` in `lib/sessionPath.ts`, the web route.

- [ ] **Step 1: Write the failing tests**

In `apps/web/src/__tests__/sessions-api.test.ts`, change the import to `import { getSession, listSessions } from "../api/sessionsApi";`, add `import { sessionPath } from "../lib/sessionPath";`, and append:

```ts
describe("getSession", () => {
	beforeEach(() => {
		mocks.get.mockReset();
		mocks.get.mockResolvedValue({ session: {}, earlier: null, later: null });
	});

	it("asks for one session by machine and session id", async () => {
		await getSession("m1", "s1");
		expect(mocks.get).toHaveBeenCalledWith("/api/sessions/m1/s1");
	});

	// A session id is whatever the harness minted. Encoding keeps a "/" or "?"
	// in one from reaching a different route.
	it("encodes each segment", async () => {
		await getSession("m/1", "s?1");
		expect(mocks.get).toHaveBeenCalledWith("/api/sessions/m%2F1/s%3F1");
	});
});

describe("sessionPath", () => {
	it("builds the page's route, encoding each segment", () => {
		expect(sessionPath("m1", "s1")).toBe("/sessions/m1/s1");
		expect(sessionPath("m/1", "s 1")).toBe("/sessions/m%2F1/s%201");
	});
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm --filter @onlooker/web test sessions-api`
Expected: FAIL, with `getSession` and `sessionPath` not exported.

- [ ] **Step 3: Implement**

In `apps/web/src/api/sessionsApi.ts`, replace `SESSION_ENDPOINTS` with:

```ts
export const SESSION_ENDPOINTS = {
	sessions: "/api/sessions",
	session: (machineId: string, sessionId: string) =>
		`/api/sessions/${encodeURIComponent(machineId)}/${encodeURIComponent(sessionId)}`,
} as const;
```

After `SessionsPage`:

```ts
/** Enough of a neighboring session to link to it and say when it ran. */
export interface SessionRef {
	machine_id: string;
	session_id: string;
	started_at: string;
	ended_at: string | null;
}

/**
 * One session and the sessions either side of it, in the list's order. Mirrors
 * SessionDetail in apps/api/src/db/session-summaries.ts.
 */
export interface SessionDetail {
	session: SessionSummary;
	earlier: SessionRef | null;
	later: SessionRef | null;
}
```

After `listSessions`:

```ts
/**
 * One of the reader's sessions and its neighbors. Someone else's session, or
 * one that doesn't exist, rejects with AuthApiError status 404.
 */
export function getSession(
	machineId: string,
	sessionId: string,
): Promise<SessionDetail> {
	return apiClient.get<SessionDetail>(
		SESSION_ENDPOINTS.session(machineId, sessionId),
	);
}
```

Create `apps/web/src/lib/sessionPath.ts`:

```ts
/**
 * Where a session's own page lives. Machine and session id together, because
 * session ids are minted per machine and only the pair is unique - the same
 * key SessionsPage gives each row.
 */
export function sessionPath(machineId: string, sessionId: string): string {
	return `/sessions/${encodeURIComponent(machineId)}/${encodeURIComponent(sessionId)}`;
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm --filter @onlooker/web test sessions-api`
Expected: PASS.

- [ ] **Step 5: Commit**

Use `/git-workflow:commit` with `apps/web/src/api/sessionsApi.ts`, `apps/web/src/lib/sessionPath.ts` and `apps/web/src/__tests__/sessions-api.test.ts`. Suggested subject: `feat(web): read one session from the API`.

---

### Task 4: The page's numbers, as pure functions

**Files:**
- Create: `apps/web/src/lib/sessionDetail.ts`
- Test: `apps/web/src/__tests__/session-detail.test.ts`

**Interfaces:**
- Consumes: `pluginTallies` (`lib/pluginActivity.ts`), `durationMsOf` (`lib/sessionRollup.ts`), `SessionSummary` and `ProjectCount` (`api/sessionsApi.ts`).
- Produces:
  - `export type PluginState = "produced" | "idle" | "skipped" | "unclassified" | "failed-only"`
  - `export interface PluginRow { plugin: string; state: PluginState; output: number; failed: number }`
  - `export function pluginRows(countsByType: Record<string, number>): PluginRow[] | null`. Null when the map is empty (synced before ONL-128).
  - `export interface Failure { plugin: string; count: number; output: number }`
  - `export function failuresOf(rows: PluginRow[]): Failure[]`
  - `export interface KindBar { kind: string; count: number; widthPct: number }`
  - `export function kindBars(countsByPrefix: Record<string, number>): KindBar[]`
  - `export interface RepoShare { key: string; machineId: string | null; events: number; sharePct: number }`
  - `export function repoShares(countsByProject: Record<string, ProjectCount>, sessionMachineId: string): RepoShare[]`
  - `export function times(n: number): string` for "once", "twice" or "N times"
  - `export function elapsedMs(session: Pick<SessionSummary, "started_at" | "ended_at">, now: Date): number | null`

- [ ] **Step 1: Write the failing tests**

Create `apps/web/src/__tests__/session-detail.test.ts`. The event types are real ones the dev seed uses, so their roles come from the schema rather than from the test.

```ts
import { describe, expect, it } from "vitest";
import {
	elapsedMs,
	failuresOf,
	kindBars,
	pluginRows,
	repoShares,
	times,
} from "../lib/sessionDetail";

const TYPES = {
	"historian.retrieval.surfaced": 1,
	"historian.embedder.failed": 2,
	"lineage.change.recorded": 6,
	"curator.scan.started": 1,
	"curator.scan.complete": 1,
	"tribunal.gate.skipped": 3,
	"governor.ledger.write_failed": 1,
	"tool.file.read": 18,
};

describe("pluginRows", () => {
	it("is null for a session synced before per-type counts", () => {
		expect(pluginRows({})).toBeNull();
	});

	it("says what each plugin did, most output first, harness left out", () => {
		const rows = pluginRows(TYPES);
		expect(rows).toEqual([
			{ plugin: "lineage", state: "produced", output: 6, failed: 0 },
			{ plugin: "historian", state: "produced", output: 1, failed: 2 },
			{ plugin: "governor", state: "failed-only", output: 0, failed: 1 },
			{ plugin: "curator", state: "idle", output: 0, failed: 0 },
			{ plugin: "tribunal", state: "skipped", output: 0, failed: 0 },
		]);
	});

	it("names a plugin the schema doesn't know", () => {
		expect(pluginRows({ "futureplugin.signal.raised": 2 })).toEqual([
			{ plugin: "futureplugin", state: "unclassified", output: 0, failed: 0 },
		]);
	});
});

describe("failuresOf", () => {
	it("lists failing plugins, most failures first, with their output", () => {
		const rows = pluginRows(TYPES) ?? [];
		expect(failuresOf(rows)).toEqual([
			{ plugin: "historian", count: 2, output: 1 },
			{ plugin: "governor", count: 1, output: 0 },
		]);
	});
});

describe("kindBars", () => {
	it("is largest first, each bar relative to the largest", () => {
		expect(kindBars({ prompt: 6, tool: 112, plugin: 31 })).toEqual([
			{ kind: "tool", count: 112, widthPct: 100 },
			{ kind: "plugin", count: 31, widthPct: 28 },
			{ kind: "prompt", count: 6, widthPct: 5 },
		]);
	});

	// A bar too short to see would read as a missing bar.
	it("never draws a bar under 1%", () => {
		expect(kindBars({ tool: 1000, session: 1 })[1].widthPct).toBe(1);
	});

	it("is empty for no events", () => {
		expect(kindBars({})).toEqual([]);
	});
});

describe("repoShares", () => {
	it("gives each repository its share of the session's attributed events", () => {
		expect(
			repoShares(
				{
					aaaaaaaaaaaa: { basis: "remote", event_count: 41 },
					bbbbbbbbbbbb: { basis: "root", event_count: 6 },
				},
				"m1",
			),
		).toEqual([
			{ key: "aaaaaaaaaaaa", machineId: null, events: 41, sharePct: 87 },
			{ key: "bbbbbbbbbbbb", machineId: "m1", events: 6, sharePct: 13 },
		]);
	});

	it("is empty when the session carried no key", () => {
		expect(repoShares({}, "m1")).toEqual([]);
	});
});

describe("times", () => {
	it("says once, twice, then a number", () => {
		expect(times(1)).toBe("once");
		expect(times(2)).toBe("twice");
		expect(times(11)).toBe("11 times");
	});
});

describe("elapsedMs", () => {
	const now = new Date("2026-09-17T12:30:00.000Z");

	it("is the session's length once it has ended", () => {
		expect(
			elapsedMs(
				{
					started_at: "2026-09-17T12:00:00.000Z",
					ended_at: "2026-09-17T12:38:00.000Z",
				},
				now,
			),
		).toBe(38 * 60_000);
	});

	it("counts to now while it is running", () => {
		expect(
			elapsedMs({ started_at: "2026-09-17T12:00:00.000Z", ended_at: null }, now),
		).toBe(30 * 60_000);
	});

	// Clocks disagree. A start in the future has no honest length.
	it("is null for a start after now", () => {
		expect(
			elapsedMs({ started_at: "2026-09-17T13:00:00.000Z", ended_at: null }, now),
		).toBeNull();
	});
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm --filter @onlooker/web test session-detail`
Expected: FAIL, because `../lib/sessionDetail` doesn't exist.

- [ ] **Step 3: Implement**

Create `apps/web/src/lib/sessionDetail.ts`:

```ts
import type { ProjectCount, SessionSummary } from "../api/sessionsApi";
import { pluginTallies } from "./pluginActivity";
import { durationMsOf } from "./sessionRollup";

// The numbers on one session's page (ONL-317), kept apart from the page so
// each can be tested without rendering it. Plugin roles come from
// pluginTallies, the same source the Sessions row uses, so the page and the
// row can't disagree about what a plugin did.

/**
 * What a plugin did, said once. Output is the strongest statement, then a
 * skip, then a run that found nothing. `failed-only` is a plugin whose every
 * event was a failure, so the row says only that it failed.
 */
export type PluginState =
	| "produced"
	| "idle"
	| "skipped"
	| "unclassified"
	| "failed-only";

export interface PluginRow {
	plugin: string;
	state: PluginState;
	output: number;
	failed: number;
}

/**
 * One row per plugin, most output first, then most failures, then by name.
 * Null when the session carried no per-type counts - a CLI older than 2.12.0
 * (ONL-128) - so the page can say so rather than claim nothing ran.
 */
export function pluginRows(
	countsByType: Record<string, number>,
): PluginRow[] | null {
	if (Object.keys(countsByType).length === 0) return null;
	return [...pluginTallies(countsByType).entries()]
		.map(([plugin, t]) => {
			const state: PluginState =
				t.output > 0
					? "produced"
					: t.skipped > 0
						? "skipped"
						: t.lifecycle > 0
							? "idle"
							: t.unknown > 0
								? "unclassified"
								: "failed-only";
			return { plugin, state, output: t.output, failed: t.failed };
		})
		.sort(
			(a, b) =>
				b.output - a.output ||
				b.failed - a.failed ||
				a.plugin.localeCompare(b.plugin),
		);
}

export interface Failure {
	plugin: string;
	count: number;
	/** Output the same plugin produced in this session, beside its failures. */
	output: number;
}

/** The plugins that failed, most failures first. */
export function failuresOf(rows: PluginRow[]): Failure[] {
	return rows
		.filter((row) => row.failed > 0)
		.map((row) => ({ plugin: row.plugin, count: row.failed, output: row.output }))
		.sort((a, b) => b.count - a.count || a.plugin.localeCompare(b.plugin));
}

export interface KindBar {
	kind: string;
	count: number;
	/** Relative to the largest kind, so the largest is always 100. */
	widthPct: number;
}

/** One bar per event-name prefix, largest first. */
export function kindBars(countsByPrefix: Record<string, number>): KindBar[] {
	const entries = Object.entries(countsByPrefix).filter(([, n]) => n > 0);
	const max = Math.max(0, ...entries.map(([, n]) => n));
	if (max === 0) return [];
	return entries
		.sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
		.map(([kind, count]) => ({
			kind,
			count,
			widthPct: Math.max(1, Math.round((count / max) * 100)),
		}));
}

export interface RepoShare {
	key: string;
	/** Null for a remote key; the session's machine for a root key. */
	machineId: string | null;
	events: number;
	/** Of the events this session attributed to any repository. */
	sharePct: number;
}

/**
 * Each repository's share, largest first. The denominator is the events the
 * session attributed to a repository, not every event, so the shares add up
 * to 100. A root key hashes a local path, so it carries the session's machine
 * to find its project page, as projectPath expects.
 */
export function repoShares(
	countsByProject: Record<string, ProjectCount>,
	sessionMachineId: string,
): RepoShare[] {
	const entries = Object.entries(countsByProject);
	const total = entries.reduce((sum, [, c]) => sum + c.event_count, 0);
	if (total === 0) return [];
	return entries
		.sort(([a, x], [b, y]) => y.event_count - x.event_count || a.localeCompare(b))
		.map(([key, count]) => ({
			key,
			machineId: count.basis === "root" ? sessionMachineId : null,
			events: count.event_count,
			sharePct: Math.round((count.event_count / total) * 100),
		}));
}

/** "once", "twice", "11 times". */
export function times(n: number): string {
	if (n === 1) return "once";
	if (n === 2) return "twice";
	return `${n.toLocaleString()} times`;
}

/**
 * How long the session ran, or has been running. Null when the timestamps
 * can't give an honest answer, the rule durationMsOf already follows.
 */
export function elapsedMs(
	session: Pick<SessionSummary, "started_at" | "ended_at">,
	now: Date,
): number | null {
	if (session.ended_at) return durationMsOf(session);
	const ms = now.getTime() - new Date(session.started_at).getTime();
	return Number.isFinite(ms) && ms >= 0 ? ms : null;
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm --filter @onlooker/web test session-detail`
Expected: PASS. If the `pluginRows` order test fails on a role, run `pluginTallies` on `TYPES` in the test to see the schema's roles, and correct the **test's expectation**, not the role. The schema is the source of truth for roles.

- [ ] **Step 5: Commit**

Use `/git-workflow:commit` with `apps/web/src/lib/sessionDetail.ts` and `apps/web/src/__tests__/session-detail.test.ts`. Suggested subject: `feat(web): work out a session page's numbers`.

---

### Task 5: The session detail page and its route

**Files:**
- Create: `apps/web/src/pages/SessionDetailPage.tsx`
- Modify: `apps/web/src/App.tsx` (import, plus a route after `/sessions`, ~line 268)
- Test: `apps/web/src/__tests__/session-detail-page.test.tsx`

**Interfaces:**
- Consumes: `getSession`, `SessionDetail` and `SessionRef` (Task 3); `sessionPath` (Task 3); everything from `lib/sessionDetail.ts` (Task 4); `listMachines` (`api/machinesApi`); `listLabels` and `labelIdentity` (`api/labelsApi`); `projectPath` (`lib/projectPath`); `RepositoryName` (`components/ProjectName`); `Lead`, `LeadValue`, `Panel`, `Caption`, `EmptyState` and `Loading` (`components/ui`); `StatBand` (`components/StatBand`); `PALETTE` (`components/palette`); `formatDurationMs` and `plural` (`lib/sessionRollup`); `describeError` (`lib/apiErrors`); `AuthApiError` (`@onlooker/auth-react`).
- Produces: default export `SessionDetailPage`, routed at `/sessions/:machineId/:sessionId`. Test ids: `session-headline`, `session-header`, `session-plugins`, `session-kinds`, `session-repos`, `session-worth-a-look`, `session-earlier`, `session-later`.

- [ ] **Step 1: Write the failing tests**

Create `apps/web/src/__tests__/session-detail-page.test.tsx`:

```tsx
import { AuthApiError } from "@onlooker/auth-react";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	getSession: vi.fn(),
	listMachines: vi.fn(),
	listLabels: vi.fn(),
}));

vi.mock("../api/sessionsApi", () => ({ getSession: mocks.getSession }));
vi.mock("../api/machinesApi", () => ({
	MACHINE_ENDPOINTS: { machines: "/api/machines" },
	listMachines: mocks.listMachines,
}));
vi.mock("../api/labelsApi", async () => {
	const actual =
		await vi.importActual<typeof import("../api/labelsApi")>(
			"../api/labelsApi",
		);
	return { ...actual, listLabels: mocks.listLabels };
});

const { default: SessionDetailPage } = await import(
	"../pages/SessionDetailPage"
);

const LAPTOP = {
	id: "m1",
	name: "work laptop",
	created_at: "2026-08-01T10:00:00.000Z",
	last_used_at: "2026-08-20T09:30:00.000Z",
	revoked_at: null,
	removed_at: null,
};

function session(overrides: Record<string, unknown> = {}) {
	return {
		machine_id: "m1",
		session_id: "s1",
		started_at: "2026-08-20T09:00:00.000Z",
		ended_at: "2026-08-20T09:38:00.000Z",
		event_count: 152,
		prompts: 6,
		compactions: 1,
		subordinate: false,
		plugins: ["historian", "lineage"],
		counts_by_prefix: { tool: 112, historian: 3, lineage: 6, session: 3 },
		counts_by_type: {
			"historian.retrieval.surfaced": 1,
			"historian.embedder.failed": 2,
			"lineage.change.recorded": 6,
			"tool.file.read": 112,
		},
		counts_by_project: {
			aaaaaaaaaaaa: { basis: "remote", event_count: 41 },
			bbbbbbbbbbbb: { basis: "root", event_count: 6 },
		},
		...overrides,
	};
}

const EARLIER = {
	machine_id: "m1",
	session_id: "s0",
	started_at: "2026-08-19T11:20:00.000Z",
	ended_at: "2026-08-19T12:32:00.000Z",
};

function renderAt(path = "/sessions/m1/s1") {
	return render(
		<MemoryRouter initialEntries={[path]}>
			<Routes>
				<Route
					path="/sessions/:machineId/:sessionId"
					element={<SessionDetailPage />}
				/>
			</Routes>
		</MemoryRouter>,
	);
}

beforeEach(() => {
	for (const mock of Object.values(mocks)) mock.mockReset();
	mocks.listMachines.mockResolvedValue({ machines: [LAPTOP] });
	mocks.listLabels.mockResolvedValue(new Map());
	mocks.getSession.mockResolvedValue({
		session: session(),
		earlier: EARLIER,
		later: null,
	});
});

describe("SessionDetailPage", () => {
	it("asks for the session in the route", async () => {
		renderAt("/sessions/m1/s1");
		await screen.findByTestId("session-headline");
		expect(mocks.getSession).toHaveBeenCalledWith("m1", "s1");
	});

	it("opens with what the session did", async () => {
		renderAt();
		const lead = await screen.findByTestId("session-headline");
		expect(lead.textContent).toBe(
			"This session ran 38m and took 6 prompts. Plugins produced output 7 times, and historian failed twice.",
		);
	});

	it("names the machine and marks a spawned session", async () => {
		mocks.getSession.mockResolvedValue({
			session: session({ subordinate: true }),
			earlier: null,
			later: null,
		});
		renderAt();
		const header = await screen.findByTestId("session-header");
		expect(header.textContent).toContain("work laptop");
		expect(header.textContent).toContain("Spawned");
	});

	it("says a running session has been running", async () => {
		mocks.getSession.mockResolvedValue({
			session: session({ ended_at: null }),
			earlier: null,
			later: null,
		});
		renderAt();
		const lead = await screen.findByTestId("session-headline");
		expect(lead.textContent).toMatch(/^This session has been running /);
	});

	it("leaves out the output and failure clauses when there are none", async () => {
		mocks.getSession.mockResolvedValue({
			session: session({ counts_by_type: { "tool.file.read": 9 } }),
			earlier: null,
			later: null,
		});
		renderAt();
		const lead = await screen.findByTestId("session-headline");
		expect(lead.textContent).toBe("This session ran 38m and took 6 prompts.");
		expect(screen.queryByTestId("session-worth-a-look")).toBeNull();
	});

	it("counts plugins when more than one failed", async () => {
		mocks.getSession.mockResolvedValue({
			session: session({
				counts_by_type: {
					"historian.embedder.failed": 2,
					"governor.ledger.write_failed": 1,
				},
			}),
			earlier: null,
			later: null,
		});
		renderAt();
		const lead = await screen.findByTestId("session-headline");
		expect(lead.textContent).toContain("2 plugins failed");
		const worth = await screen.findByTestId("session-worth-a-look");
		expect(worth.textContent).toContain("historian failed twice");
		expect(worth.textContent).toContain("governor failed once");
	});

	it("lists what each plugin did", async () => {
		renderAt();
		const plugins = await screen.findByTestId("session-plugins");
		expect(plugins.textContent).toContain("lineage");
		expect(plugins.textContent).toContain("Produced output");
		expect(plugins.textContent).toContain("Failed 2×");
	});

	it("says when a session was synced before plugin activity was recorded", async () => {
		mocks.getSession.mockResolvedValue({
			session: session({ counts_by_type: {} }),
			earlier: null,
			later: null,
		});
		renderAt();
		const plugins = await screen.findByTestId("session-plugins");
		expect(plugins.textContent).toContain(
			"This session was synced before plugin activity was recorded",
		);
	});

	it("draws events by kind", async () => {
		renderAt();
		const kinds = await screen.findByTestId("session-kinds");
		expect(kinds.textContent).toContain("tool");
		expect(kinds.textContent).toContain("112");
	});

	it("links each repository to its project page with its share", async () => {
		renderAt();
		const repos = await screen.findByTestId("session-repos");
		expect(repos.textContent).toContain("87%");
		const links = repos.querySelectorAll("a");
		expect(links[0].getAttribute("href")).toBe("/projects/aaaaaaaaaaaa");
		expect(links[1].getAttribute("href")).toBe(
			"/projects/bbbbbbbbbbbb?machine=m1",
		);
	});

	it("hides Repositories when the session carried no key", async () => {
		mocks.getSession.mockResolvedValue({
			session: session({ counts_by_project: {} }),
			earlier: null,
			later: null,
		});
		renderAt();
		await screen.findByTestId("session-headline");
		expect(screen.queryByTestId("session-repos")).toBeNull();
	});

	it("links to the earlier session and draws no later one", async () => {
		renderAt();
		const earlier = await screen.findByTestId("session-earlier");
		expect(earlier.getAttribute("href")).toBe("/sessions/m1/s0");
		expect(earlier.textContent).toContain("1h 12m");
		expect(screen.queryByTestId("session-later")).toBeNull();
	});

	it("says a session it can't find isn't in the feed", async () => {
		mocks.getSession.mockRejectedValue(
			new AuthApiError(404, "not_found", "No such session"),
		);
		renderAt();
		expect(
			await screen.findByText("This session isn't in your feed."),
		).toBeTruthy();
	});

	it("says a failed read failed, rather than drawing an empty page", async () => {
		mocks.getSession.mockRejectedValue(new Error("network down"));
		renderAt();
		expect(await screen.findByRole("alert")).toBeTruthy();
		expect(screen.queryByTestId("session-headline")).toBeNull();
	});

	it("still renders when the machines read fails", async () => {
		mocks.listMachines.mockRejectedValue(new Error("nope"));
		renderAt();
		const header = await screen.findByTestId("session-header");
		expect(header.textContent).toContain("one machine");
	});
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm --filter @onlooker/web test session-detail-page`
Expected: FAIL, because `../pages/SessionDetailPage` doesn't exist.

- [ ] **Step 3: Implement the page**

Create `apps/web/src/pages/SessionDetailPage.tsx`:

```tsx
import { AuthApiError } from "@onlooker/auth-react";
import { type ReactNode, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { type LabelMap, labelIdentity, listLabels } from "../api/labelsApi";
import { listMachines, type Machine } from "../api/machinesApi";
import {
	getSession,
	type SessionDetail,
	type SessionRef,
} from "../api/sessionsApi";
import { RepositoryName } from "../components/ProjectName";
import { PALETTE } from "../components/palette";
import StatBand from "../components/StatBand";
import {
	Caption,
	EmptyState,
	Lead,
	LeadValue,
	Loading,
	Panel,
} from "../components/ui";
import { describeError } from "../lib/apiErrors";
import { projectPath } from "../lib/projectPath";
import {
	elapsedMs,
	failuresOf,
	kindBars,
	type PluginRow,
	pluginRows,
	repoShares,
	times,
} from "../lib/sessionDetail";
import { sessionPath } from "../lib/sessionPath";
import { durationMsOf, formatDurationMs, plural } from "../lib/sessionRollup";

// One session, on its own page (ONL-317). Reached from a Sessions row's time.
// Everything here comes from the one session summary the API stores; nothing
// is read across sessions.

type Read =
	| { kind: "pending" }
	| { kind: "ready"; detail: SessionDetail }
	| { kind: "missing" }
	| { kind: "failed"; message: string };

const MONO = {
	fontFamily: "var(--font-data)",
	fontSize: "var(--text-data-md)",
	letterSpacing: "1px",
	textTransform: "uppercase",
	color: PALETTE.muted,
} as const;

const ROW = {
	display: "flex",
	flexWrap: "wrap",
	alignItems: "baseline",
	gap: "var(--space-1) var(--space-4)",
	padding: "var(--space-3) 0",
	borderBottom: `2px solid ${PALETTE.border}`,
} as const;

function headerWhen(iso: string): string {
	const at = new Date(iso);
	const day = at.toLocaleDateString(undefined, {
		weekday: "long",
		day: "numeric",
		month: "long",
	});
	const time = at.toLocaleTimeString(undefined, {
		hour: "numeric",
		minute: "2-digit",
	});
	return `${day} · ${time}`;
}

function neighborLabel(ref: SessionRef): string {
	const at = new Date(ref.started_at);
	const day = at.toLocaleDateString(undefined, {
		weekday: "long",
		day: "numeric",
		month: "short",
	});
	const time = at.toLocaleTimeString(undefined, {
		hour: "numeric",
		minute: "2-digit",
	});
	const ms = durationMsOf(ref);
	const length = ref.ended_at === null ? "running" : formatDurationMs(ms ?? -1);
	return length ? `${day}, ${time} · ${length}` : `${day}, ${time}`;
}

function PluginLine({ row }: { row: PluginRow }) {
	const said: Record<PluginRow["state"], string> = {
		produced: "Produced output",
		idle: "Ran without output",
		skipped: "Skipped",
		unclassified: "Not recognized by this version of Onlooker",
		"failed-only": "",
	};
	return (
		<div style={ROW}>
			<span style={{ fontWeight: 700, color: "var(--ink-hi)" }}>
				{row.plugin}
			</span>
			{said[row.state] ? (
				<span style={{ color: PALETTE.muted }}>{said[row.state]}</span>
			) : null}
			{row.output > 0 ? (
				<span style={{ fontVariantNumeric: "tabular-nums" }}>
					{row.output.toLocaleString()}
				</span>
			) : null}
			{row.failed > 0 ? (
				<span style={{ marginLeft: "auto", color: PALETTE.danger }}>
					{/* The word "Failed" carries it for a screen reader. */}
					<span aria-hidden="true">✕ </span>
					{`Failed ${row.failed}×`}
				</span>
			) : null}
		</div>
	);
}

export default function SessionDetailPage() {
	const { machineId = "", sessionId = "" } = useParams();
	const [read, setRead] = useState<Read>({ kind: "pending" });
	// Both deliberately quiet on failure: a missing machine name or repository
	// label costs the page a word, not the page.
	const [machines, setMachines] = useState<Machine[] | null>(null);
	const [labels, setLabels] = useState<LabelMap>(new Map());

	useEffect(() => {
		let active = true;
		setRead({ kind: "pending" });
		getSession(machineId, sessionId)
			.then((detail) => {
				if (active) setRead({ kind: "ready", detail });
			})
			.catch((error: unknown) => {
				if (!active) return;
				if (error instanceof AuthApiError && error.status === 404) {
					setRead({ kind: "missing" });
				} else {
					setRead({
						kind: "failed",
						message: describeError(error, "That session could not be read."),
					});
				}
			});
		return () => {
			active = false;
		};
	}, [machineId, sessionId]);

	useEffect(() => {
		let active = true;
		listMachines()
			.then(({ machines: loaded }) => {
				if (active) setMachines(loaded);
			})
			.catch(() => {});
		listLabels()
			.then((loaded) => {
				if (active) setLabels(loaded);
			})
			.catch(() => {});
		return () => {
			active = false;
		};
	}, []);

	return (
		<main
			style={{
				maxWidth: "1100px",
				margin: "0 auto",
				padding: "var(--space-5) var(--space-5) 0",
			}}
		>
			<h1 style={{ margin: "0 0 var(--space-1)", fontSize: "1.25rem" }}>
				Sessions
			</h1>
			<p style={{ margin: "0 0 var(--space-5)" }}>
				<Link to="/sessions" style={{ color: PALETTE.accent }}>
					← All sessions
				</Link>
			</p>
			{read.kind === "pending" ? (
				<Loading label="Reading this session…" />
			) : read.kind === "missing" ? (
				<EmptyState
					title="This session isn't in your feed."
					action={<Link to="/sessions">Back to Sessions</Link>}
				>
					It may belong to another account, or it was removed after 180 days.
				</EmptyState>
			) : read.kind === "failed" ? (
				<p role="alert" style={{ color: PALETTE.danger }}>
					{read.message}
				</p>
			) : (
				<Detail
					detail={read.detail}
					machineName={
						machines?.find((m) => m.id === read.detail.session.machine_id)
							?.name ?? null
					}
					labels={labels}
				/>
			)}
		</main>
	);
}

function Detail({
	detail,
	machineName,
	labels,
}: {
	detail: SessionDetail;
	machineName: string | null;
	labels: LabelMap;
}) {
	const { session, earlier, later } = detail;
	const running = session.ended_at === null;
	const ms = elapsedMs(session, new Date());
	const length = ms === null ? null : formatDurationMs(ms);
	const rows = pluginRows(session.counts_by_type);
	const failures = rows ? failuresOf(rows) : [];
	const output = (rows ?? []).reduce((sum, row) => sum + row.output, 0);
	const failedCount = failures.reduce((sum, f) => sum + f.count, 0);
	const bars = kindBars(session.counts_by_prefix);
	const repos = repoShares(session.counts_by_project, session.machine_id);

	const clauses: ReactNode[] = [];
	if (output > 0) {
		clauses.push(
			<span key="output">
				Plugins produced output <LeadValue>{times(output)}</LeadValue>
			</span>,
		);
	}
	if (failures.length === 1) {
		clauses.push(
			<span key="failed">
				<strong style={{ color: PALETTE.danger }}>
					{`${failures[0].plugin} failed ${times(failures[0].count)}`}
				</strong>
			</span>,
		);
	} else if (failures.length > 1) {
		clauses.push(
			<span key="failed">
				<strong style={{ color: PALETTE.danger }}>
					{`${failures.length} plugins failed`}
				</strong>
			</span>,
		);
	}

	return (
		<>
			<p data-testid="session-header" style={{ ...MONO, margin: "0 0 var(--space-2)" }}>
				{`${headerWhen(session.started_at)} · ${machineName ?? "one machine"}`}
				{session.subordinate === true ? (
					<span title="Started by another session or a script">
						{" · Spawned"}
					</span>
				) : null}
			</p>

			<Lead testId="session-headline">
				{running ? "This session has been running " : "This session ran "}
				<LeadValue>{length || "an unknown time"}</LeadValue>
				{" and took "}
				<LeadValue>{plural(session.prompts, "prompt")}</LeadValue>
				{"."}
				{clauses.length > 0 ? " " : null}
				{clauses.length === 2 ? (
					<>
						{clauses[0]}
						{", and "}
						{clauses[1]}
					</>
				) : (
					clauses[0]
				)}
				{clauses.length > 0 ? "." : null}
			</Lead>

			<div style={{ marginBottom: "var(--space-7)" }}>
				<StatBand
					label="This session in numbers"
					stats={[
						{ value: length || "–", label: running ? "so far" : "long" },
						{ value: session.prompts.toLocaleString(), label: "prompts" },
						{
							value: session.compactions.toLocaleString(),
							label: session.compactions === 1 ? "compaction" : "compactions",
						},
						{
							value: failedCount.toLocaleString(),
							label: "plugin failures",
							danger: failedCount > 0,
						},
					]}
				/>
			</div>

			{failures.length > 0 ? (
				<div data-testid="session-worth-a-look" style={{ marginBottom: "var(--space-7)" }}>
					<Panel title="Worth a look" open>
						{failures.map((f) => (
							<p key={f.plugin} style={{ ...ROW, margin: 0 }}>
								<span>
									<strong style={{ color: "var(--ink-hi)" }}>
										{`${f.plugin} failed ${times(f.count)}`}
									</strong>
									{" in this session. "}
									{f.output > 0
										? `It produced output ${times(f.output)} as well.`
										: "It produced no output."}
								</span>
							</p>
						))}
					</Panel>
				</div>
			) : null}

			<div
				style={{
					display: "grid",
					gridTemplateColumns: "repeat(auto-fit, minmax(min(420px, 100%), 1fr))",
					gap: "var(--space-7)",
					marginBottom: "var(--space-7)",
				}}
			>
				<div data-testid="session-plugins">
					<Panel title="Plugins" icon="plugins" open>
						{rows === null ? (
							<Caption>
								This session was synced before plugin activity was recorded.
							</Caption>
						) : (
							<>
								<Caption>What each plugin did in this session, most active first.</Caption>
								{rows.map((row) => (
									<PluginLine key={row.plugin} row={row} />
								))}
							</>
						)}
					</Panel>
				</div>

				<div data-testid="session-kinds">
					<Panel title="Events by kind" icon="sessions" open>
						<Caption>
							What the session reported, by the first part of each event's name.
						</Caption>
						{bars.map((bar) => (
							<div key={bar.kind} style={{ marginBottom: "var(--space-3)" }}>
								<div
									style={{
										display: "flex",
										justifyContent: "space-between",
										marginBottom: "var(--space-1)",
									}}
								>
									<span style={{ fontWeight: 700, color: "var(--ink-hi)" }}>
										{bar.kind}
									</span>
									<span style={{ fontVariantNumeric: "tabular-nums" }}>
										{bar.count.toLocaleString()}
									</span>
								</div>
								<div
									aria-hidden="true"
									style={{
										height: "12px",
										width: `${bar.widthPct}%`,
										background: PALETTE.accent,
									}}
								/>
							</div>
						))}
					</Panel>
				</div>
			</div>

			{repos.length > 0 ? (
				<div data-testid="session-repos" style={{ marginBottom: "var(--space-7)" }}>
					<Panel title="Repositories" icon="projects" open>
						<Caption>
							Where the events happened. A name is yours; a key stands in until
							you give it one.
						</Caption>
						{repos.map((repo) => (
							<div key={`${repo.machineId ?? ""}:${repo.key}`} style={ROW}>
								<RepositoryName
									project={{ key: repo.key, machineId: repo.machineId }}
									name={labels.get(labelIdentity(repo.key, repo.machineId)) ?? null}
									href={projectPath(repo.key, repo.machineId)}
								/>
								<span style={{ color: PALETTE.muted }}>{`${repo.sharePct}%`}</span>
								<span style={{ marginLeft: "auto", fontVariantNumeric: "tabular-nums" }}>
									{plural(repo.events, "event")}
								</span>
							</div>
						))}
					</Panel>
				</div>
			) : null}

			<nav
				aria-label="Other sessions"
				style={{
					display: "flex",
					flexWrap: "wrap",
					justifyContent: "space-between",
					gap: "var(--space-4)",
					padding: "var(--space-4) 0",
					borderTop: `2px solid ${PALETTE.border}`,
				}}
			>
				{earlier ? (
					<Link
						data-testid="session-earlier"
						to={sessionPath(earlier.machine_id, earlier.session_id)}
						style={{ display: "flex", flexDirection: "column", color: PALETTE.accent }}
					>
						<span style={MONO}>← Earlier</span>
						<span>{neighborLabel(earlier)}</span>
					</Link>
				) : (
					<span />
				)}
				{later ? (
					<Link
						data-testid="session-later"
						to={sessionPath(later.machine_id, later.session_id)}
						style={{
							display: "flex",
							flexDirection: "column",
							alignItems: "flex-end",
							color: PALETTE.accent,
						}}
					>
						<span style={MONO}>Later →</span>
						<span>{neighborLabel(later)}</span>
					</Link>
				) : null}
			</nav>
		</>
	);
}
```

Before finishing this step, check three names against the code and adjust the page, not the test:
- the `Panel` `icon` values (`"plugins"`, `"sessions"`, `"projects"`) against `IconName` in `components/ui.tsx`, or the icon list it imports
- the spacing tokens (`--space-1` through `--space-7`) against the stylesheet `main.tsx` loads
- `EmptyState`'s `action` prop type

Use what exists. If `--space-7` isn't defined, use the largest step that is.

- [ ] **Step 4: Add the route**

In `apps/web/src/App.tsx`, import `SessionDetailPage from "./pages/SessionDetailPage";` in alphabetical order with the other pages, and add directly after the `/sessions` route:

```tsx
						<Route
							path="/sessions/:machineId/:sessionId"
							element={
								<Protected>
									<SessionDetailPage />
								</Protected>
							}
						/>
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `pnpm --filter @onlooker/web test session-detail-page`
Expected: PASS.

A note on "opens with what the session did": the fixture's types give lineage 6 and historian 1 output, so 7 in total, and historian 2 failures. If the sentence differs, compare it with `pluginRows` for those types, the same check as Task 4 Step 4. Correct the test's numbers to what the schema's roles give.

Then: `pnpm --filter @onlooker/web typecheck`
Expected: no errors.

- [ ] **Step 6: Commit**

Use `/git-workflow:commit` with `apps/web/src/pages/SessionDetailPage.tsx`, `apps/web/src/App.tsx` and `apps/web/src/__tests__/session-detail-page.test.tsx`. Suggested subject: `feat(web): give each session a page of its own`.

---

### Task 6: Sessions rows link to their page

**Files:**
- Modify: `apps/web/src/components/SessionRow.tsx` (props ~line 154, time span ~line 232)
- Modify: `apps/web/src/pages/SessionsPage.tsx` (the `<SessionRow` call, ~line 549)
- Test: `apps/web/src/__tests__/sessions-page.test.tsx`

**Interfaces:**
- Consumes: `sessionPath` (Task 3).
- Produces: `SessionRow` takes `href: string`, and its time label is a `Link` to it.

- [ ] **Step 1: Write the failing test**

In `apps/web/src/__tests__/sessions-page.test.tsx`, add inside `describe("/sessions with a session logged", ...)`, after "names the machine a session came from". `ONE_SESSION`, `ONE_MACHINE` and `renderAppAt` are the file's own. `ONE_SESSION`'s one row is `machine_id: "m1"`, `session_id: "s1"`, started 10:00.

```tsx
	it("links each row's time to the session's page", async () => {
		mocks.listSessions.mockResolvedValue(ONE_SESSION);
		mocks.listMachines.mockResolvedValue(ONE_MACHINE);
		renderAppAt("/sessions");

		const [row] = await screen.findAllByTestId("session-row");
		const links = row.querySelectorAll("a");
		// One link, so the row's other text isn't swallowed into a link name.
		expect(links).toHaveLength(1);
		expect(links[0].getAttribute("href")).toBe("/sessions/m1/s1");
	});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm --filter @onlooker/web test sessions-page`
Expected: the new test FAILS, because the row has no `a`.

- [ ] **Step 3: Implement**

In `SessionRow.tsx`, import `Link` from `react-router-dom`, add `href` to the destructured props and the props type:

```tsx
	/** The session's own page. The time links there (ONL-317). */
	href: string;
```

and change the time `<span>` to a `Link`, keeping its style:

```tsx
				<Link
					to={href}
					style={{
						flex: "none",
						fontSize: "1.05rem",
						fontWeight: 700,
						color: "var(--ink-hi)",
					}}
				>
					{time}
				</Link>
```

In `SessionsPage.tsx`, import `sessionPath` from `../lib/sessionPath` and pass, beside `time=`:

```tsx
								href={sessionPath(session.machine_id, session.session_id)}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm --filter @onlooker/web test sessions-page`
Expected: PASS.

Then run every suite that renders a row: `pnpm --filter @onlooker/web test spawned-sessions` and `pnpm --filter @onlooker/web test session-unreachable`.
Expected: PASS. They already wrap in `MemoryRouter`, so a `Link` renders.

- [ ] **Step 5: Commit**

Use `/git-workflow:commit` with `apps/web/src/components/SessionRow.tsx`, `apps/web/src/pages/SessionsPage.tsx` and `apps/web/src/__tests__/sessions-page.test.tsx`. Suggested subject: `feat(web): open a session from its row`.

---

### Task 7: The dev seed has a spawned session

**Files:**
- Modify: `apps/api/scripts/seed-dev/fixtures.ts` (`SessionBody` ~line 295, `SessionRow` ~line 392, one row in `SESSION_ROWS`, `sessions()` ~line 478)
- Test: `apps/api/scripts/seed-dev/fixtures.test.ts`

**Interfaces:**
- Produces: `SessionBody.subordinate?: boolean`, and exactly one seeded session with `subordinate: true`.

- [ ] **Step 1: Write the failing test**

In `fixtures.test.ts`, inside `describe("seed sessions", ...)`, after "leaves exactly one session running":

```ts
	// So a spawned session's page and the Sessions row's tag are reachable in
	// local dev (ONL-317, ONL-305).
	it("marks exactly one session as spawned", () => {
		expect(all.filter((s) => s.body.subordinate === true)).toHaveLength(1);
	});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm --filter @onlooker/api test fixtures`
Expected: FAIL, with 0 instead of 1.

- [ ] **Step 3: Implement**

In `SessionBody`, after `compactions: number;`:

```ts
	/** True when another session or a script started this one (ONL-221). */
	subordinate?: boolean;
```

Change the `SessionRow` comment and type to take an optional seventh element:

```ts
/** [machine, days ago, hours back, minutes long (null: running), profile, projects, spawned?] */
type SessionRow = [
	string,
	number,
	number,
	number | null,
	keyof typeof PROFILES,
	[string, "remote" | "root", number][],
	spawned?: true,
];
```

Mark one recent finished row as spawned by appending `true`. Use the `["seed-desktop", 1, 9, 15, "skipped", [[P.unnamed, "remote", 27]]]` row, a short skipped run, which is what a script-started session usually looks like:

```ts
	["seed-desktop", 1, 9, 15, "skipped", [[P.unnamed, "remote", 27]], true],
```

In `sessions()`, destructure the seventh element and set it:

```ts
		([machine, days, hours, minutes, profileName, projects, spawned], index) => {
```

and after `if (profile.types) body.counts_by_type = profile.types;`:

```ts
			if (spawned) body.subordinate = true;
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm --filter @onlooker/api test fixtures`
Expected: PASS.

Then `pnpm --filter @onlooker/api test seed`.
Expected: PASS. The seed posts `body` as-is, and the API already accepts `subordinate`.

- [ ] **Step 5: Commit**

Use `/git-workflow:commit` with `apps/api/scripts/seed-dev/fixtures.ts` and `apps/api/scripts/seed-dev/fixtures.test.ts`. Suggested subject: `chore(dev): seed a spawned session`.

---

### Task 8: Check the whole change

**Files:** none changed unless a check fails.

- [ ] **Step 1: Run the full suites and type checks**

Run: `pnpm --filter @onlooker/api test`, `pnpm --filter @onlooker/web test`, `pnpm typecheck`
Expected: all PASS.

- [ ] **Step 2: See it in the browser**

Start the local stack with the dev seed (see `docs/development.md` for the one-command seed). Open `/sessions`, click a row's time, and confirm:
- every section renders
- Earlier / Later step through the list's order and stop at both ends
- the spawned session shows "Spawned"
- the running session says "has been running"
- the old-CLI session shows the synced-before message
- a made-up id, `/sessions/x/y`, shows "This session isn't in your feed."
- at 390px width, nothing scrolls sideways

- [ ] **Step 3: Note what's left in Linear**

In ONL-317, under Agent notes, record the two follow-ups: the cross-session failure note and the parent-session link.
