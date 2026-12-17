import { emptyGateTally } from "@onlooker/plugin-health";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { GateWeek } from "../api/gatesApi";
import GateWeekChart from "../components/GateWeekChart";

function week(week_start: string, counts: Partial<GateWeek>): GateWeek {
	return { week_start, sessions: 0, ...emptyGateTally(), ...counts };
}

const WEEKS: GateWeek[] = [
	week("2026-11-16", {}),
	week("2026-11-23", { sessions: 3, blocked: 2, passed: 30, skipped: 1 }),
	week("2026-11-30", { sessions: 1, passed: 4, errored: 200 }),
];

describe("GateWeekChart", () => {
	// The bars are aria-hidden; this table is what a screen reader gets.
	it("gives every week a row with its decisions and errors", () => {
		render(<GateWeekChart gate="compass" weeks={WEEKS} />);
		const table = screen.getByRole("table", {
			name: "compass's decisions by week",
		});
		const rows = within(table).getAllByRole("row").slice(1);

		expect(rows.map((r) => r.textContent)).toEqual([
			expect.stringContaining("No decisions"),
			expect.stringMatching(/Held 2.*Passed 30.*Skipped 1.*3 sessions/),
			expect.stringMatching(/Passed 4.*Couldn't decide 200.*1 session/),
		]);
	});

	// 200 errors stacked on 4 passes would flatten them to a sliver, so errors
	// are a number under the bar, never a segment of it.
	it("keeps errors out of the stack and names them under the bar", () => {
		const { container } = render(
			<GateWeekChart gate="compass" weeks={WEEKS} />,
		);
		const segments = Array.from(
			container.querySelectorAll("[data-segment]"),
		).map((el) => el.getAttribute("data-segment"));
		expect(segments).not.toContain("errored");
		expect(
			container.querySelectorAll("[data-testid=errored-count]"),
		).toHaveLength(1);
		expect(
			container.querySelector("[data-testid=errored-count]")?.textContent,
		).toBe("200");
	});

	// Held was once --teal beside a --heat-high pass, and a hold couldn't be
	// told from a pass on the page.
	it("draws a hold in a different color from a pass or a skip", () => {
		const { container } = render(
			<GateWeekChart gate="compass" weeks={WEEKS} />,
		);
		const fill = (segment: string) =>
			container
				.querySelector(`[data-segment=${segment}]`)
				?.getAttribute("fill");
		expect(fill("held")).toBe("var(--plate-gold)");
		expect(new Set([fill("held"), fill("passed"), fill("skipped")]).size).toBe(
			3,
		);
	});

	it("draws governor as checks, not a blocked and passed stack", () => {
		const { container } = render(
			<GateWeekChart
				gate="governor"
				weeks={[week("2026-11-30", { sessions: 1, checked: 9 })]}
			/>,
		);
		const segments = Array.from(
			container.querySelectorAll("[data-segment]"),
		).map((el) => el.getAttribute("data-segment"));
		expect(segments).toEqual(["checked"]);
	});
});
