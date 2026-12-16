import { BUCKETS, bucketOf } from "@onlooker/plugin-health";
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginWeek, TimingWeek } from "../api/pluginsApi";

const mocks = vi.hoisted(() => ({ listPlugins: vi.fn() }));
vi.mock("../api/pluginsApi", () => ({ listPlugins: mocks.listPlugins }));

const { default: PluginsPage } = await import("../pages/PluginsPage");

function weeks(
	before: [number, number],
	after: [number, number],
): PluginWeek[] {
	return Array.from({ length: 12 }, (_, i) => {
		const [sessions, failed] = i < 4 ? [0, 0] : i < 8 ? before : after;
		return {
			week_start: `2026-09-${14 + i}`,
			sessions,
			failed_sessions: failed,
		};
	});
}

/** Twelve weeks of runs: nothing, then `before` ms for four, then `now`. */
function timing(before: number, now: number): TimingWeek[] {
	return Array.from({ length: 12 }, (_, i) => {
		const ms = i < 4 ? null : i < 8 ? before : now;
		const buckets = Array.from({ length: BUCKETS }, () => 0);
		if (ms !== null) buckets[bucketOf(ms)] = 12;
		return {
			week_start: `2026-09-${14 + i}`,
			runs: ms === null ? 0 : 12,
			sum_ms: ms === null ? 0 : ms * 12,
			min_ms: ms ?? 0,
			max_ms: ms ?? 0,
			buckets,
		};
	});
}

/** The table's body rows, in order. */
function bodyRows(): HTMLElement[] {
	const [, ...rows] = within(screen.getByTestId("plugin-rows")).getAllByRole(
		"row",
	);
	return rows;
}

function renderPage() {
	return render(
		<MemoryRouter>
			<PluginsPage />
		</MemoryRouter>,
	);
}

// Braces, not an arrow expression: vitest runs a function a beforeEach returns
// as that test's cleanup, and mockReset returns the mock itself.
beforeEach(() => {
	mocks.listPlugins.mockReset();
});

describe("PluginsPage", () => {
	it("asks for the reader's own timezone", async () => {
		mocks.listPlugins.mockResolvedValue({
			window: { start: "2026-09-14", weeks: 12 },
			plugins: [],
			unclassified: [],
			silent: [],
		});
		renderPage();
		await screen.findByText("No plugin events in the last 12 weeks.");
		expect(mocks.listPlugins).toHaveBeenCalledWith(
			Intl.DateTimeFormat().resolvedOptions().timeZone,
		);
	});

	it("leads with what got worse and lists worst first, each linking to its page", async () => {
		mocks.listPlugins.mockResolvedValue({
			window: { start: "2026-09-14", weeks: 12 },
			plugins: [
				{
					name: "curator",
					weeks: weeks([10, 1], [10, 1]),
					installed_machines: 2,
				},
				{
					name: "librarian",
					weeks: weeks([10, 0], [10, 3]),
					installed_machines: 1,
				},
			],
			unclassified: ["futureplugin"],
			silent: ["counsel"],
		});
		renderPage();

		expect(await screen.findByTestId("plugins-finding")).toHaveTextContent(
			"librarian's failure rate rose from 0% to 30%",
		);
		const rows = bodyRows();
		expect(rows[0]).toHaveTextContent("librarian");
		expect(rows[0]).toHaveTextContent("Failing more");
		expect(
			within(rows[0]).getByRole("link", { name: "librarian" }),
		).toHaveAttribute("href", "/plugins/librarian");
		expect(rows[1]).toHaveTextContent("Fine");
		expect(
			screen.getByText(/Installed, no events in 12 weeks: counsel/),
		).toBeInTheDocument();
		expect(screen.getByText(/Unclassified: futureplugin/)).toBeInTheDocument();
	});

	it("says too few to call rather than flat on thin evidence", async () => {
		mocks.listPlugins.mockResolvedValue({
			window: { start: "2026-09-14", weeks: 12 },
			plugins: [
				{
					name: "tribunal",
					weeks: weeks([1, 0], [1, 1]),
					installed_machines: 1,
				},
			],
			unclassified: [],
			silent: [],
		});
		renderPage();
		expect(await screen.findByText("Too few runs to say")).toBeInTheDocument();
	});

	it("puts the slower plugin first and names it in the lead", async () => {
		mocks.listPlugins.mockResolvedValue({
			window: { start: "2026-09-14", weeks: 12 },
			plugins: [
				{
					name: "curator",
					weeks: weeks([10, 0], [10, 3]),
					installed_machines: 1,
					timing: timing(2000, 2100),
				},
				{
					name: "historian",
					weeks: weeks([10, 0], [10, 0]),
					installed_machines: 1,
					timing: timing(3100, 6400),
				},
				{
					name: "memory",
					weeks: weeks([10, 0], [10, 0]),
					installed_machines: 1,
					timing: timing(400, 400),
				},
			],
			unclassified: [],
			silent: [],
		});
		renderPage();

		expect(await screen.findByTestId("plugins-finding")).toHaveTextContent(
			"historian is getting slower without failing: its typical run went from 3.1s to 6.4s. curator's failure rate rose",
		);
		const rows = bodyRows();
		expect(rows.map((r) => within(r).getByRole("link").textContent)).toEqual([
			"historian",
			"curator",
			"memory",
		]);
		expect(rows[0]).toHaveTextContent("6.4s");
		expect(rows[0]).toHaveTextContent("Up from 3.1s");
		expect(rows[0]).toHaveTextContent("Getting slower");
		expect(rows[1]).toHaveTextContent("Same as before, 2.0s");
		expect(rows[2]).toHaveTextContent("0.4s");
		expect(screen.getByText(/at least twice what it was/)).toBeInTheDocument();
	});

	it("shows dashes, never 0s, for a plugin with no run times", async () => {
		mocks.listPlugins.mockResolvedValue({
			window: { start: "2026-09-14", weeks: 12 },
			plugins: [
				{
					name: "historian",
					weeks: weeks([10, 0], [10, 0]),
					installed_machines: 1,
					timing: timing(3100, 3200),
				},
				{
					name: "scribe",
					weeks: weeks([10, 0], [10, 3]),
					installed_machines: 1,
					timing: null,
				},
			],
			unclassified: [],
			silent: [],
		});
		renderPage();

		const scribe = (await screen.findAllByRole("row")).find((r) =>
			r.textContent?.includes("scribe"),
		);
		const cells = within(scribe as HTMLElement).getAllByRole("cell");
		// Typical run, slowest typical, compared: the three timing columns.
		expect(cells.slice(3, 6).map((c) => c.textContent)).toEqual([
			"—",
			"—",
			"—",
		]);
		expect(scribe).not.toHaveTextContent("0s");
		expect(scribe).toHaveTextContent("Failing more");
		expect(screen.getByTestId("timing-note")).toHaveTextContent(
			"scribe doesn't report one.",
		);
	});

	it("says timing needs turning on, and nothing else, when no plugin has run times", async () => {
		mocks.listPlugins.mockResolvedValue({
			window: { start: "2026-09-14", weeks: 12 },
			plugins: [
				{
					name: "historian",
					weeks: weeks([10, 0], [10, 0]),
					installed_machines: 1,
					timing: null,
				},
			],
			unclassified: [],
			silent: [],
		});
		renderPage();

		expect(await screen.findByTestId("timing-off")).toHaveTextContent(
			"Run times need timing turned on. Use onlooker plugin-timing on.",
		);
		expect(screen.getByTestId("plugins-finding")).toHaveTextContent(
			"No plugin's failure rate rose over the last 4 weeks.",
		);
	});

	// Never an empty list for a read that didn't succeed.
	it("shows the error, and no rates, when the read fails", async () => {
		mocks.listPlugins.mockRejectedValue(new Error("boom"));
		renderPage();
		expect(await screen.findByRole("alert")).toBeInTheDocument();
		expect(screen.queryByTestId("plugin-rows")).not.toBeInTheDocument();
	});
});
