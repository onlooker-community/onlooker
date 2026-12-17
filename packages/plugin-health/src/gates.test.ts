import {
	EVENT_TYPE_ROLES,
	roleOf,
} from "@onlooker-community/schema/event-roles";
import { describe, expect, it } from "vitest";
import { GATE_TYPE_OUTCOMES, GATES, gateOutcomeOf, gateTallies } from "./gates";
import { pluginOf } from "./tallies";

const registered = Object.keys(EVENT_TYPE_ROLES);

describe("GATE_TYPE_OUTCOMES", () => {
	it("names every gate decision the spec's table names", () => {
		const decided = Object.entries(GATE_TYPE_OUTCOMES).filter(
			([, outcome]) => outcome !== null,
		);
		expect(Object.fromEntries(decided)).toEqual({
			"compass.check.failed": "blocked",
			"compass.check.passed": "passed",
			"compass.check.skipped": "skipped",
			"compass.check.overridden": "skipped",
			"compass.check.errored": "errored",
			"warden.gate.blocked": "blocked",
			"customs.destructive.flagged": "flagged",
			"customs.destructive.passed": "passed",
			"customs.egress.flagged": "flagged",
			"customs.egress.allowed": "skipped",
			"customs.check.failed": "errored",
			"tribunal.gate.blocked": "blocked",
			"tribunal.gate.passed": "passed",
			"tribunal.gate.skipped": "skipped",
			"tribunal.gate.errored": "errored",
			"governor.gate.checked": "checked",
		});
	});

	it("covers every registered type of the five gate plugins", () => {
		// The Record type already makes a missing gate type a compile error;
		// this is the same check at run time, against the built registry.
		const gateTypes = registered.filter((type) =>
			(GATES as readonly string[]).includes(pluginOf(type)),
		);
		expect(Object.keys(GATE_TYPE_OUTCOMES).sort()).toEqual(gateTypes.sort());
	});

	// The gate list is hand-kept, and a sixth gate plugin's types wouldn't
	// trip the Record's compile error, because they'd fall outside its
	// prefixes. Gates name their decision types `<plugin>.gate.*`, so a new
	// one shows up here.
	it("lists every plugin that registers a gate.* type", () => {
		const withGateTypes = new Set(
			registered.filter((type) => type.split(".")[1] === "gate").map(pluginOf),
		);
		for (const plugin of withGateTypes) {
			expect(GATES).toContain(plugin);
		}
	});

	// The Gates page and the Plugins page must agree on what an error is.
	// governor's ledger failing to write is a bookkeeping failure, not a
	// decision the gate couldn't make, so it is the one failed type left out.
	it("counts as errored exactly the gate plugins' failed types, less governor's ledger", () => {
		const errored = Object.entries(GATE_TYPE_OUTCOMES)
			.filter(([, outcome]) => outcome === "errored")
			.map(([type]) => type)
			.sort();
		const failed = Object.keys(GATE_TYPE_OUTCOMES)
			.filter((type) => roleOf(type) === "failed")
			.filter((type) => type !== "governor.ledger.write_failed")
			.sort();
		expect(errored).toEqual(failed);
	});
});

describe("gateOutcomeOf", () => {
	it("is the gate and outcome of a decision type", () => {
		expect(gateOutcomeOf("tribunal.gate.blocked")).toEqual({
			gate: "tribunal",
			outcome: "blocked",
		});
	});

	it("is undefined for a gate plugin's type that isn't a decision", () => {
		expect(gateOutcomeOf("warden.threat.detected")).toBeUndefined();
		expect(gateOutcomeOf("governor.ledger.write_failed")).toBeUndefined();
	});

	it("is undefined for an unregistered type or another plugin's", () => {
		expect(gateOutcomeOf("compass.check.invented")).toBeUndefined();
		expect(gateOutcomeOf("curator.scan.complete")).toBeUndefined();
	});

	it("doesn't read through Object.prototype", () => {
		expect(gateOutcomeOf("__proto__")).toBeUndefined();
		expect(gateOutcomeOf("constructor")).toBeUndefined();
	});
});

describe("gateTallies", () => {
	it("sums one session's decisions per gate", () => {
		const tallies = gateTallies({
			"compass.check.passed": 10,
			"compass.check.failed": 2,
			"compass.check.skipped": 3,
			"compass.check.overridden": 1,
			"compass.check.errored": 4,
			"customs.egress.flagged": 1,
			"customs.destructive.flagged": 2,
			"governor.gate.checked": 7,
			"warden.threat.detected": 5,
			"tool.file.read": 40,
		});

		expect(Object.fromEntries(tallies)).toEqual({
			compass: {
				blocked: 2,
				flagged: 0,
				passed: 10,
				skipped: 4,
				overridden: 1,
				errored: 4,
				checked: 0,
			},
			customs: {
				blocked: 0,
				flagged: 3,
				passed: 0,
				skipped: 0,
				overridden: 0,
				errored: 0,
				checked: 0,
			},
			governor: {
				blocked: 0,
				flagged: 0,
				passed: 0,
				skipped: 0,
				overridden: 0,
				errored: 0,
				checked: 7,
			},
		});
	});

	it("leaves out a gate whose only events aren't decisions", () => {
		expect(gateTallies({ "warden.threat.detected": 3 }).size).toBe(0);
	});

	it("is empty for a session with no per-type counts", () => {
		expect(gateTallies({}).size).toBe(0);
	});
});
