import { env } from "cloudflare:workers";
import type { D1Database } from "@cloudflare/workers-types";
import type { TLesson } from "@onlooker-community/lesson-contract";
import { beforeEach, describe, expect, it } from "vitest";
import { createLessonsWithFeed } from "../db/lessons.js";
import { createMachineToken } from "../db/machine-tokens.js";
import { addMembership, removeMembership, setMemberRole } from "../db/orgs.js";
import { getUserById } from "../db/queries.js";
import { putSessionSummaries } from "../db/session-summaries.js";
import { lesson, resetLessonCounter } from "../test-support/lessons.js";
import {
	afterWrite,
	call,
	resetOrgTables,
	type SignedUpUser,
	signup,
} from "../test-support/orgs.js";
import { ApiError, type WorkerEnv } from "../types";
import { handleDeleteAccount } from "./account.js";

// DELETE /auth/account used to be unconditional, and org_memberships cascades
// from users, so the sole owner of an org could delete their account and leave
// it with zero owners. Every owner route requires an owner to already exist -
// including the lesson retract added by ONL-141 - so that org could never be
// administered or moderated from the inside again. ONL-136.
//
// The guard itself is pinned at the primitive in db/orgs.test.ts, beside the
// other two paths to zero owners. These cover what the caller is told.

const db = () => env.DB;
const REAL_ENV = env as unknown as WorkerEnv;
let ada: SignedUpUser;
let bob: SignedUpUser;

beforeEach(async () => {
	await resetOrgTables();
	// resetOrgTables deliberately does not touch these two tables - see its
	// doc comment - so this suite, which now seeds a lesson, clears them
	// itself, the same way routes/orgs-lessons.test.ts does.
	await db().prepare("DELETE FROM session_projects").run();
	await db().prepare("DELETE FROM session_summaries").run();
	await db().prepare("DELETE FROM lesson_feed").run();
	await db().prepare("DELETE FROM lessons").run();
	resetLessonCounter();

	ada = await signup("ada@example.com");
	bob = await signup("bob@example.com");
});

const deleteAccount = (token: string) =>
	call("/auth/account", token, { method: "DELETE" });

const createOrg = async (token: string, name: string): Promise<string> => {
	const response = await call("/api/orgs", token, {
		method: "POST",
		body: JSON.stringify({ name }),
	});
	return ((await response.json()) as { org: { id: string } }).org.id;
};

interface ErrorBody {
	success: false;
	error: { code: string; message: string; details?: unknown };
}

describe("DELETE /auth/account when the account owns orgs", () => {
	it("refuses with 409 and names the orgs, leaving the account intact", async () => {
		await createOrg(ada.token, "Acme");

		const response = await deleteAccount(ada.token);

		expect(response.status).toBe(409);
		const body = (await response.json()) as ErrorBody;
		expect(body.error.code).toBe("sole_owner");
		// Naming them is the point. A bare refusal leaves somebody who owns
		// several orgs guessing which one is blocking their deletion, with no
		// route that would tell them.
		expect(JSON.stringify(body.error.details)).toContain("Acme");
		expect(await getUserById(db(), ada.id)).not.toBeNull();
	});

	it("names only the org that is actually blocking the deletion", async () => {
		const shared = await createOrg(ada.token, "Shared");
		await addMembership(db(), shared, bob.id, "owner");
		await createOrg(ada.token, "Solo");

		const response = await deleteAccount(ada.token);

		expect(response.status).toBe(409);
		const details = JSON.stringify(
			((await response.json()) as ErrorBody).error.details,
		);
		// Listing an org the user co-owns would send them to promote somebody
		// who is already an owner there, which fixes nothing.
		expect(details).toContain("Solo");
		expect(details).not.toContain("Shared");
	});

	it("deletes the account once another owner exists", async () => {
		const orgId = await createOrg(ada.token, "Acme");
		await addMembership(db(), orgId, bob.id, "owner");

		const response = await deleteAccount(ada.token);

		expect(response.status).toBe(200);
		expect(await getUserById(db(), ada.id)).toBeNull();
	});

	it("deletes an account that owns nothing", async () => {
		const response = await deleteAccount(ada.token);

		expect(response.status).toBe(200);
		expect(await getUserById(db(), ada.id)).toBeNull();
	});

	// session_projects cascades from users and from session_summaries; this
	// pins that deleting the account really leaves none of its project rows.
	it("deletes the account's session_projects rows", async () => {
		const machine = await createMachineToken(db(), ada.id, "laptop");
		await putSessionSummaries(db(), ada.id, machine.id, [
			{
				session_id: "s1",
				started_at: "2026-01-01T00:00:00.000Z",
				ended_at: null,
				event_count: 10,
				counts_by_prefix: { tool: 10 },
				counts_by_project: {
					aaaaaaaaaaaa: { basis: "remote", event_count: 7 },
				},
				plugins: [],
				prompts: 1,
				compactions: 0,
			},
		]);
		const count = async () =>
			(
				await db()
					.prepare("SELECT COUNT(*) AS n FROM session_projects")
					.first<{ n: number }>()
			)?.n;
		expect(await count()).toBe(1);

		const response = await deleteAccount(ada.token);

		expect(response.status).toBe(200);
		expect(await count()).toBe(0);
	});

	// session_quality (ONL-374) cascades the same two ways. Pinned on both
	// paths: the anonymize path keeps the users row, so there only the
	// explicit DELETE FROM session_summaries reaches it.
	const reportQuality = async () => {
		const machine = await createMachineToken(db(), ada.id, "laptop");
		await putSessionSummaries(db(), ada.id, machine.id, [
			{
				session_id: "s1",
				started_at: "2026-01-01T00:00:00.000Z",
				ended_at: null,
				event_count: 10,
				counts_by_prefix: { tribunal: 10 },
				counts_by_project: {},
				plugins: ["tribunal"],
				prompts: 1,
				compactions: 0,
				quality: { "tribunal.run.accepted": 1, "tribunal.score.b8": 1 },
			},
		]);
	};
	const qualityRows = async () =>
		(
			await db()
				.prepare("SELECT COUNT(*) AS n FROM session_quality")
				.first<{ n: number }>()
		)?.n;

	it("deletes the account's session_quality rows", async () => {
		await reportQuality();
		expect(await qualityRows()).toBe(2);

		const response = await deleteAccount(ada.token);

		expect(response.status).toBe(200);
		expect(await getUserById(db(), ada.id)).toBeNull();
		expect(await qualityRows()).toBe(0);
	});

	it("deletes the session_quality rows of an account it anonymizes", async () => {
		const orgId = await createOrg(ada.token, "Acme");
		await addMembership(db(), orgId, bob.id, "owner");
		await createLessonsWithFeed(
			db(),
			ada.id,
			[lesson({ visibility: "org" }) as TLesson],
			orgId,
		);
		await reportQuality();
		expect(await qualityRows()).toBe(2);

		const response = await deleteAccount(ada.token);

		expect(response.status).toBe(200);
		// Anonymized, not deleted: the row stays, so the cascade from users
		// never fires and this is the summaries' cascade alone.
		expect(await getUserById(db(), ada.id)).not.toBeNull();
		expect(await qualityRows()).toBe(0);
	});

	// session_overhead (ONL-376) cascades the same two ways, pinned on both
	// paths for the reason session_quality's are.
	const reportOverhead = async () => {
		const machine = await createMachineToken(db(), ada.id, "laptop");
		const row = {
			ok: 1,
			failed: 0,
			timed_out: 0,
			skipped: 0,
			unmeasured: 0,
			input: 3,
			cache_write_5m: 0,
			cache_write_1h: 9596,
			cache_read: 15799,
			output: 727,
		};
		await putSessionSummaries(db(), ada.id, machine.id, [
			{
				session_id: "s1",
				started_at: "2026-01-01T00:00:00.000Z",
				ended_at: null,
				event_count: 10,
				counts_by_prefix: { onlooker: 10 },
				counts_by_project: {},
				plugins: ["cartographer", "compass"],
				prompts: 1,
				compactions: 0,
				overhead: {
					cartographer: { scope_collision_scan: { "claude-haiku-4-5": row } },
					compass: { intent_eval: { "claude-haiku-4-5": row } },
				},
			},
		]);
	};
	const overheadRows = async () =>
		(
			await db()
				.prepare("SELECT COUNT(*) AS n FROM session_overhead")
				.first<{ n: number }>()
		)?.n;

	it("deletes the account's session_overhead rows", async () => {
		await reportOverhead();
		expect(await overheadRows()).toBe(2);

		const response = await deleteAccount(ada.token);

		expect(response.status).toBe(200);
		expect(await getUserById(db(), ada.id)).toBeNull();
		expect(await overheadRows()).toBe(0);
	});

	it("deletes the session_overhead rows of an account it anonymizes", async () => {
		const orgId = await createOrg(ada.token, "Acme");
		await addMembership(db(), orgId, bob.id, "owner");
		await createLessonsWithFeed(
			db(),
			ada.id,
			[lesson({ visibility: "org" }) as TLesson],
			orgId,
		);
		await reportOverhead();
		expect(await overheadRows()).toBe(2);

		const response = await deleteAccount(ada.token);

		expect(response.status).toBe(200);
		// Anonymized, not deleted: only the summaries' cascade reaches it.
		expect(await getUserById(db(), ada.id)).not.toBeNull();
		expect(await overheadRows()).toBe(0);
	});

	// session_context and session_compactions (ONL-380) cascade the same two
	// ways, pinned on both paths for the reason session_quality's are.
	const reportContext = async () => {
		const machine = await createMachineToken(db(), ada.id, "laptop");
		const compaction = {
			trigger: "auto" as const,
			pre_tokens: 366_004,
			post_tokens: 5120,
			duration_ms: 48_210,
		};
		await putSessionSummaries(db(), ada.id, machine.id, [
			{
				session_id: "s1",
				started_at: "2026-01-01T00:00:00.000Z",
				ended_at: null,
				event_count: 10,
				counts_by_prefix: { session: 10 },
				counts_by_project: {},
				plugins: [],
				prompts: 1,
				compactions: 0,
				context: {
					requests: 1,
					dropped: 0,
					peak_tokens: 20_000,
					buckets: [1, 0, 0, 0, 0, 0, 0, 0, 0],
					prompts_before_first_compaction: 1,
					compactions: [compaction, compaction],
					compactions_total: 2,
				},
			},
		]);
	};
	const contextRows = async () =>
		(
			await db()
				.prepare(
					`SELECT (SELECT COUNT(*) FROM session_context)
					      + (SELECT COUNT(*) FROM session_compactions) AS n`,
				)
				.first<{ n: number }>()
		)?.n;

	it("deletes the account's session_context and session_compactions rows", async () => {
		await reportContext();
		expect(await contextRows()).toBe(3);

		const response = await deleteAccount(ada.token);

		expect(response.status).toBe(200);
		expect(await getUserById(db(), ada.id)).toBeNull();
		expect(await contextRows()).toBe(0);
	});

	it("deletes the context rows of an account it anonymizes", async () => {
		const orgId = await createOrg(ada.token, "Acme");
		await addMembership(db(), orgId, bob.id, "owner");
		await createLessonsWithFeed(
			db(),
			ada.id,
			[lesson({ visibility: "org" }) as TLesson],
			orgId,
		);
		await reportContext();
		expect(await contextRows()).toBe(3);

		const response = await deleteAccount(ada.token);

		expect(response.status).toBe(200);
		// Anonymized, not deleted: only the summaries' cascade reaches it.
		expect(await getUserById(db(), ada.id)).not.toBeNull();
		expect(await contextRows()).toBe(0);
	});

	// session_subagents and session_subagent_usage (ONL-382) cascade the same
	// two ways, pinned on both paths for the reason session_quality's are.
	const reportSubagents = async () => {
		const machine = await createMachineToken(db(), ada.id, "laptop");
		await putSessionSummaries(db(), ada.id, machine.id, [
			{
				session_id: "s1",
				started_at: "2026-01-01T00:00:00.000Z",
				ended_at: null,
				event_count: 10,
				counts_by_prefix: { session: 10 },
				counts_by_project: {},
				plugins: [],
				prompts: 1,
				compactions: 0,
				subagents: {
					Explore: {
						runs: 1,
						finished: 0,
						unfinished: 1,
						duration: null,
						usage: {
							"claude-opus-5-5": {
								input: 1,
								cache_write_5m: 0,
								cache_write_1h: 0,
								cache_read: 0,
								output: 1,
							},
						},
					},
				},
			},
		]);
	};
	const subagentRows = async () =>
		(
			await db()
				.prepare(
					`SELECT (SELECT COUNT(*) FROM session_subagents)
					      + (SELECT COUNT(*) FROM session_subagent_usage) AS n`,
				)
				.first<{ n: number }>()
		)?.n;

	it("deletes the account's session_subagents and session_subagent_usage rows", async () => {
		await reportSubagents();
		expect(await subagentRows()).toBe(2);

		const response = await deleteAccount(ada.token);

		expect(response.status).toBe(200);
		expect(await getUserById(db(), ada.id)).toBeNull();
		expect(await subagentRows()).toBe(0);
	});

	it("deletes the subagent rows of an account it anonymizes", async () => {
		const orgId = await createOrg(ada.token, "Acme");
		await addMembership(db(), orgId, bob.id, "owner");
		await createLessonsWithFeed(
			db(),
			ada.id,
			[lesson({ visibility: "org" }) as TLesson],
			orgId,
		);
		await reportSubagents();
		expect(await subagentRows()).toBe(2);

		const response = await deleteAccount(ada.token);

		expect(response.status).toBe(200);
		// Anonymized, not deleted: only the summaries' cascade reaches it.
		expect(await getUserById(db(), ada.id)).not.toBeNull();
		expect(await subagentRows()).toBe(0);
	});

	it("deletes the account once the sole-owned org is deleted", async () => {
		const orgId = await createOrg(ada.token, "Solo");
		expect((await deleteAccount(ada.token)).status).toBe(409);

		// The way out #198 left for an owner with no one to promote. Without
		// this route that 409 is unfollowable and the account is undeletable.
		const removed = await call(`/api/orgs/${orgId}`, ada.token, {
			method: "DELETE",
		});
		expect(removed.status).toBe(200);

		const response = await deleteAccount(ada.token);

		expect(response.status).toBe(200);
		expect(await getUserById(db(), ada.id)).toBeNull();
	});

	it("reports success when the account is anonymized rather than deleted", async () => {
		const orgId = await createOrg(ada.token, "Acme");
		await addMembership(db(), orgId, bob.id, "owner");
		await createLessonsWithFeed(
			db(),
			ada.id,
			[lesson({ visibility: "org" }) as TLesson],
			orgId,
		);

		const response = await deleteAccount(ada.token);

		// The caller cannot tell the two paths apart, by design.
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ success: true });
	});

	it("still answers 409 when a demotion races the anonymize batch", async () => {
		// Calls the handler directly rather than through the worker's default
		// export, the same way routes/orgs-lessons.test.ts forces its own batch
		// failure: there is no request through the worker that can land a write
		// between deleteUser's reads and its batch, so this injects it at the
		// binding instead.
		const orgId = await createOrg(ada.token, "Acme");
		await addMembership(db(), orgId, bob.id, "owner");
		await createLessonsWithFeed(
			db(),
			ada.id,
			[lesson({ visibility: "org" }) as TLesson],
			orgId,
		);

		// Only the second batch, the anonymize one. Demoting before deleteUser's
		// first batch would have that batch's own read refuse, and this test
		// would pass without ever reaching the UPDATE's guard.
		let batches = 0;
		const racing = new Proxy(db(), {
			get(target, property, receiver) {
				if (property === "batch") {
					return async (statements: unknown[]) => {
						batches += 1;
						if (batches === 2) await removeMembership(db(), orgId, bob.id);
						return (target as D1Database).batch(
							statements as Parameters<D1Database["batch"]>[0],
						);
					};
				}
				const value = Reflect.get(target, property, receiver);
				return typeof value === "function" ? value.bind(target) : value;
			},
		}) as D1Database;

		const thrown = await handleDeleteAccount(
			new Request("https://api.onlooker.dev/auth/account", {
				method: "DELETE",
			}),
			{ ...REAL_ENV, DB: racing },
			{},
			{ userId: ada.id },
		).then(
			() => null,
			(error: unknown) => error,
		);

		// The UPDATE's own guard refused - the account is untouched and the org
		// still needs an owner - so the caller gets the same refusal they would
		// have gotten a moment earlier, not the 200 a call that merely checked
		// the row would wrongly report.
		expect(thrown).toBeInstanceOf(ApiError);
		expect((thrown as ApiError).status).toBe(409);
		expect((thrown as ApiError).code).toBe("sole_owner");
		expect((thrown as ApiError).details).toEqual({
			orgs: [{ id: orgId, name: "Acme" }],
		});
		expect(await getUserById(db(), ada.id)).not.toBeNull();
	});

	// The orgs named have to be the ones that refused the delete (ONL-149).
	// Read afterward, a second owner promoted in between makes the read come
	// back empty, and deleteUser used to take an empty read to mean the row
	// was already gone: it answered 200 success for an account that was
	// still there. Inside the batch, the read sees what the DELETE saw.
	//
	// Ablation: move soleOwnedOrgs back out of the batch into a read after it,
	// and this answers 200.
	it("names the orgs that refused, even if another owner is promoted right after", async () => {
		const orgId = await createOrg(ada.token, "Acme");
		await addMembership(db(), orgId, bob.id, "member");
		const racing = afterWrite(db(), /^\s*DELETE FROM users\b/, () =>
			setMemberRole(db(), orgId, bob.id, "owner"),
		);

		const thrown = await handleDeleteAccount(
			new Request("https://api.onlooker.dev/auth/account", {
				method: "DELETE",
			}),
			{ ...REAL_ENV, DB: racing },
			{},
			{ userId: ada.id },
		).then(
			() => null,
			(error: unknown) => error,
		);

		expect(thrown).toBeInstanceOf(ApiError);
		expect((thrown as ApiError).status).toBe(409);
		expect((thrown as ApiError).details).toEqual({
			orgs: [{ id: orgId, name: "Acme" }],
		});
		expect(await getUserById(db(), ada.id)).not.toBeNull();
	});
});

describe("what a deleted account's credentials can do afterward", () => {
	// Nothing, by either route out of deleteUser, and the mechanism is pinned
	// at the middleware in middleware/principal.test.ts. These two cover the
	// answer the CALLER gets, through the real delete endpoint, because that is
	// the thing ONL-146 measured against production: a 200 where the system's
	// own documentation implied 401.
	it("stops authenticating, and cannot refresh", async () => {
		const response = await deleteAccount(ada.token);
		expect(response.status).toBe(200);

		// Both halves of the pair, in one test on purpose. The access token
		// stops because resolvePrincipal reads the row; the refresh token stops
		// because sessions cascade. Asserting only the second is what the
		// cascade test in db/queries.test.ts does, and on its own it cannot
		// tell a closed window from an open one.
		const after = await call("/api/orgs", ada.token);
		expect(after.status).toBe(401);

		const refresh = await call("/auth/refresh", null, {
			method: "POST",
			body: JSON.stringify({ refreshToken: ada.refreshToken }),
		});
		expect(refresh.status).toBe(401);
	});

	it("stops authenticating after an anonymizing deletion too", async () => {
		// The other branch of deleteUser. An account holding an org-shared
		// lesson is anonymized rather than deleted - the users row survives as
		// the lesson's anchor - so this path was already refused by ONL-136
		// while the branch above was not. Kept beside it so the two cannot
		// drift apart again.
		//
		// bob owns the org, so ada is a member rather than a sole owner and the
		// delete is not refused with 409 - it takes the anonymize path instead.
		const orgId = await createOrg(bob.token, "Globex");
		await addMembership(db(), orgId, ada.id, "member");
		await createLessonsWithFeed(
			db(),
			ada.id,
			[lesson({ visibility: "org" }) as TLesson],
			orgId,
		);

		const response = await deleteAccount(ada.token);
		expect(response.status).toBe(200);

		const after = await call("/api/orgs", ada.token);
		expect(after.status).toBe(401);
	});
});
