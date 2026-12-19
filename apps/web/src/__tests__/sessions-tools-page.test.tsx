import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LoopWeek, ToolsReport } from "../api/toolsApi";

// ONL-377. The two reads are the seams; every sentence comes from the libs,
// which their own tests pin, so this checks the page puts each in place.
const mocks = vi.hoisted(() => ({
	getTools: vi.fn(),
	listMachines: vi.fn(),
}));

vi.mock("../api/toolsApi", async () => {
	const actual =
		await vi.importActual<typeof import("../api/toolsApi")>("../api/toolsApi");
	return { ...actual, getTools: mocks.getTools };
});

vi.mock("../api/machinesApi", () => ({
	MACHINE_ENDPOINTS: { machines: "/api/machines" },
	listMachines: mocks.listMachines,
}));

const { default: SessionsToolsPage } = await import(
	"../pages/SessionsToolsPage"
);

/** Twelve weeks: eight quiet, then four with `sessions` and `looped` each. */
function loops(sessions: number, looped: number): LoopWeek[] {
	return Array.from({ length: 12 }, (_, i) => ({
		week_start: new Date(Date.UTC(2026, 8, 21 + i * 7))
			.toISOString()
			.slice(0, 10),
		sessions: i < 8 ? 0 : sessions,
		looped: i < 8 ? 0 : looped,
		unrecovered: 0,
	}));
}

function report(over: Partial<ToolsReport> = {}): ToolsReport {
	return {
		days: 30,
		from: "2026-11-12",
		to: "2026-12-11",
		sessions_in_period: 12,
		sessions_with_tools: 10,
		tools: [
			{ tool: "Bash", calls: 1940, failed: 212, sessions: 10 },
			{ tool: "Read", calls: 900, failed: 2, sessions: 10 },
		],
		programs: {
			failures: [
				{ program: "pnpm", failures: 120, sessions: 6 },
				{ program: null, failures: 30, sessions: 3 },
			],
			bash_failed: 212,
			capped_sessions: 1,
		},
		steering: {
			per_call: {
				sessions: 8,
				prompts: 40,
				calls: 920,
				left_out: { no_tools: 2, spawned: 2, no_prompts: 0 },
			},
			per_commit: {
				sessions: 3,
				prompts: 9,
				commits: 4,
				left_out: {
					spawned: 2,
					no_prompts: 0,
					no_git: 7,
					commits_unknown: 0,
					other_repository: 0,
				},
			},
		},
		loops: loops(5, 1),
		...over,
	};
}

function renderPage() {
	return render(
		<MemoryRouter>
			<SessionsToolsPage />
		</MemoryRouter>,
	);
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.getTools.mockResolvedValue(report());
	mocks.listMachines.mockResolvedValue({
		machines: [{ id: "m1", name: "laptop" }],
	});
});

describe("SessionsToolsPage", () => {
	it("leads with the worst tool, and a thin trend calls nothing", async () => {
		renderPage();
		expect((await screen.findByTestId("tools-lead")).textContent).toBe(
			"Bash failed 212 of 1,940 calls (11%) over the last 30 days.",
		);
		expect(
			screen.getByText(
				"Loops in 4 of 20 sessions over the last 4 weeks. Too few sessions to call a trend.",
			),
		).toBeTruthy();
	});

	it("lists tools by failures, programs with their share, and the cap note", async () => {
		renderPage();
		const tools = await screen.findByTestId("tools-table");
		expect(tools.textContent).toContain("Bash1,94021211%");
		const programs = screen.getByTestId("programs-table");
		expect(programs.textContent).toContain("pnpm120657%");
		expect(programs.textContent).toContain("Programs not on the list");
		expect(screen.getByTestId("programs-capped").textContent).toContain(
			"In 1 session the CLI kept only its first 100 marks",
		);
	});

	it("states steering, too-few where thin, and what each left out", async () => {
		renderPage();
		const band = await screen.findByRole("region", { name: "Steering load" });
		expect(band.textContent).toContain(
			"tool calls per prompt, over 8 sessions",
		);
		expect(band.textContent).toContain(
			"prompts per commit: 3 sessions, too few to say",
		);
		expect(screen.getByTestId("steering-notes").textContent).toContain(
			"Leaves out 9 sessions: 7 without git context and 2 started by another session or a script.",
		);
	});

	it("names the switch when no session has tool data", async () => {
		mocks.getTools.mockResolvedValue(
			report({ sessions_with_tools: 0, tools: [] }),
		);
		renderPage();
		expect((await screen.findByTestId("tools-off")).textContent).toContain(
			"onlooker tool-usage on",
		);
		expect(screen.queryByTestId("tools-lead")).toBeNull();
	});

	it("asks again for the period and machine chosen", async () => {
		renderPage();
		await screen.findByTestId("tools-lead");
		fireEvent.change(screen.getByLabelText("Period"), {
			target: { value: "7" },
		});
		await waitFor(() =>
			expect(mocks.getTools).toHaveBeenLastCalledWith(
				expect.objectContaining({ days: 7 }),
			),
		);
		await screen.findByRole("option", { name: "laptop" });
		fireEvent.change(screen.getByLabelText("Machine"), {
			target: { value: "m1" },
		});
		await waitFor(() =>
			expect(mocks.getTools).toHaveBeenLastCalledWith(
				expect.objectContaining({ days: 7, machine: "m1" }),
			),
		);
	});

	it("says so when the read fails", async () => {
		mocks.getTools.mockRejectedValue(new Error("boom"));
		renderPage();
		expect(
			await screen.findByText("Could not load your tool calls"),
		).toBeTruthy();
	});
});
