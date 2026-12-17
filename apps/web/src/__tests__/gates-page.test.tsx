import { emptyGateTally, GATES, type Gate } from "@onlooker/plugin-health";
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GateHealth, GatesOverview, GateWeek } from "../api/gatesApi";

const mocks = vi.hoisted(() => ({ getGates: vi.fn(), listLabels: vi.fn() }));
vi.mock("../api/gatesApi", () => ({ getGates: mocks.getGates }));
vi.mock("../api/labelsApi", async () => {
	const actual =
		await vi.importActual<typeof import("../api/labelsApi")>(
			"../api/labelsApi",
		);
	return { ...actual, listLabels: mocks.listLabels };
});

const { default: GatesPage } = await import("../pages/GatesPage");

function weeks(last: Partial<GateWeek> = {}): GateWeek[] {
	return Array.from({ length: 12 }, (_, i) => ({
		week_start: `2026-09-${String(14 + i).padStart(2, "0")}`,
		sessions: 0,
		...emptyGateTally(),
		...(i === 11 ? last : {}),
	}));
}

function gate(
	name: Gate,
	last: Partial<GateWeek> = {},
	installed_machines = 0,
): GateHealth {
	return { name, weeks: weeks(last), installed_machines };
}

function overview(
	gates: Partial<Record<Gate, GateHealth>> = {},
	extra: Partial<GatesOverview> = {},
): GatesOverview {
	return {
		window: { start: "2026-09-14", weeks: 12 },
		gates: GATES.map((name) => gates[name] ?? gate(name)),
		reporting_machines: 1,
		recent_holds: [],
		...extra,
	};
}

function renderPage() {
	return render(
		<MemoryRouter>
			<GatesPage />
		</MemoryRouter>,
	);
}

// Braces, not an arrow expression: vitest runs a function a beforeEach returns
// as that test's cleanup, and mockReset returns the mock itself.
beforeEach(() => {
	mocks.getGates.mockReset();
	mocks.listLabels.mockReset();
	mocks.listLabels.mockResolvedValue(new Map());
});

describe("GatesPage", () => {
	it("asks for the reader's own timezone and leads with the finding", async () => {
		mocks.getGates.mockResolvedValue(overview());
		renderPage();
		expect(
			await screen.findByText("No gate decided anything in the last 12 weeks."),
		).toBeTruthy();
		expect(mocks.getGates).toHaveBeenCalledWith(
			Intl.DateTimeFormat().resolvedOptions().timeZone,
		);
	});

	it("shows a panel per gate, in the fixed order", async () => {
		mocks.getGates.mockResolvedValue(overview());
		renderPage();
		await screen.findByTestId("gates-finding");
		expect(
			screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent),
		).toEqual(expect.arrayContaining([...GATES]));
		const order = GATES.map((name) =>
			screen
				.getByTestId(`gate-${name}`)
				.compareDocumentPosition(screen.getByTestId("gate-governor")),
		);
		expect(
			order.slice(0, -1).every((p) => p & Node.DOCUMENT_POSITION_FOLLOWING),
		).toBe(true);
	});

	it("charts a gate that decided, with its counts and note", async () => {
		mocks.getGates.mockResolvedValue(
			overview({
				tribunal: gate("tribunal", {
					sessions: 2,
					blocked: 1,
					passed: 9,
					errored: 2,
				}),
			}),
		);
		renderPage();
		const panel = await screen.findByTestId("gate-tribunal");
		expect(
			within(panel).getByRole("table", {
				name: "tribunal's decisions by week",
			}),
		).toBeTruthy();
		expect(
			within(panel).getByText(/Sent back 1 of 10 evaluated stops/),
		).toBeTruthy();
		expect(
			within(panel).getByText(
				"When tribunal can't decide, the stop goes ahead.",
			),
		).toBeTruthy();
	});

	it("says a gate is enabled but silent, and why customs might be", async () => {
		mocks.getGates.mockResolvedValue(
			overview({ customs: gate("customs", {}, 2) }, { reporting_machines: 2 }),
		);
		renderPage();
		const panel = await screen.findByTestId("gate-customs");
		expect(panel.textContent).toContain(
			"Enabled on 2 machines, no decisions in 12 weeks.",
		);
		expect(panel.textContent).toContain(
			"It records nothing until a command or a secret triggers it.",
		);
	});

	it("says a gate isn't enabled, and that customs is opt-in", async () => {
		mocks.getGates.mockResolvedValue(overview());
		renderPage();
		const panel = await screen.findByTestId("gate-customs");
		expect(panel.textContent).toContain(
			"Not enabled on any machine that reports its plugins.",
		);
		expect(within(panel).getByRole("link", { name: /opt-in/ })).toBeTruthy();
	});

	it("says nothing is known when no machine reports its plugins", async () => {
		mocks.getGates.mockResolvedValue(overview({}, { reporting_machines: 0 }));
		renderPage();
		const panel = await screen.findByTestId("gate-compass");
		expect(panel.textContent).toContain(
			"No machine has reported its plugins yet.",
		);
	});

	it("lists recent holds, each linking to its session", async () => {
		mocks.getGates.mockResolvedValue(
			overview(
				{ customs: gate("customs", { sessions: 1, flagged: 2 }) },
				{
					recent_holds: [
						{
							machine_id: "m 1",
							session_id: "s1",
							started_at: "2026-12-08T15:00:00Z",
							machine_name: "laptop",
							projects: [],
							holds: [{ gate: "customs", blocked: 0, flagged: 2 }],
						},
					],
				},
			),
		);
		renderPage();
		const list = await screen.findByTestId("recent-holds");
		const link = within(list).getByRole("link");
		expect(link.getAttribute("href")).toBe("/sessions/m%201/s1");
		expect(list.textContent).toContain("customs flagged 2");
		expect(list.textContent).toContain("laptop");
	});

	it("says so when no gate held anything", async () => {
		mocks.getGates.mockResolvedValue(overview());
		renderPage();
		expect(
			await screen.findByText("No gate held anything in the last 12 weeks."),
		).toBeTruthy();
	});

	it("shows an error the API sends", async () => {
		mocks.getGates.mockRejectedValue(new Error("boom"));
		renderPage();
		expect(await screen.findByRole("alert")).toBeTruthy();
	});
});
