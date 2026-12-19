import { describe, expect, it } from "vitest";
import type { SessionUsage, UsageCounts } from "../pricing.js";
import { type EfficiencyRow, spendEfficiency } from "./spend-efficiency.js";

const MILLION = 1_000_000;

function counts(partial: Partial<UsageCounts>): UsageCounts {
	return {
		input: 0,
		cache_write_5m: 0,
		cache_write_1h: 0,
		cache_read: 0,
		output: 0,
		...partial,
	};
}

/** $4: a million Opus 5.5 input tokens. */
const FOUR: SessionUsage = { "claude-opus-5-5": counts({ input: MILLION }) };

function row(partial: Partial<EfficiencyRow>): EfficiencyRow {
	return {
		machine_id: "m1",
		usage: FOUR,
		prompts: 2,
		subordinate: 0,
		has_git: true,
		git_project: "aaaaaaaaaaaa",
		commits_during: 1,
		...partial,
	};
}

const total = (left_out: Record<string, number>) =>
	Object.values(left_out).reduce((sum, n) => sum + n, 0);

describe("spendEfficiency", () => {
	it("sums usd, commits and prompts over the sessions with both sides", () => {
		const e = spendEfficiency([
			row({ commits_during: 3, prompts: 5 }),
			row({ commits_during: 1, prompts: 1 }),
		]);
		expect(e.per_commit).toMatchObject({ sessions: 2, count: 4 });
		expect(e.per_commit.usd).toBeCloseTo(8, 10);
		expect(e.per_prompt).toMatchObject({ sessions: 2, count: 6 });
		expect(e.per_prompt.usd).toBeCloseTo(8, 10);
	});

	it("keeps a known zero commits in the basis: spend that made no commit", () => {
		const e = spendEfficiency([row({ commits_during: 0 })]);
		expect(e.per_commit).toMatchObject({ sessions: 1, count: 0 });
		expect(e.per_commit.usd).toBeCloseTo(4, 10);
	});

	it("counts each left-out session under its first reason, in order", () => {
		const rows = [
			row({ usage: null, subordinate: 1, has_git: false }),
			row({
				usage: { ...FOUR, "claude-mystery-1": counts({ input: 1 }) },
				subordinate: 1,
			}),
			row({ subordinate: 1, commits_during: null, prompts: 0 }),
			row({
				has_git: false,
				git_project: null,
				commits_during: null,
				prompts: 0,
			}),
			row({ commits_during: null }),
			row({}),
		];
		const e = spendEfficiency(rows);
		expect(e.per_commit.left_out).toEqual({
			no_usage: 1,
			partly_priced: 1,
			spawned: 1,
			no_git: 1,
			commits_unknown: 1,
			other_repository: 0,
		});
		expect(e.per_prompt.left_out).toEqual({
			no_usage: 1,
			partly_priced: 1,
			spawned: 1,
			no_prompts: 1,
		});
		// The identity the page relies on: every session is in the basis or
		// left out exactly once.
		expect(e.per_commit.sessions + total(e.per_commit.left_out)).toBe(
			rows.length,
		);
		expect(e.per_prompt.sessions + total(e.per_prompt.left_out)).toBe(
			rows.length,
		);
	});

	it("keeps a session whose starter is unknown, as countedSessions does", () => {
		const e = spendEfficiency([row({ subordinate: null })]);
		expect(e.per_commit.sessions).toBe(1);
		expect(e.per_prompt.sessions).toBe(1);
	});

	it("under a project filter, leaves out commits made in another repository", () => {
		const rows = [
			row({ git_project: "aaaaaaaaaaaa" }),
			row({ git_project: "bbbbbbbbbbbb" }),
		];
		const filtered = spendEfficiency(rows, [
			{ key: "aaaaaaaaaaaa", machineId: null },
		]);
		expect(filtered.per_commit.sessions).toBe(1);
		expect(filtered.per_commit.left_out.other_repository).toBe(1);
		// Prompts are the session's, wherever it committed.
		expect(filtered.per_prompt.sessions).toBe(2);
		expect(spendEfficiency(rows).per_commit.sessions).toBe(2);
	});

	it("matches a root key only on its own machine", () => {
		const rows = [
			row({ machine_id: "m1", git_project: "cccccccccccc" }),
			row({ machine_id: "m2", git_project: "cccccccccccc" }),
		];
		const e = spendEfficiency(rows, [{ key: "cccccccccccc", machineId: "m1" }]);
		expect(e.per_commit.sessions).toBe(1);
		expect(e.per_commit.left_out.other_repository).toBe(1);
	});

	it("sums the cache saving over every session with usage, priced keys only", () => {
		const e = spendEfficiency([
			row({ usage: { "claude-opus-5-5": counts({ cache_read: MILLION }) } }),
			row({
				usage: { "claude-opus-5-5": counts({ cache_write_5m: MILLION }) },
				subordinate: 1,
			}),
			row({ usage: null }),
		]);
		expect(e.cache.saved_usd).toBeCloseTo(3.8, 10);
		expect(e.cache.premium_usd).toBeCloseTo(1, 10);
	});

	it("is all zeros with no sessions", () => {
		const e = spendEfficiency([]);
		expect(e.per_commit).toMatchObject({ sessions: 0, usd: 0, count: 0 });
		expect(e.per_prompt).toMatchObject({ sessions: 0, usd: 0, count: 0 });
		expect(e.cache).toEqual({ saved_usd: 0, premium_usd: 0 });
	});
});
