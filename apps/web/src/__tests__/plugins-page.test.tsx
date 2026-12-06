import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginWeek } from "../api/pluginsApi";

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
		const rows = within(screen.getByTestId("plugin-rows")).getAllByRole(
			"listitem",
		);
		expect(rows[0]).toHaveTextContent("librarian");
		expect(rows[0]).toHaveTextContent("Worse");
		expect(
			within(rows[0]).getByRole("link", { name: "librarian" }),
		).toHaveAttribute("href", "/plugins/librarian");
		expect(rows[1]).toHaveTextContent("Flat");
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
		expect(await screen.findByText("Too few to call")).toBeInTheDocument();
	});

	// Never an empty list for a read that didn't succeed.
	it("shows the error, and no rates, when the read fails", async () => {
		mocks.listPlugins.mockRejectedValue(new Error("boom"));
		renderPage();
		expect(await screen.findByRole("alert")).toBeInTheDocument();
		expect(screen.queryByTestId("plugin-rows")).not.toBeInTheDocument();
	});
});
