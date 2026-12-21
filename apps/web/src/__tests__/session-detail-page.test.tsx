import { AuthApiError } from "@onlooker/auth-react";
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readerTimeZone } from "../lib/pluginTrend";
import { clockTime } from "../lib/sessionTools";

const mocks = vi.hoisted(() => ({
	getSession: vi.fn(),
	listMachines: vi.fn(),
	listLabels: vi.fn(),
}));

vi.mock("../api/sessionsApi", () => ({ getSession: mocks.getSession }));
vi.mock("../api/machinesApi", () => ({
	MACHINE_ENDPOINTS: { machines: "/api/machines" },
	listMachines: mocks.listMachines,
}));
vi.mock("../api/labelsApi", async () => {
	const actual =
		await vi.importActual<typeof import("../api/labelsApi")>(
			"../api/labelsApi",
		);
	return { ...actual, listLabels: mocks.listLabels };
});

const { default: SessionDetailPage } = await import(
	"../pages/SessionDetailPage"
);

const LAPTOP = {
	id: "m1",
	name: "work laptop",
	created_at: "2026-08-01T10:00:00.000Z",
	last_used_at: "2026-08-20T09:30:00.000Z",
	revoked_at: null,
	removed_at: null,
};

function session(overrides: Record<string, unknown> = {}) {
	return {
		machine_id: "m1",
		session_id: "s1",
		started_at: "2026-08-20T09:00:00.000Z",
		ended_at: "2026-08-20T09:38:00.000Z",
		event_count: 152,
		prompts: 6,
		compactions: 1,
		subordinate: false,
		plugins: ["historian", "lineage"],
		counts_by_prefix: { tool: 112, historian: 3, lineage: 6, session: 3 },
		counts_by_type: {
			"historian.retrieval.surfaced": 1,
			"historian.embedder.failed": 2,
			"lineage.change.recorded": 6,
			"tool.file.read": 112,
		},
		counts_by_project: {
			aaaaaaaaaaaa: { basis: "remote", event_count: 41 },
			bbbbbbbbbbbb: { basis: "root", event_count: 6 },
		},
		...overrides,
	};
}

const EARLIER = {
	machine_id: "m1",
	session_id: "s0",
	started_at: "2026-08-19T11:20:00.000Z",
	ended_at: "2026-08-19T12:32:00.000Z",
};

function renderAt(path = "/sessions/m1/s1") {
	return render(
		<MemoryRouter initialEntries={[path]}>
			<Routes>
				<Route
					path="/sessions/:machineId/:sessionId"
					element={<SessionDetailPage />}
				/>
			</Routes>
		</MemoryRouter>,
	);
}

beforeEach(() => {
	for (const mock of Object.values(mocks)) mock.mockReset();
	mocks.listMachines.mockResolvedValue({ machines: [LAPTOP] });
	mocks.listLabels.mockResolvedValue(new Map());
	mocks.getSession.mockResolvedValue({
		session: session(),
		earlier: EARLIER,
		later: null,
	});
});

describe("SessionDetailPage", () => {
	it("asks for the session in the route", async () => {
		renderAt("/sessions/m1/s1");
		await screen.findByTestId("session-headline");
		expect(mocks.getSession).toHaveBeenCalledWith("m1", "s1");
	});

	it("opens with what the session did", async () => {
		renderAt();
		const lead = await screen.findByTestId("session-headline");
		expect(lead.textContent).toBe(
			"This session ran 38m and took 6 prompts. Plugins produced output 7 times, and historian failed twice.",
		);
	});

	it("names the machine and marks a spawned session", async () => {
		mocks.getSession.mockResolvedValue({
			session: session({ subordinate: true }),
			earlier: null,
			later: null,
		});
		renderAt();
		const header = await screen.findByTestId("session-header");
		expect(header.textContent).toContain("work laptop");
		expect(header.textContent).toContain("Spawned");
	});

	// ONL-340.
	it("leads with the session's title above the date", async () => {
		mocks.getSession.mockResolvedValue({
			session: session({ title: "Fix the flaky pool test" }),
			earlier: null,
			later: null,
		});
		renderAt();
		const title = await screen.findByTestId("session-title");
		expect(title.textContent).toBe("Fix the flaky pool test");
		const header = screen.getByTestId("session-header");
		expect(
			title.compareDocumentPosition(header) & Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
	});

	it("shows no title line, and no placeholder, for a session without one", async () => {
		mocks.getSession.mockResolvedValue({
			session: session({ title: null }),
			earlier: null,
			later: null,
		});
		renderAt();
		await screen.findByTestId("session-header");
		expect(screen.queryByTestId("session-title")).toBeNull();
		expect(screen.queryByText(/untitled/i)).toBeNull();
	});

	it("says a running session has been running", async () => {
		mocks.getSession.mockResolvedValue({
			session: session({ ended_at: null }),
			earlier: null,
			later: null,
		});
		renderAt();
		const lead = await screen.findByTestId("session-headline");
		expect(lead.textContent).toMatch(/^This session has been running /);
	});

	it("leaves out the output and failure clauses when there are none", async () => {
		mocks.getSession.mockResolvedValue({
			session: session({ counts_by_type: { "tool.file.read": 9 } }),
			earlier: null,
			later: null,
		});
		renderAt();
		const lead = await screen.findByTestId("session-headline");
		expect(lead.textContent).toBe("This session ran 38m and took 6 prompts.");
		expect(screen.queryByTestId("session-worth-a-look")).toBeNull();
	});

	it("joins a failure to the prompts when there was no output", async () => {
		mocks.getSession.mockResolvedValue({
			session: session({
				counts_by_type: { "historian.embedder.failed": 2 },
			}),
			earlier: null,
			later: null,
		});
		renderAt();
		const lead = await screen.findByTestId("session-headline");
		expect(lead.textContent).toBe(
			"This session ran 38m and took 6 prompts, and historian failed twice.",
		);
	});

	it("counts plugins when more than one failed", async () => {
		mocks.getSession.mockResolvedValue({
			session: session({
				counts_by_type: {
					"historian.embedder.failed": 2,
					"governor.ledger.write_failed": 1,
				},
			}),
			earlier: null,
			later: null,
		});
		renderAt();
		const lead = await screen.findByTestId("session-headline");
		expect(lead.textContent).toContain("2 plugins failed");
		const worth = await screen.findByTestId("session-worth-a-look");
		expect(worth.textContent).toContain("historian failed twice");
		expect(worth.textContent).toContain("governor failed once");
	});

	it("lists what each plugin did", async () => {
		renderAt();
		const plugins = await screen.findByTestId("session-plugins");
		expect(plugins.textContent).toContain("lineage");
		expect(plugins.textContent).toContain("Produced output");
		expect(plugins.textContent).toContain("Failed 2×");
	});

	it("says when a session was synced before plugin activity was recorded", async () => {
		mocks.getSession.mockResolvedValue({
			session: session({ counts_by_type: {} }),
			earlier: null,
			later: null,
		});
		renderAt();
		const plugins = await screen.findByTestId("session-plugins");
		expect(plugins.textContent).toContain(
			"This session was synced before plugin activity was recorded",
		);
	});

	it("says when no plugin reported anything", async () => {
		mocks.getSession.mockResolvedValue({
			session: session({ counts_by_type: { "tool.file.read": 9 } }),
			earlier: null,
			later: null,
		});
		renderAt();
		const plugins = await screen.findByTestId("session-plugins");
		expect(plugins.textContent).toContain(
			"No plugin reported anything in this session.",
		);
	});

	it("draws events by kind", async () => {
		renderAt();
		const kinds = await screen.findByTestId("session-kinds");
		expect(kinds.textContent).toContain("tool");
		expect(kinds.textContent).toContain("112");
	});

	it("links each repository to its project page with its share", async () => {
		renderAt();
		const repos = await screen.findByTestId("session-repos");
		expect(repos.textContent).toContain("87%");
		const links = repos.querySelectorAll("a");
		expect(links[0].getAttribute("href")).toBe("/projects/aaaaaaaaaaaa");
		expect(links[1].getAttribute("href")).toBe(
			"/projects/bbbbbbbbbbbb?machine=m1",
		);
	});

	it("hides Repositories when the session carried no key", async () => {
		mocks.getSession.mockResolvedValue({
			session: session({ counts_by_project: {} }),
			earlier: null,
			later: null,
		});
		renderAt();
		await screen.findByTestId("session-headline");
		expect(screen.queryByTestId("session-repos")).toBeNull();
	});

	it("links to the earlier session and draws no later one", async () => {
		renderAt();
		const earlier = await screen.findByTestId("session-earlier");
		expect(earlier.getAttribute("href")).toBe("/sessions/m1/s0");
		expect(earlier.textContent).toContain("1h 12m");
		expect(screen.queryByTestId("session-later")).toBeNull();
	});

	it("says a running neighbor is still running, as its row does", async () => {
		mocks.getSession.mockResolvedValue({
			session: session(),
			earlier: null,
			later: { ...EARLIER, session_id: "s2", ended_at: null },
		});
		renderAt();
		const later = await screen.findByTestId("session-later");
		expect(later.textContent).toContain("Still running");
	});

	it("says a session it can't find isn't in the feed", async () => {
		mocks.getSession.mockRejectedValue(
			new AuthApiError(404, "not_found", "No such session"),
		);
		renderAt();
		expect(
			await screen.findByText("This session isn't in your feed."),
		).toBeTruthy();
	});

	it("says a failed read failed, rather than drawing an empty page", async () => {
		mocks.getSession.mockRejectedValue(new Error("network down"));
		renderAt();
		expect(await screen.findByRole("alert")).toBeTruthy();
		expect(screen.queryByTestId("session-headline")).toBeNull();
	});

	it("still renders when the machines read fails", async () => {
		mocks.listMachines.mockRejectedValue(new Error("nope"));
		renderAt();
		const header = await screen.findByTestId("session-header");
		expect(header.textContent).toContain("one machine");
	});

	it("leaves the machine out of the header while it is still being read", async () => {
		mocks.listMachines.mockReturnValue(new Promise(() => {}));
		renderAt();
		const header = await screen.findByTestId("session-header");
		expect(header.textContent).not.toContain("one machine");
		expect(header.textContent).not.toMatch(/· $/);
	});
});

// ONL-355. Times go through the page's own clock in the reader's zone.
const at = (hhmm: string) => `2026-08-20T${hhmm}:00.000Z`;
const clock = (hhmm: string) => clockTime(at(hhmm), readerTimeZone());

function tools(overrides: Record<string, unknown> = {}) {
	return {
		tools: [
			{ tool: "Bash", calls: 30, failed: 4 },
			{ tool: "Read", calls: 15, failed: 0 },
			{ tool: "mcp__curator__save_note", calls: 5, failed: 2 },
		],
		calls: 50,
		failed: 6,
		marks: [
			{
				at: at("09:09"),
				tool: "Bash",
				program: "git",
				failed: true,
				run: null,
				after: null,
			},
			{
				at: at("09:12"),
				tool: "Bash",
				program: "pnpm",
				failed: true,
				run: { index: 1, of: 3 },
				after: null,
			},
			{
				at: at("09:14"),
				tool: "Bash",
				program: "pnpm",
				failed: true,
				run: { index: 2, of: 3 },
				after: null,
			},
			{
				at: at("09:16"),
				tool: "Bash",
				program: "pnpm",
				failed: true,
				run: { index: 3, of: 3 },
				after: null,
			},
			{
				at: at("09:21"),
				tool: "Bash",
				program: "pnpm",
				failed: false,
				run: null,
				after: 3,
			},
			{
				at: at("09:33"),
				tool: "mcp__curator__save_note",
				program: null,
				failed: true,
				run: { index: 1, of: 2 },
				after: null,
			},
			{
				at: at("09:34"),
				tool: "mcp__curator__save_note",
				program: null,
				failed: true,
				run: { index: 2, of: 2 },
				after: null,
			},
		],
		failure_marks: 6,
		capped: false,
		repeats: [
			{
				tool: "Bash",
				program: "pnpm",
				failures: 3,
				first_at: at("09:12"),
				last_at: at("09:16"),
				recovered_at: at("09:21"),
				cut: false,
			},
			{
				tool: "mcp__curator__save_note",
				program: null,
				failures: 2,
				first_at: at("09:33"),
				last_at: at("09:34"),
				recovered_at: null,
				cut: false,
			},
		],
		...overrides,
	};
}

function withTools(
	toolOverrides: Record<string, unknown> = {},
	sessionOverrides: Record<string, unknown> = {},
) {
	mocks.getSession.mockResolvedValue({
		session: session({ tools: tools(toolOverrides), ...sessionOverrides }),
		earlier: null,
		later: null,
	});
}

describe("SessionDetailPage tool usage", () => {
	it("leads with tool calls and the loop that recovered", async () => {
		withTools();
		renderAt();
		const lead = await screen.findByTestId("session-headline");
		expect(lead.textContent).toBe(
			"This session ran 38m and made 50 tool calls. 6 failed, and one Bash · pnpm call failed 3 times in a row before it passed.",
		);
	});

	it("says when the longest loop never passed", async () => {
		withTools({
			repeats: [
				{
					tool: "Edit",
					program: null,
					failures: 4,
					first_at: at("09:12"),
					last_at: at("09:16"),
					recovered_at: null,
					cut: false,
				},
			],
		});
		renderAt();
		const lead = await screen.findByTestId("session-headline");
		expect(lead.textContent).toBe(
			"This session ran 38m and made 50 tool calls. 6 failed, and one Edit call failed 4 times in a row and did not pass.",
		);
	});

	it("leaves a cut run out of the lead and Worth a look, and badges it neutrally", async () => {
		withTools({
			capped: true,
			repeats: [
				{
					tool: "Edit",
					program: null,
					failures: 4,
					first_at: at("09:12"),
					last_at: at("09:16"),
					recovered_at: null,
					cut: true,
				},
			],
		});
		renderAt();
		const lead = await screen.findByTestId("session-headline");
		expect(lead.textContent).toBe(
			"This session ran 38m and made 50 tool calls. 6 failed.",
		);
		const worth = await screen.findByTestId("session-worth-a-look");
		expect(worth.textContent).not.toContain("Edit");
		const repeats = screen.getByTestId("session-tool-repeats");
		expect(repeats.textContent).toContain("Not known: the list was cut");
		expect(repeats.textContent).not.toContain("Did not recover");
	});

	it("ends the count plainly with failures but no loop", async () => {
		withTools({ repeats: [] });
		renderAt();
		const lead = await screen.findByTestId("session-headline");
		expect(lead.textContent).toBe(
			"This session ran 38m and made 50 tool calls. 6 failed.",
		);
	});

	it("says none failed", async () => {
		withTools({ failed: 0, marks: [], failure_marks: 0, repeats: [] });
		renderAt();
		const lead = await screen.findByTestId("session-headline");
		expect(lead.textContent).toBe(
			"This session ran 38m and made 50 tool calls. None failed.",
		);
	});

	it("keeps the lead unchanged without tools", async () => {
		mocks.getSession.mockResolvedValue({
			session: session({ tools: null }),
			earlier: null,
			later: null,
		});
		renderAt();
		const lead = await screen.findByTestId("session-headline");
		expect(lead.textContent).toBe(
			"This session ran 38m and took 6 prompts. Plugins produced output 7 times, and historian failed twice.",
		);
	});

	it("shows no number without data", async () => {
		mocks.getSession.mockResolvedValue({
			session: session({ tools: null }),
			earlier: null,
			later: null,
		});
		renderAt();
		await screen.findByTestId("session-headline");
		// The off-state line says "No tool calls"; a count never appears.
		expect(document.body.textContent).not.toMatch(/\d\s*tool calls?/);
		expect(screen.queryAllByText("0")).toEqual([]);
		expect(screen.queryByTestId("session-tool-failures")).toBeNull();
		expect(screen.queryByTestId("session-tool-repeats")).toBeNull();
		expect(screen.queryByTestId("session-tools")).toBeNull();
	});

	it("shows the off-state line without tools, and only then", async () => {
		mocks.getSession.mockResolvedValue({
			session: session({ tools: null }),
			earlier: null,
			later: null,
		});
		const { unmount } = renderAt();
		const off = await screen.findByTestId("session-tools-off");
		expect(off.textContent).toBe(
			"No tool calls are on record for this session. They're sent only by syncs run with onlooker tool-usage on.",
		);
		expect(off.querySelector("code")?.textContent).toBe(
			"onlooker tool-usage on",
		);
		expect(off.querySelector("button")).toBeNull();
		unmount();

		withTools();
		renderAt();
		await screen.findByTestId("session-tools");
		expect(screen.queryByTestId("session-tools-off")).toBeNull();
	});

	it("swaps compactions for tool calls and failures in the numbers", async () => {
		withTools();
		renderAt();
		const band = await screen.findByTestId("stat-band");
		expect(band.textContent).toContain("50tool calls");
		expect(band.textContent).toContain("6failed");
		expect(band.textContent).not.toContain("compaction");
		expect(band.textContent).toContain("6prompts");
		expect(band.textContent).toContain("plugin failures");
	});

	it("adds tool findings after the plugin failures", async () => {
		withTools();
		renderAt();
		const worth = await screen.findByTestId("session-worth-a-look");
		const rows = Array.from(worth.querySelectorAll("p"), (p) => p.textContent);
		expect(rows).toEqual([
			"historian failed twice in this session. It produced output once as well.",
			`A Bash · pnpm call failed 3 times in a row from ${clock("09:12")} to ${clock("09:16")}, then passed at ${clock("09:21")}. It cost about 9 minutes.`,
			`curator · save_note failed twice, at ${clock("09:33")} and ${clock("09:34")}, and was not tried again.`,
		]);
	});

	it("shows Worth a look for tool findings alone", async () => {
		withTools({}, { counts_by_type: { "tool.file.read": 9 } });
		renderAt();
		const worth = await screen.findByTestId("session-worth-a-look");
		expect(worth.textContent).toContain("A Bash · pnpm call failed 3 times");
	});

	it("gives the timeline a text alternative naming every mark", async () => {
		withTools();
		renderAt();
		const panel = await screen.findByTestId("session-tool-failures");
		expect(panel.textContent).toContain("Each mark is one failed tool call.");
		const strip = within(panel).getByRole("img");
		expect(strip.getAttribute("aria-label")).toBe(
			[
				`${clock("09:09")}, Bash · git failed`,
				`${clock("09:12")}, Bash · pnpm failed`,
				`${clock("09:14")}, Bash · pnpm failed`,
				`${clock("09:16")}, Bash · pnpm failed`,
				`${clock("09:21")}, Bash · pnpm passed after 3 failures`,
				`${clock("09:33")}, curator · save_note failed`,
				`${clock("09:34")}, curator · save_note failed`,
			].join("; "),
		);
		const list = within(panel).getByTestId("session-tool-marks");
		expect(list.children).toHaveLength(7);
		expect(list.textContent).toContain("Failed once");
		expect(list.textContent).toContain("Failed, 2 of 3");
		expect(list.textContent).toContain("Passed, after 3 failures");
	});

	it("pins the end ticks to the strip's edges and marks the ones a phone drops", async () => {
		withTools();
		renderAt();
		const panel = await screen.findByTestId("session-tool-failures");
		const ticks = Array.from(
			panel.querySelectorAll<HTMLElement>("[data-tick]"),
		);
		expect(ticks).toHaveLength(5);
		const [first, , , , last] = ticks;
		expect(first?.style.left).toBe("0px");
		expect(first?.style.transform).toBe("");
		expect(last?.style.right).toBe("0px");
		expect(last?.style.left).toBe("");
		// session-detail.css hides the minor ticks below 30rem (480px), so a
		// phone shows start, middle and end. Vitest applies no CSS; the class
		// is what the stylesheet keys on.
		expect(
			ticks.map((tick) => tick.classList.contains("session-tick-minor")),
		).toEqual([false, true, false, true, false]);
	});

	it("hides the timeline when there are no marks", async () => {
		withTools({ marks: [], failure_marks: 0 });
		renderAt();
		await screen.findByTestId("session-tools");
		expect(screen.queryByTestId("session-tool-failures")).toBeNull();
	});

	it("notes a capped list only when marks stop short of failures", async () => {
		withTools({ failed: 140, failure_marks: 6 });
		const { unmount } = renderAt();
		const capped = await screen.findByTestId("session-tool-failures");
		expect(capped.textContent).toContain(
			"Showing the first 6 failures of 140.",
		);
		unmount();

		withTools();
		renderAt();
		const whole = await screen.findByTestId("session-tool-failures");
		expect(whole.textContent).not.toContain("Showing the first");
	});

	it("notes a capped list that kept every failure", async () => {
		withTools({ capped: true });
		renderAt();
		const panel = await screen.findByTestId("session-tool-failures");
		expect(panel.textContent).toContain(
			"Showing the first 7 marks; later ones were not kept.",
		);
	});

	it("lists repeated failures and whether each recovered", async () => {
		withTools();
		renderAt();
		const repeats = await screen.findByTestId("session-tool-repeats");
		expect(repeats.textContent).toContain(
			"The same call, failing again and again. Only the tool and the program name are shown, never what was passed to it.",
		);
		expect(repeats.textContent).toContain(
			`The same call failed 3 times in a row, from ${clock("09:12")} to ${clock("09:16")}.`,
		);
		expect(repeats.textContent).toContain("Recovered");
		expect(repeats.textContent).toContain("Did not recover");
	});

	it("lets a keyboard reach the tools table's scroll", async () => {
		withTools();
		renderAt();
		const panel = await screen.findByTestId("session-tools");
		const region = within(panel).getByRole("region", {
			name: "Tools used, scrollable",
		});
		expect(region.getAttribute("tabindex")).toBe("0");
		expect(within(region).getByRole("table")).toBeTruthy();
	});

	it("tables the tools with each one's share of calls", async () => {
		withTools();
		renderAt();
		const panel = await screen.findByTestId("session-tools");
		const table = within(panel).getByRole("table");
		const headers = within(table)
			.getAllByRole("columnheader")
			.map((th) => [th.textContent, th.getAttribute("scope")]);
		expect(headers).toEqual([
			["Tool", "col"],
			["Calls", "col"],
			["Failed", "col"],
			["Share of calls", "col"],
		]);
		const rows = within(table).getAllByRole("row").slice(1);
		expect(rows.map((r) => r.textContent)).toEqual([
			"Bash304 failed",
			"Read15—",
			"curator · save_note52 failed",
		]);
		const widths = rows.map(
			(r) =>
				(r.querySelector("[data-share]") as HTMLElement | null)?.style.width,
		);
		expect(widths).toEqual(["60%", "30%", "10%"]);
	});
});

// ONL-380. The sentence comes from lib/context.ts, which its own tests pin;
// this checks the section puts it, the bars and the compactions in place.
describe("context", () => {
	const buckets = (...placed: [number, number][]) => {
		const out = [0, 0, 0, 0, 0, 0, 0, 0, 0];
		for (const [i, n] of placed) out[i] = n;
		return out;
	};

	it("names the switch when no context is on record", async () => {
		mocks.getSession.mockResolvedValue({
			session: session({ context: null }),
			earlier: null,
			later: null,
		});
		renderAt();
		const off = await screen.findByTestId("session-context-off");
		expect(off.textContent).toBe(
			"No context sizes are on record for this session. They're sent only by syncs run with onlooker context on.",
		);
		expect(screen.queryByTestId("session-context")).toBeNull();
	});

	it("says how full it got, draws each request's band, and lists compactions", async () => {
		mocks.getSession.mockResolvedValue({
			session: session({
				context: {
					requests: 3,
					dropped: 0,
					peak_tokens: 412_300,
					buckets: buckets([0, 1], [3, 1], [6, 1]),
					prompts_before_first_compaction: 14,
					compactions: [
						{
							trigger: "auto",
							pre_tokens: 366_004,
							post_tokens: 5120,
							duration_ms: 48_210,
						},
						{
							trigger: "manual",
							pre_tokens: null,
							post_tokens: 4000,
							duration_ms: null,
						},
					],
					compactions_total: 2,
				},
			}),
			earlier: null,
			later: null,
		});
		renderAt();
		const section = await screen.findByTestId("session-context");
		expect(section.textContent).toContain(
			"Context peaked at 412.3K tokens. It compacted 2 times, first after 14 prompts, and kept a median 1% each time.",
		);
		expect(
			screen.getByTestId("session-context-requests").textContent,
		).toContain("400K–600K1 (33%)");
		const rows = within(screen.getByTestId("session-compactions"))
			.getAllByRole("row")
			.slice(1)
			.map((r) => r.textContent);
		expect(rows).toEqual(["Automatic366K5.1K1%48s", "By hand–4K––"]);
		expect(screen.queryByTestId("session-context-off")).toBeNull();
	});
});

// ONL-382. The sentence comes from lib/subagents.ts, which its own tests pin.
describe("subagents", () => {
	it("says which kinds ran", async () => {
		mocks.getSession.mockResolvedValue({
			session: session({
				subagents: {
					Explore: {
						runs: 2,
						finished: 2,
						unfinished: 0,
						duration: null,
						usage: null,
					},
				},
			}),
			earlier: null,
			later: null,
		});
		renderAt();
		expect(
			(await screen.findByTestId("session-subagents")).textContent,
		).toContain("Ran 2 subagents, all Explore.");
	});

	it("draws nothing when none is on record", async () => {
		mocks.getSession.mockResolvedValue({
			session: session({ subagents: null }),
			earlier: null,
			later: null,
		});
		renderAt();
		await screen.findByTestId("session-context-off");
		expect(screen.queryByTestId("session-subagents")).toBeNull();
	});
});
