import {
	BUCKETS,
	type Bucketed,
	bucketOf,
	OTHER_AGENT,
	type SubagentCounts,
} from "@onlooker/plugin-health";
import { describe, expect, it } from "vitest";
import type { SpendSubagents } from "../api/spendApi";
import {
	agentName,
	sessionSubagentsLine,
	subagentShare,
	subagentsLead,
} from "./subagents";

function timed(...ms: number[]): Bucketed {
	const buckets = Array.from({ length: BUCKETS }, () => 0);
	for (const m of ms) buckets[bucketOf(m)] += 1;
	return {
		runs: ms.length,
		sum_ms: ms.reduce((a, b) => a + b, 0),
		min_ms: Math.min(...ms),
		max_ms: Math.max(...ms),
		buckets,
	};
}

const agent = (over: Partial<SubagentCounts> = {}): SubagentCounts => ({
	runs: 1,
	finished: 1,
	unfinished: 0,
	duration: null,
	usage: null,
	...over,
});

function spend(over: Partial<SpendSubagents> = {}): SpendSubagents {
	return {
		sessions_with_subagents: 3,
		runs: 9,
		usd: 4.1,
		paired: { sessions: 3, session_usd: 16.4, subagent_usd: 4.1 },
		by_agent: [],
		unpriced_models: [],
		...over,
	};
}

describe("agentName", () => {
	it("words the bucket for unlisted agents and keeps the rest", () => {
		expect(agentName(OTHER_AGENT)).toBe("Other agents");
		expect(agentName("Explore")).toBe("Explore");
	});
});

describe("subagentShare and subagentsLead", () => {
	it("says what part of the paired sessions' estimate subagents used", () => {
		expect(subagentShare(spend())).toBeCloseTo(0.25);
		expect(subagentsLead(spend())).toBe(
			"Subagents used about $4.10 of the $16.40 these 3 sessions cost, 25% of it.",
		);
	});

	it("says this session for one", () => {
		expect(
			subagentsLead(
				spend({ paired: { sessions: 1, session_usd: 2, subagent_usd: 1 } }),
			),
		).toBe(
			"Subagents used about $1.00 of the $2.00 this session cost, 50% of it.",
		);
	});

	it("gives no share without a session carrying both", () => {
		const alone = spend({
			paired: { sessions: 0, session_usd: 0, subagent_usd: 0 },
		});
		expect(subagentShare(alone)).toBeNull();
		expect(subagentsLead(alone)).toBe(
			"Subagents ran 9 times across 3 sessions, for about $4.10.",
		);
	});
});

describe("sessionSubagentsLine", () => {
	it("counts runs, names the kind most ran, and the typical time", () => {
		expect(
			sessionSubagentsLine({
				"general-purpose": agent({
					runs: 7,
					finished: 6,
					unfinished: 1,
					duration: timed(40_000, 50_000, 50_000, 60_000, 60_000, 70_000),
				}),
				Explore: agent({ runs: 2, finished: 2, duration: timed(50_000) }),
			}),
		).toMatch(
			/^Ran 9 subagents \(8 finished\), mostly general-purpose, about \d+s each\.$/,
		);
	});

	it("says all for one kind, and leaves out a time it doesn't have", () => {
		expect(
			sessionSubagentsLine({ Plan: agent({ runs: 2, finished: 2 }) }),
		).toBe("Ran 2 subagents, all Plan.");
	});

	it("never names unlisted agents as a kind", () => {
		expect(sessionSubagentsLine({ [OTHER_AGENT]: agent() })).toBe(
			"Ran 1 subagent.",
		);
	});

	it("names no kind when none ran more than half", () => {
		expect(
			sessionSubagentsLine({
				Explore: agent(),
				Plan: agent(),
			}),
		).toBe("Ran 2 subagents.");
	});
});
