import type { QualityCounts } from "@onlooker/plugin-health";
import { describe, expect, it } from "vitest";
import type { QualityWeek } from "../api/pluginsApi";
import {
	assayerClaims,
	assayerCountsLine,
	blockedLine,
	droppedNote,
	formatScore,
	periodQuality,
	qualityEmpty,
	qualityLead,
	scoreExplainer,
	scoreSpread,
	scoreWeekText,
	thresholdOf,
	tribunalCountsLine,
} from "./quality";

const WEEK_STARTS = Array.from({ length: 12 }, (_, i) =>
	new Date(Date.UTC(2026, 8, 21 + i * 7)).toISOString().slice(0, 10),
);

/** Twelve weeks, oldest first, with these counts in the given weeks. */
function weeks(byWeek: Record<number, QualityCounts> = {}): QualityWeek[] {
	return WEEK_STARTS.map((week_start, i) => ({
		week_start,
		sessions: byWeek[i] ? 1 : 0,
		counts: byWeek[i] ?? {},
	}));
}

describe("periodQuality", () => {
	it("sums the last four weeks and nothing before them", () => {
		const { sessions, counts } = periodQuality(
			weeks({
				7: { "tribunal.run.accepted": 100 },
				8: { "tribunal.run.accepted": 2, "tribunal.score.b7": 1 },
				11: { "tribunal.run.accepted": 3, "tribunal.score.b7": 2 },
			}),
		);
		expect(sessions).toBe(2);
		expect(counts["tribunal.run.accepted"]).toBe(5);
		expect(counts["tribunal.score.b7"]).toBe(3);
	});

	// The API sends these three as a max, a min and a max, not as sums, so
	// adding them would put the threshold at 1.5.
	it("keeps the highest iterations and the threshold's range, not their sums", () => {
		const { counts } = periodQuality(
			weeks({
				9: {
					"tribunal.iterations.sum": 4,
					"tribunal.iterations.max": 3,
					"tribunal.threshold.min": 750,
					"tribunal.threshold.max": 750,
				},
				10: {
					"tribunal.iterations.sum": 2,
					"tribunal.iterations.max": 2,
					"tribunal.threshold.min": 700,
					"tribunal.threshold.max": 800,
				},
			}),
		);
		expect(counts["tribunal.iterations.sum"]).toBe(6);
		expect(counts["tribunal.iterations.max"]).toBe(3);
		expect(counts["tribunal.threshold.min"]).toBe(700);
		expect(counts["tribunal.threshold.max"]).toBe(800);
	});

	it("leaves out what no week had, rather than writing a zero", () => {
		const { counts } = periodQuality(weeks());
		expect(counts).toEqual({});
	});
});

describe("scoreSpread", () => {
	it("reads the quartiles and median from the buckets, at bucket midpoints", () => {
		const spread = scoreSpread({
			"tribunal.score.b5": 1,
			"tribunal.score.b7": 2,
			"tribunal.score.b9": 1,
		});
		expect(spread?.p25).toBeCloseTo(0.55);
		expect(spread?.median).toBeCloseTo(0.75);
		expect(spread?.p75).toBeCloseTo(0.75);
		expect(spread?.scored).toBe(4);
	});

	// A week with no scored run draws nothing, not a zero.
	it("is null for a week with no scores, even one with runs", () => {
		expect(scoreSpread({})).toBeNull();
		expect(scoreSpread({ "tribunal.run.aborted": 2 })).toBeNull();
	});
});

describe("thresholdOf", () => {
	it("gives the threshold as a score, and the range when runs differed", () => {
		expect(
			thresholdOf({
				"tribunal.threshold.min": 750,
				"tribunal.threshold.max": 750,
			}),
		).toEqual({ min: 0.75, max: 0.75 });
		expect(
			thresholdOf({
				"tribunal.threshold.min": 700,
				"tribunal.threshold.max": 800,
			}),
		).toEqual({ min: 0.7, max: 0.8 });
	});

	it("is null when no run carried one", () => {
		expect(thresholdOf({ "tribunal.run.accepted": 1 })).toBeNull();
	});
});

describe("formatScore", () => {
	it("gives two places, so a bucket midpoint isn't rounded into the next", () => {
		expect(formatScore(0.85)).toBe("0.85");
		expect(formatScore(0.7)).toBe("0.70");
	});
});

describe("tribunalCountsLine", () => {
	it("gives accepted of all runs, then the other outcomes", () => {
		expect(
			tribunalCountsLine({
				"tribunal.run.accepted": 9,
				"tribunal.run.rejected": 2,
				"tribunal.run.exhausted_iterations": 1,
			}),
		).toBe("Accepted 9 of 12 runs · 2 rejected · 1 ran out of iterations");
	});

	it("adds aborted and other only when there were some", () => {
		expect(
			tribunalCountsLine({
				"tribunal.run.accepted": 1,
				"tribunal.run.aborted": 1,
				"tribunal.run.other": 2,
			}),
		).toBe(
			"Accepted 1 of 4 runs · 0 rejected · 0 ran out of iterations · 1 aborted · 2 other outcomes",
		);
	});

	it("says no runs rather than accepted 0 of 0", () => {
		expect(tribunalCountsLine({})).toBe("No runs");
	});
});

describe("blockedLine", () => {
	it("summarizes the reasons the gate sent a stop back", () => {
		expect(
			blockedLine({
				"tribunal.blocked.low_score": 2,
				"tribunal.blocked.dissent_unresolved": 1,
				"tribunal.blocked.other": 1,
			}),
		).toBe(
			"Sent back 4 stops: 2 for a low score, 1 for unresolved dissent and 1 for another reason.",
		);
		expect(blockedLine({ "tribunal.blocked.meta_override": 1 })).toBe(
			"Sent back 1 stop: 1 for a meta-judge override.",
		);
	});

	it("is null when nothing was sent back", () => {
		expect(blockedLine({ "tribunal.run.accepted": 3 })).toBeNull();
	});
});

describe("assayerClaims and assayerCountsLine", () => {
	const counts: QualityCounts = {
		"assayer.audit.clean": 4,
		"assayer.audit.contradictions_found": 1,
		"assayer.claims.total": 14,
		"assayer.claims.corroborated": 9,
		"assayer.claims.contradicted": 1,
		"assayer.claims.unverified": 3,
	};

	// Claims under assayer's confidence floor are skipped before checking.
	it("counts the claims no check reached", () => {
		expect(assayerClaims(counts)).toEqual({
			total: 14,
			corroborated: 9,
			contradicted: 1,
			unverified: 3,
			unchecked: 1,
			audits: 5,
		});
	});

	it("gives corroborated of all claims, then the rest", () => {
		expect(assayerCountsLine(counts)).toBe(
			"9 of 14 claims corroborated · 1 contradicted · 3 unverified · 1 not checked",
		);
	});

	it("leaves out not checked when every claim was checked", () => {
		expect(
			assayerCountsLine({
				"assayer.claims.total": 2,
				"assayer.claims.corroborated": 2,
			}),
		).toBe("2 of 2 claims corroborated · 0 contradicted · 0 unverified");
	});

	it("says what there was when there were no claims", () => {
		expect(assayerCountsLine({ "assayer.audit.nothing_to_verify": 3 })).toBe(
			"No claims in 3 audits",
		);
		expect(assayerCountsLine({})).toBe("No audits");
	});
});

describe("qualityLead", () => {
	it("gives tribunal's accepts, its median score and the threshold", () => {
		expect(
			qualityLead(
				"tribunal",
				weeks({
					10: {
						"tribunal.run.accepted": 9,
						"tribunal.run.rejected": 3,
						"tribunal.score.b6": 3,
						"tribunal.score.b8": 9,
						"tribunal.threshold.min": 750,
						"tribunal.threshold.max": 750,
					},
				}),
			),
		).toBe(
			"tribunal accepted 9 of 12 runs in the last 4 weeks. Their median final score was about 0.85, against a threshold of 0.75.",
		);
	});

	it("names the range when runs used different thresholds", () => {
		expect(
			qualityLead(
				"tribunal",
				weeks({
					11: {
						"tribunal.run.accepted": 1,
						"tribunal.score.b8": 1,
						"tribunal.threshold.min": 700,
						"tribunal.threshold.max": 800,
					},
				}),
			),
		).toContain("against thresholds from 0.70 to 0.80.");
	});

	it("leaves the score out when no run was scored", () => {
		expect(
			qualityLead("tribunal", weeks({ 11: { "tribunal.run.aborted": 2 } })),
		).toBe("tribunal accepted 0 of 2 runs in the last 4 weeks.");
	});

	it("says tribunal judged nothing lately when its runs were earlier", () => {
		expect(
			qualityLead("tribunal", weeks({ 0: { "tribunal.run.accepted": 3 } })),
		).toBe("tribunal judged no runs in the last 4 weeks.");
	});

	it("gives assayer's corroborated claims and the ones not checked", () => {
		expect(
			qualityLead(
				"assayer",
				weeks({
					11: {
						"assayer.audit.clean": 5,
						"assayer.claims.total": 14,
						"assayer.claims.corroborated": 9,
						"assayer.claims.contradicted": 1,
						"assayer.claims.unverified": 3,
					},
				}),
			),
		).toBe(
			"assayer corroborated 9 of 14 claims in the last 4 weeks. 1 was contradicted, 3 stayed unverified and 1 wasn't checked.",
		);
	});

	it("says every claim was checked when none were skipped", () => {
		expect(
			qualityLead(
				"assayer",
				weeks({
					11: {
						"assayer.audit.clean": 1,
						"assayer.claims.total": 2,
						"assayer.claims.corroborated": 2,
					},
				}),
			),
		).toBe(
			"assayer corroborated 2 of 2 claims in the last 4 weeks. 0 were contradicted, 0 stayed unverified and every claim was checked.",
		);
	});

	it("says when assayer audited but found nothing to check", () => {
		expect(
			qualityLead(
				"assayer",
				weeks({ 11: { "assayer.audit.nothing_to_verify": 3 } }),
			),
		).toBe(
			"assayer audited 3 times in the last 4 weeks and found no claims to check.",
		);
		expect(
			qualityLead("assayer", weeks({ 0: { "assayer.audit.clean": 1 } })),
		).toBe("assayer finished no audits in the last 4 weeks.");
	});
});

// assayer's `clean` verdict also covers "only unverified claims" (the design's
// section 1), so a clean audit may have verified nothing. The copy charts and
// counts claims, and never calls an audit, or its claims, verified.
describe("the clean verdict is never called verified", () => {
	it("holds for every assayer sentence, even when every audit was clean", () => {
		const onlyUnverified: QualityCounts = {
			"assayer.audit.clean": 6,
			"assayer.claims.total": 6,
			"assayer.claims.unverified": 6,
		};
		const allClean: QualityCounts = {
			"assayer.audit.clean": 3,
			"assayer.claims.total": 3,
			"assayer.claims.corroborated": 3,
		};
		const copy = [onlyUnverified, allClean, {}]
			.flatMap((counts) => [
				qualityLead("assayer", weeks({ 11: counts })),
				assayerCountsLine(counts),
				droppedNote("assayer", { ...counts, "assayer.dropped": 1 }) ?? "",
			])
			.concat(qualityEmpty("assayer"))
			.join("\n");
		expect(copy).not.toMatch(/(?<!un)verified/i);
		expect(copy).not.toMatch(/\bclean\b/i);
	});
});

describe("qualityEmpty", () => {
	// null can mean the switch is off or that it's on and nothing was judged;
	// the page can't tell which, so the copy names both.
	it("names both reasons there could be nothing", () => {
		expect(qualityEmpty("tribunal")).toBe(
			"If it's on, tribunal hasn't judged a run in the last 12 weeks.",
		);
		expect(qualityEmpty("assayer")).toBe(
			"If it's on, assayer hasn't finished an audit in the last 12 weeks.",
		);
	});
});

describe("droppedNote", () => {
	it("says how many values failed a check, only when some did", () => {
		expect(droppedNote("tribunal", { "tribunal.dropped": 2 })).toBe(
			"2 values from tribunal failed a check on the machine and weren't counted.",
		);
		expect(droppedNote("assayer", { "assayer.dropped": 1 })).toBe(
			"1 audit failed a check on the machine and wasn't counted.",
		);
		expect(droppedNote("tribunal", {})).toBeNull();
	});
});

describe("scoreExplainer and scoreWeekText", () => {
	it("says scores are approximate to a tenth", () => {
		expect(scoreExplainer()).toMatch(/approximate to a tenth/);
	});

	// The Stop gate decides from the judge's own pass, so the copy mustn't
	// say a score over the line was accepted.
	it("never says a score over the line means accepted", () => {
		expect(scoreExplainer()).toMatch(/isn't always an accept/);
	});

	it("words one week's spread, threshold and scored runs", () => {
		expect(
			scoreWeekText({
				"tribunal.score.b7": 1,
				"tribunal.score.b8": 2,
				"tribunal.threshold.min": 700,
				"tribunal.threshold.max": 800,
			}),
		).toBe(
			"Median about 0.85 · middle half 0.75 to 0.85 · threshold 0.70 to 0.80 · 3 scored runs",
		);
		expect(
			scoreWeekText({
				"tribunal.score.b7": 1,
				"tribunal.threshold.min": 750,
				"tribunal.threshold.max": 750,
			}),
		).toBe(
			"Median about 0.75 · middle half 0.75 to 0.75 · threshold 0.75 · 1 scored run",
		);
		expect(scoreWeekText({ "tribunal.run.aborted": 1 })).toBe("No scored runs");
	});
});
