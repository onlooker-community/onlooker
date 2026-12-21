import { env } from "cloudflare:workers";
import { session_projects } from "@onlooker/db";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { client } from "./client.js";
import { contextColumn } from "./session-context.js";
import { overheadColumn } from "./session-overhead.js";
import { subagentsColumn, subagentUsageColumn } from "./session-subagents.js";
import { projectFilterClause, titleContains } from "./session-summaries.js";
import { usageColumn } from "./session-usage.js";
import { LOOP_COLUMNS, PERIOD_COLUMNS } from "./tools-report.js";

/**
 * How SQLite finds one session's session_projects rows.
 *
 * The primary key leads with (machine_id, project_key), so it cannot serve a
 * lookup by (machine_id, session_id). Both putSessionSummaries' per-sync
 * DELETE and the cascade from session_summaries make that lookup; without
 * session_projects_session_idx each scans every row the machine has. A
 * correctness test cannot see that, so this one reads the plan.
 *
 * The statement is built with the same drizzle expression putSessionSummaries
 * uses, and its SQL is read back with toSQL() rather than retyped.
 */
/**
 * A session's usage is folded into every session read by a correlated
 * subquery (ONL-343). Without session_usage_session_idx each row of a page
 * would scan every usage row the account has.
 */
describe("the session_usage lookup by session", () => {
	it("uses session_usage_session_idx for a session read", async () => {
		const { results } = await env.DB.prepare(
			`EXPLAIN QUERY PLAN
			 SELECT session_id, ${usageColumn("s")} AS usage
			   FROM session_summaries s
			  WHERE s.user_id = ? AND s.started_at >= ?`,
		)
			.bind("u1", "2026-01-01")
			.all<{ detail: string }>();
		const plan = (results ?? []).map((row) => row.detail).join("\n");

		expect(plan).toContain("session_usage_session_idx");
		expect(plan).toContain("session_summaries_user_started_idx");
	});
});

/**
 * A session's overhead is folded into the Spend read the same way
 * (ONL-376), beside its usage.
 */
describe("the session_overhead lookup by session", () => {
	it("uses session_overhead_session_idx for the Spend read", async () => {
		const { results } = await env.DB.prepare(
			`EXPLAIN QUERY PLAN
			 SELECT session_id, ${usageColumn("s")} AS usage,
			        ${overheadColumn("s")} AS overhead
			   FROM session_summaries s
			  WHERE s.user_id = ? AND s.started_at >= ?`,
		)
			.bind("u1", "2026-01-01")
			.all<{ detail: string }>();
		const plan = (results ?? []).map((row) => row.detail).join("\n");

		expect(plan).toContain("session_overhead_session_idx");
		expect(plan).toContain("session_summaries_user_started_idx");
	});
});

/**
 * GET /api/tools (ONL-377) reads a period's, then twelve weeks', sessions with
 * their tool rows and marks folded per session. Without the per-session
 * indexes each row would scan every tool row and mark the account has.
 */
describe("the tools report's reads", () => {
	it.each([
		["period", PERIOD_COLUMNS],
		["loops", LOOP_COLUMNS],
	])("the %s read uses each table's per-session index", async (_name, columns) => {
		const { results } = await env.DB.prepare(
			`EXPLAIN QUERY PLAN
			 SELECT ${columns} FROM session_summaries s
			  WHERE s.user_id = ? AND s.started_at >= ?`,
		)
			.bind("u1", "2026-01-01")
			.all<{ detail: string }>();
		const plan = (results ?? []).map((row) => row.detail).join("\n");

		expect(plan).toContain("session_summaries_user_started_idx");
		expect(plan).toContain("session_tool_marks_session_idx");
		expect(plan).not.toMatch(/SCAN (t|m)\b/);
	});
});

/**
 * A session's context is read per session the same way (ONL-380): its row by
 * primary key, its compactions through their own index.
 */
describe("the session_context lookup by session", () => {
	it("reads both tables by session for the Context read", async () => {
		const { results } = await env.DB.prepare(
			`EXPLAIN QUERY PLAN
			 SELECT s.started_at, ${contextColumn("s")} AS context
			   FROM session_summaries s
			  WHERE s.user_id = ? AND s.started_at >= ?`,
		)
			.bind("u1", "2026-01-01")
			.all<{ detail: string }>();
		const plan = (results ?? []).map((row) => row.detail).join("\n");

		expect(plan).toContain("sqlite_autoindex_session_context_1");
		expect(plan).toContain("session_compactions_session_idx");
		expect(plan).toContain("session_summaries_user_started_idx");
		expect(plan).not.toMatch(/SCAN (c|k)\b/);
	});
});

/**
 * A session's subagents are read per session the same way (ONL-382), on the
 * Spend read: both tables through their own session index.
 */
describe("the session_subagents lookup by session", () => {
	it("reads both tables by session for the Spend read", async () => {
		const { results } = await env.DB.prepare(
			`EXPLAIN QUERY PLAN
			 SELECT s.started_at, ${subagentsColumn("s")} AS subagents,
			        ${subagentUsageColumn("s")} AS subagent_usage
			   FROM session_summaries s
			  WHERE s.user_id = ? AND s.started_at >= ?`,
		)
			.bind("u1", "2026-01-01")
			.all<{ detail: string }>();
		const plan = (results ?? []).map((row) => row.detail).join("\n");

		expect(plan).toContain("session_subagents_session_idx");
		expect(plan).toContain("session_subagent_usage_session_idx");
		expect(plan).toContain("session_summaries_user_started_idx");
		expect(plan).not.toMatch(/SCAN (a|u)\b/);
	});
});

describe("the session_projects lookup by session", () => {
	it("uses session_projects_session_idx for the sync's delete", async () => {
		const { sql, params } = client(env.DB)
			.delete(session_projects)
			.where(
				and(
					eq(session_projects.machine_id, "m1"),
					eq(session_projects.session_id, "s1"),
				),
			)
			.toSQL();

		const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
			.bind(...params)
			.all<{ detail: string }>();
		const plan = (results ?? []).map((row) => row.detail);

		expect(plan.join("\n")).toContain("session_projects_session_idx");
	});
});

describe("a project filter", () => {
	// Only what holds without planner statistics: the subquery is read through
	// the user-and-key index. Where the outer query starts is the planner's
	// choice, and not asserted.
	it("reads session_projects through session_projects_user_key_idx", async () => {
		const clause = projectFilterClause("u1", [
			{ key: "aaaaaaaaaaaa", machineId: null },
			{ key: "bbbbbbbbbbbb", machineId: "m1" },
		]);
		const { results } = await env.DB.prepare(
			`EXPLAIN QUERY PLAN
			 SELECT session_id FROM session_summaries
			 WHERE user_id = ? AND ${clause.sql}
			 ORDER BY started_at DESC LIMIT 200`,
		)
			.bind("u1", ...clause.binds)
			.all<{ detail: string }>();
		const plan = (results ?? []).map((row) => row.detail).join("\n");

		expect(plan).toMatch(
			/session_projects.*USING.*INDEX session_projects_user_key_idx/,
		);
	});
});

describe("a title search", () => {
	// A LIKE with a leading % can't use an index of its own (ONL-340). What
	// keeps a search to one account's rows is that it still starts from
	// session_summaries_user_started_idx, as the unfiltered list does, rather
	// than scanning every account's sessions.
	it("still reads session_summaries through session_summaries_user_started_idx", async () => {
		const { results } = await env.DB.prepare(
			`EXPLAIN QUERY PLAN
			 SELECT session_id FROM session_summaries
			 WHERE user_id = ? AND title LIKE ? ESCAPE '\\'
			 ORDER BY started_at DESC, machine_id DESC, session_id DESC
			 LIMIT 201`,
		)
			.bind("u1", titleContains("pool"))
			.all<{ detail: string }>();
		const plan = (results ?? []).map((row) => row.detail).join("\n");

		expect(plan).toContain("session_summaries_user_started_idx");
		expect(plan).not.toMatch(/^SCAN session_summaries$/m);
	});
});
