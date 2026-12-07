import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { WINDOW_SQL } from "./plugin-health.js";

/**
 * How the plugin pages find their twelve weeks of sessions.
 *
 * Both pages read every session in the window, and a user's history grows by
 * hundreds of rows a week. Without session_summaries_user_started_idx the read
 * scans the whole table. A correctness test can't see that, so this one reads
 * the plan. The SQL is the module's own constant, never retyped.
 */
describe("the plugin window read", () => {
	it("uses session_summaries_user_started_idx", async () => {
		const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${WINDOW_SQL}`)
			.bind("u1", "2026-09-20T10:00:00.000Z")
			.all<{ detail: string }>();
		const plan = (results ?? []).map((row) => row.detail).join("\n");

		expect(plan).toContain("session_summaries_user_started_idx");
	});
});
