import type { TLesson } from "@onlooker-community/lesson-contract";
import { describe, expect, it } from "vitest";
import { checkCrossFieldRules } from "./rules.js";

/** A lesson that violates nothing, so each test can break exactly one thing. */
function validLesson(overrides: Partial<TLesson> = {}): TLesson {
	return {
		id: "01KZ45MKAM734ZS7JK24D2DK0R",
		schema_version: 2,
		claim: "Pin rollup when vite is below 6",
		rationale: "The bundled rollup version drifts",
		evidence: { artifact_ids: [], resolution: "pinned rollup to 3.29.4" },
		applies_to: {
			stack: ["vite"],
			scope: { kind: "versioned", versions: { vite: "<6" } },
			file_patterns: [],
			task_kinds: [],
		},
		visibility: "private",
		consensus: { judges: 3, agreed: 2, decided_at: "2026-08-22T00:00:00.000Z" },
		status: "active",
		superseded_by: null,
		source: "local",
		author_key: "a".repeat(32),
		promoted_at: "2026-08-22T00:00:00.000Z",
		...overrides,
	} as TLesson;
}

describe("a lesson that violates nothing", () => {
	it("produces no violations", () => {
		expect(checkCrossFieldRules(validLesson())).toEqual([]);
	});
});

// Rule 1 - delegated from ZConsensus in lesson.ts.
describe("consensus.agreed <= consensus.judges", () => {
	it("rejects more agreement than judges", () => {
		const violations = checkCrossFieldRules(
			validLesson({
				consensus: {
					judges: 2,
					agreed: 3,
					decided_at: "2026-08-22T00:00:00.000Z",
				},
			}),
		);

		expect(violations).toHaveLength(1);
		expect(violations[0].rule).toBe("consensus_agreed_within_judges");
	});

	it("allows unanimous agreement", () => {
		expect(
			checkCrossFieldRules(
				validLesson({
					consensus: {
						judges: 3,
						agreed: 3,
						decided_at: "2026-08-22T00:00:00.000Z",
					},
				}),
			),
		).toEqual([]);
	});
});

// Rule 2 - delegated from ZAppliesTo in applies-to.ts. This matters more than
// it looks: a versions key naming something absent from stack means the lesson
// either never matches or the constraint is silently skipped, and skipping it
// yields a lesson that never expires.
describe("every versions key names a stack entry", () => {
	it("rejects a key that is not in stack", () => {
		const violations = checkCrossFieldRules(
			validLesson({
				applies_to: {
					stack: ["vite"],
					scope: { kind: "versioned", versions: { nothing: "<6" } },
					file_patterns: [],
					task_kinds: [],
				},
			}),
		);

		expect(violations).toHaveLength(1);
		expect(violations[0].rule).toBe("versions_key_in_stack");
	});

	it("ignores the rule for a version-independent lesson", () => {
		expect(
			checkCrossFieldRules(
				validLesson({
					applies_to: {
						stack: ["vite"],
						scope: {
							kind: "version_independent",
							justification: "This is about a config file name",
						},
						file_patterns: [],
						task_kinds: [],
					},
				}),
			),
		).toEqual([]);
	});
});

// Rule 3 - delegated from the VERSION_RANGE comment in primitives.ts, which
// says rejecting an inverted range "means comparing magnitudes, which a regex
// cannot do" and belongs in server-side ingest. This is that ingest.
describe("a two-sided range admits at least one version", () => {
	it("rejects an inverted range", () => {
		const violations = checkCrossFieldRules(
			validLesson({
				applies_to: {
					stack: ["vite"],
					scope: { kind: "versioned", versions: { vite: ">6 <2" } },
					file_patterns: [],
					task_kinds: [],
				},
			}),
		);

		expect(violations).toHaveLength(1);
		expect(violations[0].rule).toBe("range_admits_a_version");
	});

	// Wider than "not inverted", deliberately: >=4 <4 is not inverted and still
	// matches nothing, which is the same defect by a different route.
	it("rejects an empty range whose bounds are equal", () => {
		const violations = checkCrossFieldRules(
			validLesson({
				applies_to: {
					stack: ["vite"],
					scope: { kind: "versioned", versions: { vite: ">=4 <4" } },
					file_patterns: [],
					task_kinds: [],
				},
			}),
		);

		expect(violations[0].rule).toBe("range_admits_a_version");
	});

	// The equal-bounds case depends on BOTH comparators, not just the upper
	// one: >=4 <4 and >=4 <=4 above only ever vary the upper bound, so a
	// rule that ignored lowerOperator entirely would still pass both. These
	// two hold the upper bound fixed and vary the lower bound instead, so a
	// rule that ignores the lower comparator fails here.
	it("rejects an empty range with a strict lower bound and an inclusive upper bound", () => {
		const violations = checkCrossFieldRules(
			validLesson({
				applies_to: {
					stack: ["vite"],
					scope: { kind: "versioned", versions: { vite: ">4 <=4" } },
					file_patterns: [],
					task_kinds: [],
				},
			}),
		);

		expect(violations[0].rule).toBe("range_admits_a_version");
	});

	it("rejects an empty range with a strict lower bound and a strict upper bound", () => {
		const violations = checkCrossFieldRules(
			validLesson({
				applies_to: {
					stack: ["vite"],
					scope: { kind: "versioned", versions: { vite: ">4 <4" } },
					file_patterns: [],
					task_kinds: [],
				},
			}),
		);

		expect(violations[0].rule).toBe("range_admits_a_version");
	});

	it("allows an inclusive range pinning one version", () => {
		expect(
			checkCrossFieldRules(
				validLesson({
					applies_to: {
						stack: ["vite"],
						scope: { kind: "versioned", versions: { vite: ">=4 <=4" } },
						file_patterns: [],
						task_kinds: [],
					},
				}),
			),
		).toEqual([]);
	});

	it("allows a normal two-sided range", () => {
		expect(
			checkCrossFieldRules(
				validLesson({
					applies_to: {
						stack: ["vite"],
						scope: { kind: "versioned", versions: { vite: ">=4 <6" } },
						file_patterns: [],
						task_kinds: [],
					},
				}),
			),
		).toEqual([]);
	});

	it("allows a single-sided range, which can never be empty", () => {
		expect(
			checkCrossFieldRules(
				validLesson({
					applies_to: {
						stack: ["vite"],
						scope: { kind: "versioned", versions: { vite: "<6" } },
						file_patterns: [],
						task_kinds: [],
					},
				}),
			),
		).toEqual([]);
	});
});

// Each rule is reported independently, so a client fixing one does not
// discover the next on the following round trip.
describe("multiple violations", () => {
	it("reports all of them at once", () => {
		const violations = checkCrossFieldRules(
			validLesson({
				consensus: {
					judges: 1,
					agreed: 5,
					decided_at: "2026-08-22T00:00:00.000Z",
				},
				applies_to: {
					stack: ["vite"],
					scope: { kind: "versioned", versions: { nothing: ">6 <2" } },
					file_patterns: [],
					task_kinds: [],
				},
			}),
		);

		expect(violations.map((v) => v.rule).sort()).toEqual([
			"consensus_agreed_within_judges",
			"range_admits_a_version",
			"versions_key_in_stack",
		]);
	});
});

/**
 * The public tier's admission bar.
 *
 * A split jury is fine for a lesson only its author reads - they know what
 * they trust. A public lesson reaches anonymous readers who cannot see the
 * jury at all, cannot ask the author, and have no way to weigh "two of three
 * agreed" against their own situation. It also cannot be un-published: the
 * only control is a retraction, which leaves a browser-cache floor behind it.
 *
 * So unanimity is required where it is irreversible and optional where it is
 * not. Chosen as the conservative direction deliberately - relaxing this
 * later costs nothing, while tightening it cannot reach lessons that already
 * went out.
 */
describe("a public lesson needs a unanimous jury", () => {
	it("rejects a public lesson the jury was split on", () => {
		const violations = checkCrossFieldRules(
			validLesson({
				visibility: "public",
				consensus: {
					judges: 3,
					agreed: 2,
					decided_at: "2026-08-22T00:00:00.000Z",
				},
			}),
		);

		expect(violations.map((v) => v.rule)).toEqual(["public_needs_unanimity"]);
	});

	it("accepts a public lesson every judge agreed on", () => {
		expect(
			checkCrossFieldRules(
				validLesson({
					visibility: "public",
					consensus: {
						judges: 3,
						agreed: 3,
						decided_at: "2026-08-22T00:00:00.000Z",
					},
				}),
			),
		).toEqual([]);
	});

	// The bar is the public tier's, not everyone's. A split jury is the
	// default case for a private lesson and must stay unremarkable.
	it("leaves a split jury alone on a private lesson", () => {
		expect(
			checkCrossFieldRules(
				validLesson({
					visibility: "private",
					consensus: {
						judges: 3,
						agreed: 1,
						decided_at: "2026-08-22T00:00:00.000Z",
					},
				}),
			),
		).toEqual([]);
	});

	// agreed > judges is incoherent at any tier, and saying "not unanimous"
	// about it would describe the wrong defect. The existing rule owns it.
	it("calls impossible agreement what it is, even on a public lesson", () => {
		const violations = checkCrossFieldRules(
			validLesson({
				visibility: "public",
				consensus: {
					judges: 2,
					agreed: 5,
					decided_at: "2026-08-22T00:00:00.000Z",
				},
			}),
		);

		expect(violations.map((v) => v.rule)).toEqual([
			"consensus_agreed_within_judges",
		]);
	});
});

describe("only a private lesson may skip the jury", () => {
	const unjudged = {
		judges: 0,
		agreed: 0,
		decided_at: "2026-08-22T00:00:00.000Z",
	};

	it("accepts a private lesson no jury judged", () => {
		expect(
			checkCrossFieldRules(
				validLesson({ visibility: "private", consensus: unjudged }),
			),
		).toEqual([]);
	});

	it("rejects an org lesson no jury judged", () => {
		expect(
			checkCrossFieldRules(
				validLesson({ visibility: "org", consensus: unjudged }),
			).map((v) => v.rule),
		).toEqual(["shared_needs_a_jury"]);
	});

	// 0 of 0 agreed is not a split, so public_needs_unanimity alone would let
	// this through.
	it("rejects a public lesson no jury judged", () => {
		expect(
			checkCrossFieldRules(
				validLesson({ visibility: "public", consensus: unjudged }),
			).map((v) => v.rule),
		).toEqual(["shared_needs_a_jury"]);
	});
});

// Rules delegated from ZEvidence in evidence.ts.
describe("observed versions", () => {
	const ev = (extra: object) =>
		({ ...validLesson().evidence, ...extra }) as TLesson["evidence"];
	const rules = (lesson: TLesson) =>
		checkCrossFieldRules(lesson).map((v) => v.rule);

	it("accepts observations keyed by stack entries", () => {
		expect(
			checkCrossFieldRules(
				validLesson({
					evidence: ev({
						observed_on: {
							vite: {
								version: "5.4.21",
								source: "lockfile",
								basis: "session_commit",
							},
						},
						unresolved: [],
					}),
				}),
			),
		).toEqual([]);
	});

	it("rejects an observation for something not in the stack", () => {
		expect(
			rules(
				validLesson({
					evidence: ev({
						observed_on: {
							react: { version: "18.2.0", source: "lockfile", basis: "head" },
						},
					}),
				}),
			),
		).toEqual(["observed_key_in_stack"]);
	});

	it("rejects an unresolved entry not in the stack", () => {
		expect(
			rules(validLesson({ evidence: ev({ unresolved: ["Sentry"] }) })),
		).toEqual(["unresolved_in_stack"]);
	});

	it("rejects an entry both observed and unresolved", () => {
		expect(
			rules(
				validLesson({
					evidence: ev({
						observed_on: {
							vite: { version: "5.4.21", source: "lockfile", basis: "head" },
						},
						unresolved: ["vite"],
					}),
				}),
			),
		).toEqual(["observed_and_unresolved_disjoint"]);
	});

	it("reports a repeated unresolved entry once", () => {
		expect(
			rules(
				validLesson({
					evidence: ev({
						observed_on: {
							vite: { version: "5.4.21", source: "lockfile", basis: "head" },
						},
						unresolved: ["vite", "vite"],
					}),
				}),
			),
		).toEqual(["observed_and_unresolved_disjoint"]);
	});

	describe("on a no_stack lesson", () => {
		const noStack = (evidence: object) =>
			validLesson({
				applies_to: {
					stack: [],
					scope: { kind: "no_stack" },
					file_patterns: [],
					task_kinds: [],
				},
				evidence: ev(evidence),
			} as Partial<TLesson>);

		it("rejects an observation, since there is no stack to key it", () => {
			expect(
				rules(
					noStack({
						observed_on: {
							vite: { version: "5.4.21", source: "lockfile", basis: "head" },
						},
					}),
				),
			).toEqual(["observed_key_in_stack"]);
		});

		it("rejects an unresolved entry", () => {
			expect(rules(noStack({ unresolved: ["Sentry"] }))).toEqual([
				"unresolved_in_stack",
			]);
		});
	});
});
