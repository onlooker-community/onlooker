/**
 * What each gate decided, from one session's per-type counts (ONL-371).
 *
 * The schema's roles count every gate decision as `output`, so a block and a
 * pass add up to the same number. This map splits them without changing what
 * a role means: the Plugins pages still read roles, and the Gates page reads
 * this. Shared by apps/api and apps/web, like pluginTallies, so the two can't
 * disagree. Why a list here rather than a schema role:
 * docs/superpowers/specs/2026-12-16-gates-page-design.md, section 2.
 *
 * Imported from the schema's subpaths, never its root: the root re-exports
 * the validator, which loads node:fs and cannot run in a browser or a Worker.
 */

import type { EventType } from "@onlooker-community/schema/event-types";
import { pluginOf } from "./tallies";

/**
 * The gate plugins, in the order the page shows them. Fixed so a gate doesn't
 * move around as its counts change.
 *
 * Hand-kept: a sixth gate plugin's types fall outside GateType's prefixes, so
 * the Record below can't catch it. gates.test.ts checks this list against
 * every plugin that registers a `<plugin>.gate.*` type.
 */
export const GATES = [
	"compass",
	"warden",
	"customs",
	"tribunal",
	"governor",
] as const;

export type Gate = (typeof GATES)[number];

/**
 * - `blocked`: stopped the call or the stop.
 * - `flagged`: asked, denied or only recorded; the type can't say which.
 * - `passed`: evaluated and let through.
 * - `skipped`: not evaluated.
 * - `errored`: the gate couldn't decide. Not "let through": compass's error
 *   policy can go either way, and the type doesn't say which.
 * - `checked`: decided, direction unknown, because it's in the payload.
 */
export const GATE_OUTCOMES = [
	"blocked",
	"flagged",
	"passed",
	"skipped",
	"errored",
	"checked",
] as const;

export type GateOutcome = (typeof GATE_OUTCOMES)[number];

type GateType = Extract<EventType, `${Gate}.${string}`>;

/**
 * The outcome of every registered type of the five gate plugins, or null for
 * a type that isn't a decision.
 *
 * Typed as a `Record` over the gate plugins' event types so that registering
 * one in packages/schema without deciding it here is a compile error.
 */
export const GATE_TYPE_OUTCOMES: Readonly<
	Record<GateType, GateOutcome | null>
> = {
	"compass.check.failed": "blocked",
	"compass.check.passed": "passed",
	"compass.check.skipped": "skipped",
	// The person typed "compass: proceed", so nothing was evaluated. Also
	// counted on its own: overriding a block is the signal compass exists for.
	"compass.check.overridden": "skipped",
	"compass.check.errored": "errored",
	// Not emitted: described in compass's design only.
	"compass.check.canceled": null,

	"warden.gate.blocked": "blocked",
	// A finding and the gate reopening, not decisions. warden emits nothing on
	// a clean call, so it has no passes.
	"warden.threat.detected": null,
	"warden.threat.cleared": null,

	"customs.destructive.flagged": "flagged",
	"customs.destructive.passed": "passed",
	// decision ask, deny or none; none is record-only and lets the call
	// through, so this is a flag and never a block.
	"customs.egress.flagged": "flagged",
	// A secret going to its own issuer. Skipped rather than passed: egress
	// emits nothing on a clean call, so it has no pass to count.
	"customs.egress.allowed": "skipped",
	"customs.check.failed": "errored",

	"tribunal.gate.blocked": "blocked",
	"tribunal.gate.passed": "passed",
	"tribunal.gate.skipped": "skipped",
	"tribunal.gate.errored": "errored",
	"tribunal.session.start": null,
	"tribunal.session.complete": null,
	"tribunal.session.resolved": null,
	"tribunal.iteration.start": null,
	"tribunal.actor.start": null,
	"tribunal.actor.complete": null,
	"tribunal.judge.start": null,
	"tribunal.verdict": null,
	"tribunal.meta.start": null,
	"tribunal.meta.complete": null,
	"tribunal.jury.empaneled": null,
	"tribunal.consensus.reached": null,
	"tribunal.dissent.recorded": null,
	"tribunal.nudge.shown": null,
	"tribunal.nudge.skipped": null,

	// decision allow or block is in the payload, which a session summary
	// doesn't keep.
	"governor.gate.checked": "checked",
	// The spend ledger failing to write: a failure, but not a decision the gate
	// couldn't make.
	"governor.ledger.write_failed": null,
	"governor.call.recorded": null,
	"governor.child.allocated": null,
	"governor.child.returned": null,
	"governor.budget.warning": null,
	"governor.budget.exceeded": null,
	"governor.session.complete": null,
	"governor.lock.stale_cleared": null,
};

/** A gate's decisions. `overridden` is also counted in `skipped`. */
export interface GateTally {
	blocked: number;
	flagged: number;
	passed: number;
	skipped: number;
	overridden: number;
	errored: number;
	checked: number;
}

export function emptyGateTally(): GateTally {
	return {
		blocked: 0,
		flagged: 0,
		passed: 0,
		skipped: 0,
		overridden: 0,
		errored: 0,
		checked: 0,
	};
}

// A Map rather than indexing the object: the type is whatever the event log
// carried, and "__proto__" would read through Object.prototype.
const OUTCOME_BY_TYPE = new Map<string, GateOutcome | null>(
	Object.entries(GATE_TYPE_OUTCOMES),
);

/**
 * The gate and outcome of a decision type, or undefined for anything else.
 * Takes a plain string because that is what a consumer holds.
 */
export function gateOutcomeOf(
	type: string,
): { gate: Gate; outcome: GateOutcome } | undefined {
	const outcome = OUTCOME_BY_TYPE.get(type);
	if (outcome == null) return undefined;
	return { gate: pluginOf(type) as Gate, outcome };
}

/** Each gate's decisions in one session; a gate with none is left out. */
export function gateTallies(
	countsByType: Record<string, number>,
): Map<Gate, GateTally> {
	const tallies = new Map<Gate, GateTally>();
	for (const [type, count] of Object.entries(countsByType)) {
		const decided = gateOutcomeOf(type);
		if (!decided) continue;

		const tally = tallies.get(decided.gate) ?? emptyGateTally();
		tally[decided.outcome] += count;
		if (type === "compass.check.overridden") tally.overridden += count;
		tallies.set(decided.gate, tally);
	}
	return tallies;
}
