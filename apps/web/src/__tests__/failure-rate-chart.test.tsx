import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { PluginWeek } from "../api/pluginsApi";
import FailureRateChart from "../components/FailureRateChart";
import Sparkline from "../components/Sparkline";

const WEEKS: PluginWeek[] = [
	{ week_start: "2026-11-16", sessions: 0, failed_sessions: 0 },
	{ week_start: "2026-11-23", sessions: 8, failed_sessions: 0 },
	{ week_start: "2026-11-30", sessions: 4, failed_sessions: 1 },
];

describe("FailureRateChart", () => {
	// The bars are aria-hidden; this table is what a screen reader gets.
	it("gives every week a row with its sessions and rate", () => {
		render(<FailureRateChart weeks={WEEKS} />);
		const table = screen.getByRole("table", { name: "Failure rate by week" });
		const rows = within(table).getAllByRole("row").slice(1);

		expect(rows.map((r) => r.textContent)).toEqual([
			expect.stringContaining("No sessions"),
			expect.stringContaining("0 of 8"),
			expect.stringContaining("1 of 4 · 25%"),
		]);
	});

	// A gap, not a zero-height bar: "never ran" isn't "never failed".
	it("draws a bar for every week that ran and none for a week that didn't", () => {
		const { container } = render(<FailureRateChart weeks={WEEKS} />);
		expect(container.querySelectorAll("[data-testid=rate-bar]")).toHaveLength(
			2,
		);
	});
});

describe("Sparkline", () => {
	it("is hidden from assistive tech, because the row says the rate", () => {
		const { container } = render(<Sparkline weeks={WEEKS} />);
		expect(container.querySelector("svg")?.getAttribute("aria-hidden")).toBe(
			"true",
		);
	});
});
