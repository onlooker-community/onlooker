import { CONTEXT_BUCKETS, RATIO_UPPER } from "@onlooker/plugin-health";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ContextReport } from "../api/contextApi";

// ONL-380. The two reads are the seams; every sentence comes from
// lib/context.ts, which its own tests pin, so this checks the page puts each
// in place and names the switch when there is nothing.
const mocks = vi.hoisted(() => ({
	getContext: vi.fn(),
	listMachines: vi.fn(),
}));

vi.mock("../api/contextApi", async () => {
	const actual =
		await vi.importActual<typeof import("../api/contextApi")>(
			"../api/contextApi",
		);
	return { ...actual, getContext: mocks.getContext };
});

vi.mock("../api/machinesApi", () => ({
	MACHINE_ENDPOINTS: { machines: "/api/machines" },
	listMachines: mocks.listMachines,
}));

const { default: SessionsContextPage } = await import(
	"../pages/SessionsContextPage"
);

const zeros = (n: number) => Array.from({ length: n }, () => 0);

function report(over: Partial<ContextReport> = {}): ContextReport {
	const peak = zeros(CONTEXT_BUCKETS);
	peak[2] = 6;
	peak[6] = 4;
	const requests = zeros(CONTEXT_BUCKETS);
	requests[0] = 120;
	requests[6] = 40;
	return {
		days: 30,
		from: "2026-11-21",
		to: "2026-12-20",
		sessions_in_period: 12,
		sessions_with_context: 10,
		peak_buckets: peak,
		request_buckets: requests,
		compacted_sessions: 4,
		prompts_before_first: { count: 4, p25: 9, median: 14, p75: 20, max: 31 },
		compactions: {
			total: 5,
			by_trigger: { auto: 4, manual: 1, other: 0 },
			ratio_buckets: [0, 1, 3, 0, 0],
			ratio_unknown: 1,
			duration_ms: {
				count: 5,
				p25: 40_000,
				median: 48_210,
				p75: 52_000,
				max: 61_000,
			},
		},
		...over,
	};
}

function renderPage() {
	return render(
		<MemoryRouter>
			<SessionsContextPage />
		</MemoryRouter>,
	);
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.getContext.mockResolvedValue(report());
	mocks.listMachines.mockResolvedValue({
		machines: [{ id: "m1", name: "laptop" }],
	});
});

describe("SessionsContextPage", () => {
	it("leads with where the typical session peaked and how many compacted", async () => {
		renderPage();
		expect((await screen.findByTestId("context-lead")).textContent).toBe(
			"The typical session's context peaked between 100K and 150K tokens, and 4 of 10 sessions compacted, the median after 14 prompts.",
		);
	});

	it("draws peaks, compaction shares and requests, each bucket labeled", async () => {
		renderPage();
		const peaks = await screen.findByTestId("context-peaks");
		expect(peaks.textContent).toContain("100K–150K6 (60%)");
		expect(peaks.textContent).toContain("400K–600K4 (40%)");
		const ratios = screen.getByTestId("context-ratios");
		expect(ratios.textContent).toContain("1%–2%3 (75%)");
		expect(screen.getByTestId("context-requests").textContent).toContain(
			"Under 50K120 (75%)",
		);
	});

	it("says how compactions started, the middle half before the first, and the longest", async () => {
		renderPage();
		expect(
			(await screen.findByTestId("context-compaction-notes")).textContent,
		).toBe(
			"5 compactions in 4 sessions: 4 automatic, 1 run by hand. The first came after 14 prompts in the median session, between 9 and 20 in the middle half. The longest took 1m 1s.",
		);
	});

	it("says no session compacted rather than drawing empty shares", async () => {
		mocks.getContext.mockResolvedValue(
			report({
				compacted_sessions: 0,
				prompts_before_first: null,
				compactions: {
					total: 0,
					by_trigger: { auto: 0, manual: 0, other: 0 },
					ratio_buckets: zeros(RATIO_UPPER.length + 1),
					ratio_unknown: 0,
					duration_ms: null,
				},
			}),
		);
		renderPage();
		expect(await screen.findByTestId("context-no-compactions")).toBeTruthy();
		expect(screen.queryByTestId("context-ratios")).toBeNull();
	});

	it("names the switch when no session has context data", async () => {
		mocks.getContext.mockResolvedValue(
			report({ sessions_with_context: 0, sessions_in_period: 3 }),
		);
		renderPage();
		const off = await screen.findByTestId("context-off");
		expect(off.textContent).toContain(
			"None of the sessions in the last 30 days has context data.",
		);
		expect(off.textContent).toContain("onlooker context on");
	});

	it("asks again for the period and machine chosen", async () => {
		renderPage();
		await screen.findByTestId("context-lead");
		fireEvent.change(screen.getByLabelText("Period"), {
			target: { value: "7" },
		});
		await waitFor(() =>
			expect(mocks.getContext).toHaveBeenLastCalledWith(
				expect.objectContaining({ days: 7 }),
			),
		);
		await screen.findByRole("option", { name: "laptop" });
		fireEvent.change(screen.getByLabelText("Machine"), {
			target: { value: "m1" },
		});
		await waitFor(() =>
			expect(mocks.getContext).toHaveBeenLastCalledWith(
				expect.objectContaining({ days: 7, machine: "m1" }),
			),
		);
	});
});
