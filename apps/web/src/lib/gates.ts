import {
	emptyGateTally,
	type Gate,
	type GateTally,
	PERIOD_WEEKS,
} from "@onlooker/plugin-health";
import type { GateHealth, GatesOverview, RecentHold } from "../api/gatesApi";

// The Gates page's wording (ONL-371). The API sends counts only, so every
// sentence and the four-week period live here and can change without an API
// deploy. Errors are worded as "couldn't decide", never "let through":
// compass's error policy can block, and the type doesn't say which way it went.
// Only tribunal's note says more, because a tribunal error always skips the
// gate. docs/superpowers/specs/2026-12-16-gates-page-design.md, section 2.

export type PeriodTotals = GateTally & { sessions: number };

/** A gate's last PERIOD_WEEKS weeks, summed. */
export function periodTotals(gate: GateHealth): PeriodTotals {
	const totals: PeriodTotals = { sessions: 0, ...emptyGateTally() };
	for (const week of gate.weeks.slice(-PERIOD_WEEKS)) {
		totals.sessions += week.sessions;
		totals.blocked += week.blocked;
		totals.flagged += week.flagged;
		totals.passed += week.passed;
		totals.skipped += week.skipped;
		totals.overridden += week.overridden;
		totals.errored += week.errored;
		totals.checked += week.checked;
	}
	return totals;
}

/**
 * - `decided`: some decision in the twelve weeks, so there's a chart.
 * - `silent`: enabled on a reporting machine, but nothing decided.
 * - `off`: no reporting machine has it enabled.
 * - `unknown`: no machine has reported its plugins, so "off" can't be said.
 */
export type GateState = "decided" | "silent" | "off" | "unknown";

export function gateState(
	gate: GateHealth,
	reportingMachines: number,
): GateState {
	if (gate.weeks.some((week) => week.sessions > 0)) return "decided";
	if (reportingMachines === 0) return "unknown";
	return gate.installed_machines > 0 ? "silent" : "off";
}

const plural = (n: number, one: string, many: string) =>
	`${n} ${n === 1 ? one : many}`;

function list(items: string[]): string {
	if (items.length <= 1) return items.join("");
	return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** How many calls a gate held, or 0 for governor, which can't say. */
function held(totals: GateTally): number {
	return totals.blocked + totals.flagged;
}

/** What holding something is called for each gate, and what it holds. */
const HELD: Record<Gate, { verb: string; one: string; many: string }> = {
	compass: { verb: "held", one: "write", many: "writes" },
	warden: { verb: "blocked", one: "write", many: "writes" },
	customs: { verb: "flagged", one: "command", many: "commands" },
	tribunal: { verb: "sent back", one: "stop", many: "stops" },
	governor: { verb: "checked", one: "call", many: "calls" },
};

/** "held 14 writes", in each gate's own terms. */
function heldPhrase(gate: Gate, n: number): string {
	const { verb, one, many } = HELD[gate];
	return `${verb} ${plural(n, one, many)}`;
}

const PERIOD = `in the last ${PERIOD_WEEKS} weeks`;

/** The page's one-sentence finding, errors first. */
export function gatesLead(overview: GatesOverview): string {
	const decidedAny = overview.gates.some((gate) =>
		gate.weeks.some((week) => week.sessions > 0),
	);
	if (!decidedAny) {
		return `No gate decided anything in the last ${overview.window.weeks} weeks.`;
	}

	const totals = overview.gates.map((gate) => ({
		name: gate.name,
		totals: periodTotals(gate),
	}));
	const errors = totals
		.filter(({ totals }) => totals.errored > 0)
		.map(
			({ name, totals }, i) =>
				`${i === 0 ? `${name} couldn't decide` : name} ${plural(totals.errored, "time", "times")}`,
		);
	const holds = totals
		.filter(({ totals }) => held(totals) > 0)
		.map(({ name, totals }) => `${name} ${heldPhrase(name, held(totals))}`);

	// One sentence, so the period is said once.
	if (errors.length === 0) {
		return holds.length > 0
			? `${list(holds)} ${PERIOD}. Nothing errored.`
			: `No gate held anything ${PERIOD}. Nothing errored.`;
	}
	return holds.length > 0
		? `${list(errors)}, and ${list(holds)}, ${PERIOD}.`
		: `${list(errors)} ${PERIOD}, and no gate held anything.`;
}

/** One line of a gate's last PERIOD_WEEKS weeks, under its chart. */
export function countsLine(gate: Gate, totals: PeriodTotals): string {
	const parts: string[] = [];
	const evaluated = totals.blocked + totals.passed;
	// "Sent back 0 of 0" beside a tall bar of skips reads as a contradiction,
	// so a gate that evaluated nothing gives its skips instead.
	const rate = (verb: string, gate: "compass" | "tribunal") => {
		const { one, many } = HELD[gate];
		if (evaluated > 0) {
			return `${verb} ${totals.blocked} of ${evaluated} evaluated ${many}`;
		}
		return totals.skipped > 0
			? `Skipped ${plural(totals.skipped, one, many)}`
			: `Evaluated no ${many}`;
	};
	switch (gate) {
		case "compass":
			parts.push(rate("Held", gate));
			if (totals.overridden > 0) parts.push(`${totals.overridden} overridden`);
			break;
		case "tribunal":
			parts.push(rate("Sent back", gate));
			break;
		case "customs":
			parts.push(`Flagged ${totals.flagged}`);
			if (totals.passed > 0) {
				parts.push(`let ${totals.passed} destructive-shaped commands through`);
			}
			break;
		case "warden":
			parts.push(`Blocked ${totals.blocked}`);
			break;
		case "governor":
			parts.push(`Checked ${totals.checked}`);
			break;
	}
	if (totals.errored > 0) parts.push(`couldn't decide ${totals.errored}`);
	return parts.join(" · ");
}

/** What a gate's counts can't say, from the design's section 1. */
export function gateNote(gate: Gate, totals: GateTally): string | null {
	switch (gate) {
		case "warden":
			return "warden records blocks, not passes, so there's no rate. It records no errors.";
		case "customs":
			return "Egress records a flag, not whether the call was stopped.";
		case "governor":
			return "governor records allow and block as one event, so only checks are counted. It records no errors.";
		case "tribunal":
			return totals.errored > 0
				? "When tribunal can't decide, the stop goes ahead."
				: null;
		case "compass":
			return null;
	}
}

/** "customs flagged 2 · tribunal sent back 1", for a recent hold's row. */
export function holdSummary(holds: RecentHold["holds"]): string {
	return holds
		.map(
			({ gate, blocked, flagged }) =>
				`${gate} ${HELD[gate].verb} ${blocked + flagged}`,
		)
		.join(" · ");
}
