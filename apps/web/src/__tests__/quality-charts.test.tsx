import type { QualityCounts } from "@onlooker/plugin-health";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { QualityWeek } from "../api/pluginsApi";
import {
	AssayerClaimChart,
	TribunalOutcomeChart,
	TribunalScoreChart,
} from "../components/QualityCharts";

function week(week_start: string, counts: QualityCounts = {}): QualityWeek {
	return {
		week_start,
		sessions: Object.keys(counts).length > 0 ? 1 : 0,
		counts,
	};
}

const segmentsOf = (container: HTMLElement) =>
	Array.from(container.querySelectorAll("[data-segment]")).map((el) =>
		el.getAttribute("data-segment"),
	);

const fillOf = (container: HTMLElement, segment: string) =>
	container.querySelector(`[data-segment=${segment}]`)?.getAttribute("fill");

const TRIBUNAL: QualityWeek[] = [
	week("2026-11-16"),
	week("2026-11-23", {
		"tribunal.run.accepted": 3,
		"tribunal.run.rejected": 1,
	}),
	week("2026-11-30", {
		"tribunal.run.accepted": 1,
		"tribunal.run.exhausted_iterations": 2,
		"tribunal.run.aborted": 1,
	}),
];

describe("TribunalOutcomeChart", () => {
	// The bars are aria-hidden; this table is what a screen reader gets.
	it("gives every week a row with its outcomes and runs", () => {
		render(<TribunalOutcomeChart weeks={TRIBUNAL} />);
		const table = screen.getByRole("table", {
			name: "tribunal's runs by week",
		});
		const rows = within(table).getAllByRole("row").slice(1);
		expect(rows.map((r) => r.textContent)).toEqual([
			expect.stringContaining("No runs"),
			expect.stringMatching(/Accepted 3 · Rejected 1 · 4 runs/),
			expect.stringMatching(
				/Accepted 1 · Ran out of iterations 2 · Aborted 1 · 4 runs/,
			),
		]);
	});

	it("stacks each outcome and puts the run count under each bar", () => {
		const { container } = render(<TribunalOutcomeChart weeks={TRIBUNAL} />);
		expect(segmentsOf(container)).toEqual([
			"accepted",
			"rejected",
			"accepted",
			"exhausted_iterations",
			"aborted",
		]);
		expect(
			Array.from(container.querySelectorAll("[data-testid=bar-count]")).map(
				(el) => el.textContent,
			),
		).toEqual(["0", "4", "4"]);
	});

	it("draws other, and names it in the legend, only when there was some", () => {
		const { container, unmount } = render(
			<TribunalOutcomeChart weeks={TRIBUNAL} />,
		);
		expect(segmentsOf(container)).not.toContain("other");
		expect(container.querySelector("figcaption")).not.toHaveTextContent(
			"Other",
		);
		unmount();

		const withOther = render(
			<TribunalOutcomeChart
				weeks={[week("2026-11-30", { "tribunal.run.other": 2 })]}
			/>,
		);
		expect(segmentsOf(withOther.container)).toEqual(["other"]);
		expect(withOther.container.querySelector("figcaption")).toHaveTextContent(
			"Other",
		);
	});

	// Accepted reads as good and rejected as bad; each gets its own token and
	// its own words in the legend, so neither rests on color alone.
	it("gives every outcome its own token and its words in the legend", () => {
		const { container } = render(<TribunalOutcomeChart weeks={TRIBUNAL} />);
		const fills = [
			"accepted",
			"rejected",
			"exhausted_iterations",
			"aborted",
		].map((s) => fillOf(container, s));
		expect(new Set(fills).size).toBe(4);
		for (const fill of fills) expect(fill).toMatch(/^var\(--/);
		const legend = container.querySelector("figcaption");
		for (const words of [
			"Accepted",
			"Rejected",
			"Ran out of iterations",
			"Aborted",
		]) {
			expect(legend).toHaveTextContent(words);
		}
	});
});

const SCORES: QualityWeek[] = [
	week("2026-11-16"),
	// Runs, but none scored: still nothing to draw.
	week("2026-11-23", { "tribunal.run.aborted": 2 }),
	week("2026-11-30", {
		"tribunal.run.accepted": 3,
		"tribunal.score.b7": 1,
		"tribunal.score.b8": 2,
		"tribunal.threshold.min": 750,
		"tribunal.threshold.max": 750,
	}),
	week("2026-12-07", {
		"tribunal.run.accepted": 1,
		"tribunal.score.b6": 1,
		"tribunal.threshold.min": 700,
		"tribunal.threshold.max": 800,
	}),
	// Scored, but no threshold carried: a score and no line.
	week("2026-12-14", {
		"tribunal.run.accepted": 1,
		"tribunal.score.b9": 1,
	}),
];

describe("TribunalScoreChart", () => {
	it("gives every week a row that says the scores are approximate", () => {
		render(<TribunalScoreChart weeks={SCORES} />);
		const table = screen.getByRole("table", {
			name: /tribunal's final score by week.*approximate to a tenth/,
		});
		const rows = within(table).getAllByRole("row").slice(1);
		expect(rows.map((r) => r.textContent)).toEqual([
			expect.stringContaining("No scored runs"),
			expect.stringContaining("No scored runs"),
			expect.stringContaining(
				"Median about 0.85 · middle half 0.75 to 0.85 · threshold 0.75 · 3 scored runs",
			),
			expect.stringContaining("threshold 0.70 to 0.80"),
			expect.stringContaining("Median about 0.95"),
		]);
	});

	// A week with no scored run draws nothing, not a zero.
	it("draws a median and a middle half only for weeks with scores", () => {
		const { container } = render(<TribunalScoreChart weeks={SCORES} />);
		const medians = container.querySelectorAll("[data-mark=median]");
		expect(medians).toHaveLength(3);
		expect(container.querySelectorAll("[data-mark=spread]")).toHaveLength(3);
		expect(
			Array.from(medians).map((el) => el.getAttribute("data-week")),
		).toEqual(["2026-11-30", "2026-12-07", "2026-12-14"]);
	});

	it("draws the threshold line where runs carried one, and a band only when it varied", () => {
		const { container } = render(<TribunalScoreChart weeks={SCORES} />);
		const lines = container.querySelectorAll("[data-mark=threshold]");
		expect(Array.from(lines).map((el) => el.getAttribute("data-week"))).toEqual(
			["2026-11-30", "2026-12-07"],
		);
		const bands = container.querySelectorAll("[data-mark=threshold-band]");
		expect(Array.from(bands).map((el) => el.getAttribute("data-week"))).toEqual(
			["2026-12-07"],
		);
	});

	it("draws no threshold band when no week's threshold varied", () => {
		const { container } = render(
			<TribunalScoreChart weeks={SCORES.slice(0, 3)} />,
		);
		expect(
			container.querySelectorAll("[data-mark=threshold-band]"),
		).toHaveLength(0);
		expect(container.querySelector("figcaption")).not.toHaveTextContent("band");
	});

	it("puts a higher score higher on the chart", () => {
		const { container } = render(<TribunalScoreChart weeks={SCORES} />);
		const y = (weekStart: string) =>
			Number(
				container
					.querySelector(`[data-mark=median][data-week="${weekStart}"]`)
					?.getAttribute("cy"),
			);
		expect(y("2026-12-14")).toBeLessThan(y("2026-11-30"));
		expect(y("2026-11-30")).toBeLessThan(y("2026-12-07"));
	});
});

const ASSAYER: QualityWeek[] = [
	week("2026-11-23"),
	week("2026-11-30", {
		"assayer.audit.clean": 4,
		"assayer.audit.contradictions_found": 1,
		"assayer.claims.total": 14,
		"assayer.claims.corroborated": 9,
		"assayer.claims.contradicted": 1,
		"assayer.claims.unverified": 3,
	}),
	week("2026-12-07", { "assayer.audit.nothing_to_verify": 2 }),
];

describe("AssayerClaimChart", () => {
	it("gives every week a row with its claims, the ones not checked, and audits", () => {
		render(<AssayerClaimChart weeks={ASSAYER} />);
		const table = screen.getByRole("table", {
			name: "assayer's claims by week",
		});
		const rows = within(table).getAllByRole("row").slice(1);
		expect(rows.map((r) => r.textContent)).toEqual([
			expect.stringContaining("No audits"),
			expect.stringMatching(
				/Corroborated 9 · Contradicted 1 · Unverified 3 · 1 not checked · 5 audits/,
			),
			expect.stringMatching(/No claims · 2 audits/),
		]);
	});

	it("stacks the three checked kinds and puts the audit count under each bar", () => {
		const { container } = render(<AssayerClaimChart weeks={ASSAYER} />);
		expect(segmentsOf(container)).toEqual([
			"corroborated",
			"contradicted",
			"unverified",
		]);
		expect(
			Array.from(container.querySelectorAll("[data-testid=bar-count]")).map(
				(el) => el.textContent,
			),
		).toEqual(["0", "5", "2"]);
		const fills = ["corroborated", "contradicted", "unverified"].map((s) =>
			fillOf(container, s),
		);
		expect(new Set(fills).size).toBe(3);
	});

	// A corroborated claim and an accepted run are both the good outcome, and
	// read the same color on both pages; likewise contradicted and rejected.
	it("colors corroborated as accepted and contradicted as rejected", () => {
		const assayer = render(<AssayerClaimChart weeks={ASSAYER} />).container;
		const tribunal = render(
			<TribunalOutcomeChart weeks={TRIBUNAL} />,
		).container;
		expect(fillOf(assayer, "corroborated")).toBe(fillOf(tribunal, "accepted"));
		expect(fillOf(assayer, "contradicted")).toBe(fillOf(tribunal, "rejected"));
	});

	it("never calls a claim or an audit verified", () => {
		const { container } = render(<AssayerClaimChart weeks={ASSAYER} />);
		expect(container.textContent).not.toMatch(/(?<!un)verified/i);
		expect(container.textContent).not.toMatch(/\bclean\b/i);
	});
});
