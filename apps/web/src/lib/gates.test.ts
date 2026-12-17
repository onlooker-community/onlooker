import { emptyGateTally, GATES, type Gate } from "@onlooker/plugin-health";
import { describe, expect, it } from "vitest";
import type { GateHealth, GatesOverview, GateWeek } from "../api/gatesApi";
import {
	countsLine,
	gateNote,
	gateState,
	gatesLead,
	holdSummary,
	periodTotals,
} from "./gates";

const WEEK_STARTS = Array.from({ length: 12 }, (_, i) =>
	new Date(Date.UTC(2026, 8, 21 + i * 7)).toISOString().slice(0, 10),
);

function week(i: number, counts: Partial<GateWeek> = {}): GateWeek {
	return {
		week_start: WEEK_STARTS[i],
		sessions: 0,
		...emptyGateTally(),
		...counts,
	};
}

/** A gate with these counts in the given weeks (0 oldest, 11 this week). */
function gate(
	name: Gate,
	byWeek: Record<number, Partial<GateWeek>> = {},
	installed_machines = 0,
): GateHealth {
	return {
		name,
		weeks: WEEK_STARTS.map((_, i) =>
			week(i, byWeek[i] ? { sessions: 1, ...byWeek[i] } : {}),
		),
		installed_machines,
	};
}

function overview(
	gates: Partial<Record<Gate, GateHealth>> = {},
	reporting_machines = 1,
): GatesOverview {
	return {
		window: { start: WEEK_STARTS[0], weeks: 12 },
		gates: GATES.map((name) => gates[name] ?? gate(name)),
		reporting_machines,
		recent_holds: [],
	};
}

describe("periodTotals", () => {
	it("sums the last four weeks and nothing before them", () => {
		const totals = periodTotals(
			gate("compass", {
				7: { blocked: 100 },
				8: { blocked: 1, passed: 10 },
				11: { blocked: 2, errored: 3 },
			}),
		);
		expect(totals).toMatchObject({
			sessions: 2,
			blocked: 3,
			passed: 10,
			errored: 3,
		});
	});
});

describe("gateState", () => {
	it("is decided when any of the twelve weeks has a decision", () => {
		expect(gateState(gate("warden", { 0: { blocked: 1 } }), 1)).toBe("decided");
	});

	it("is silent when enabled on a reporting machine with no decisions", () => {
		expect(gateState(gate("customs", {}, 2), 2)).toBe("silent");
	});

	it("is off when no reporting machine has it enabled", () => {
		expect(gateState(gate("customs"), 2)).toBe("off");
	});

	it("is unknown when no machine has reported its plugins", () => {
		expect(gateState(gate("customs"), 0)).toBe("unknown");
	});
});

describe("gatesLead", () => {
	it("says no gate decided anything when nothing did", () => {
		expect(gatesLead(overview())).toBe(
			"No gate decided anything in the last 12 weeks.",
		);
	});

	it("names each gate's holds and says nothing errored", () => {
		expect(
			gatesLead(
				overview({
					compass: gate("compass", { 11: { blocked: 14 } }),
					customs: gate("customs", { 10: { flagged: 3 } }),
				}),
			),
		).toBe(
			"compass held 14 writes and customs flagged 3 commands in the last 4 weeks. Nothing errored.",
		);
	});

	it("puts errors first, and never says nothing errored", () => {
		const lead = gatesLead(
			overview({
				compass: gate("compass", { 11: { blocked: 1 } }),
				tribunal: gate("tribunal", { 11: { errored: 6 } }),
			}),
		);
		expect(lead).toBe(
			"tribunal couldn't decide 6 times, and compass held 1 write, in the last 4 weeks.",
		);
	});

	it("says the period once when something errored and nothing was held", () => {
		expect(
			gatesLead(
				overview({ tribunal: gate("tribunal", { 11: { errored: 6 } }) }),
			),
		).toBe(
			"tribunal couldn't decide 6 times in the last 4 weeks, and no gate held anything.",
		);
	});

	it("says no gate held anything when there were only passes", () => {
		expect(
			gatesLead(overview({ compass: gate("compass", { 11: { passed: 9 } }) })),
		).toBe("No gate held anything in the last 4 weeks. Nothing errored.");
	});
});

describe("countsLine", () => {
	it("gives compass's holds of evaluated writes and its overrides", () => {
		expect(
			countsLine("compass", {
				...emptyGateTally(),
				sessions: 4,
				blocked: 14,
				passed: 198,
				skipped: 3,
				overridden: 3,
			}),
		).toBe("Held 14 of 212 evaluated writes · 3 overridden");
	});

	it("adds the error clause only when something errored", () => {
		expect(
			countsLine("tribunal", {
				...emptyGateTally(),
				sessions: 1,
				blocked: 2,
				passed: 28,
				errored: 1,
			}),
		).toBe("Sent back 2 of 30 evaluated stops · couldn't decide 1");
	});

	// "Sent back 0 of 0" beside a tall bar of skips read as a contradiction.
	it("gives the skips, not a 0 of 0 rate, when nothing was evaluated", () => {
		expect(
			countsLine("tribunal", {
				...emptyGateTally(),
				sessions: 2,
				skipped: 12,
				errored: 1,
			}),
		).toBe("Skipped 12 stops · couldn't decide 1");
		expect(
			countsLine("compass", { ...emptyGateTally(), sessions: 1, errored: 3 }),
		).toBe("Evaluated no writes · couldn't decide 3");
	});

	it("gives warden its blocks and governor its checks, with no rate", () => {
		expect(
			countsLine("warden", { ...emptyGateTally(), sessions: 1, blocked: 2 }),
		).toBe("Blocked 2");
		expect(
			countsLine("governor", { ...emptyGateTally(), sessions: 1, checked: 9 }),
		).toBe("Checked 9");
	});

	it("gives customs its flags and destructive passes", () => {
		expect(
			countsLine("customs", {
				...emptyGateTally(),
				sessions: 1,
				flagged: 3,
				passed: 40,
			}),
		).toBe("Flagged 3 · let 40 destructive-shaped commands through");
	});
});

describe("gateNote", () => {
	it("says what warden and governor can't record", () => {
		expect(gateNote("warden", emptyGateTally())).toMatch(/no rate/);
		expect(gateNote("warden", emptyGateTally())).toMatch(/no errors/);
		expect(gateNote("governor", emptyGateTally())).toMatch(/only checks/);
		expect(gateNote("customs", emptyGateTally())).toMatch(/not whether/);
	});

	it("says a tribunal error lets the stop go ahead only when it errored", () => {
		expect(gateNote("tribunal", emptyGateTally())).toBeNull();
		expect(gateNote("tribunal", { ...emptyGateTally(), errored: 1 })).toMatch(
			/the stop goes ahead/,
		);
	});

	// compass's error policy can block, so its copy may only say it couldn't
	// decide. Only tribunal's note may say an error let something through.
	it("never says an error let something through, except tribunal's note", () => {
		const errored = { ...emptyGateTally(), sessions: 1, errored: 2 };
		const copy = [
			gatesLead(
				overview(
					Object.fromEntries(
						GATES.map((name) => [name, gate(name, { 11: { errored: 2 } })]),
					),
				),
			),
			...GATES.map((name) => countsLine(name, errored)),
			...GATES.filter((name) => name !== "tribunal").map(
				(name) => gateNote(name, errored) ?? "",
			),
		].join("\n");
		expect(copy).not.toMatch(/let .*through|goes ahead|went ahead/i);
	});
});

describe("holdSummary", () => {
	it("names each gate's holds in the session", () => {
		expect(
			holdSummary([
				{ gate: "customs", blocked: 0, flagged: 2 },
				{ gate: "tribunal", blocked: 1, flagged: 0 },
			]),
		).toBe("customs flagged 2 · tribunal sent back 1");
	});
});
